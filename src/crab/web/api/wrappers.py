"""The Wrappers section's routes.

``/api/wrappers/{target}/list|show|source|test|status|pull|receipts``, each running the target's own CLI with
``--json`` (the engine decides). ``target`` is ``local`` (this laptop, always present, no
connection needed) or the name of a connected cluster profile. The name ``local`` is reserved for
the laptop (``check_profile_name`` refuses it for cluster profiles). Runs
``crab wrappers list|show|test|status|pull`` and ``crab receipts set``.
"""

from __future__ import annotations

import ast
import hashlib
import os
import shlex
import stat
import tempfile
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field

from crab.cli.progress import stage
from crab.cli.wrappers_catalog import is_wrapper_relpath
from crab.cli.wrappers_show import SOURCE_CAP
from crab.core.wrapper_paths import wrapper_search_path
from crab.web.api.local import _LOCAL_PROFILE
from crab.web.api.remotes import _live_transport, _store
from crab.web.connections.transport import LocalTransport, Transport
from crab.web.errors import (
    ConflictError,
    CrabOutdatedError,
    CrabWebError,
    InputError,
    NotFoundError,
    RemoteCommandError,
)
from crab.web.progress import watching
from crab.web.remoteops.crab_cli import RemotePath, run_crab_json
from crab.web.store.profiles import Profile

# The paths are spelled in full: server.py includes the router once, without a prefix.
router = APIRouter(tags=["wrappers"])

_LOCAL_TARGET = "local"
_MAX_RELPATH = 512


class WrapperTest(BaseModel):
    # An app folder name, never an option: `crab wrappers test` takes it as a positional argument.
    app: str = Field(pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$", max_length=64)


class WrapperSourceEdit(BaseModel):
    """A new text for a wrapper in `local/wrappers`, with the sha256 of the text it replaces."""

    relpath: str
    text: str
    sha: str


class SaveError(CrabWebError):
    """The edited wrapper could not be written (disk full, no permission)."""

    code = "save_error"
    http_status = 500


class ReceiptImport(BaseModel):
    # Same rule as `crab receipts set` (the id becomes a file name on the cluster).
    id: str = Field(pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$", max_length=64)
    binary: str = Field(min_length=1, max_length=4096)
    pre_run: list[str] = Field(default_factory=list, max_length=20)
    launcher: Literal["", "srun", "mpirun"] = ""


def _check_binary(binary: str) -> None:
    """Refuse a relative path: it would be resolved in the remote's folder, not the person's.

    One word with a `/` that starts with neither `/` nor `~` is relative. Command names, absolute
    and `~` paths and launcher lines of several words pass.

    Raises:
        InputError: the binary is a relative path.
    """
    try:
        tokens = shlex.split(binary)
    except ValueError:
        tokens = binary.split()
    if len(tokens) == 1 and "/" in tokens[0] and not tokens[0].startswith(("/", "~")):
        raise InputError(
            f"{tokens[0]!r} is a relative path: give the full path to the binary on that machine."
        )


def _receipt_args(body: ReceiptImport) -> list[str | RemotePath]:
    """The `crab receipts set` arguments for an import. Raises InputError for a relative binary."""
    _check_binary(body.binary)
    args: list[str | RemotePath] = ["receipts", "set", body.id, "--binary", RemotePath(body.binary)]
    for command in body.pre_run:
        if command.strip():
            args += ["--pre-run", command.strip()]
    if body.launcher:
        args += ["--launcher", body.launcher]
    return [*args, "--json"]


# --- /api/wrappers/{target}/...: this laptop or a connected cluster ---


def _local_transport() -> Transport:
    """The transport for the `local` target (a seam: tests swap in a fake)."""
    return LocalTransport()


def _target(target: str, request: Request) -> tuple[Transport, Profile]:
    """`local` is this laptop (no profile store, no connection); anything else is a cluster.

    Raises NotFoundError for an unknown profile and RemoteConnectionError when the cluster is
    not connected.
    """
    if target == _LOCAL_TARGET:
        return _local_transport(), _LOCAL_PROFILE
    profile = _store(request).get(target)
    return _live_transport(target, request), profile


def _crab_line(detail: str, prefix: str) -> str | None:
    """The first line of `detail` starting with `prefix`, without the `crab: ` lead.

    A login shell can print module/MOTD lines to stderr before crab's own line.
    """
    for line in detail.splitlines():
        if line.startswith(prefix):
            return line.removeprefix("crab: ").strip()
    return None


async def _run(
    target: str,
    request: Request,
    args: list[str | RemotePath],
    *,
    timeout: float,
    subcommand: str | None = None,
) -> dict:
    """Run `crab <args>` on the target and map the engine's known refusals.

    `subcommand` is the `crab wrappers <name>` being called (or `receipts` for `crab receipts
    set`): an older crab answers it with argparse's "invalid choice", and a newer argument with
    "unrecognized arguments". Both become `crab_outdated`.
    """
    transport, profile = _target(target, request)
    try:
        return await run_crab_json(transport, profile, args, timeout=timeout)
    except RemoteCommandError as exc:
        detail = exc.detail or ""
        outdated = subcommand and (
            f"invalid choice: '{subcommand}'" in detail
            or "invalid choice: 'wrappers'" in detail
            or "unrecognized arguments" in detail
            or (subcommand == "receipts" and "invalid choice: 'set'" in detail)
        )
        if outdated:
            where = "This laptop's" if target == _LOCAL_TARGET else "This cluster's"
            command = (
                "crab receipts set" if subcommand == "receipts" else f"crab wrappers {subcommand}"
            )
            # A newer option on an older crab: name the option, not only the subcommand.
            _, _, tail = detail.partition("unrecognized arguments:")
            options = [word for word in tail.split() if word.startswith("-")]
            if options:
                command = f"{command} {' '.join(options)}"
            raise CrabOutdatedError(
                f"{where} crab has no '{command}'. Update it there (crab update), then retry.",
                detail=detail,
            ) from exc
        if subcommand == "show":
            line = _crab_line(detail, "crab: wrapper not found")
            if line:
                raise NotFoundError(line, detail=detail) from exc
            line = _crab_line(detail, "crab: show takes a path")
            if line:
                raise InputError(line, detail=detail) from exc
        if subcommand == "test":
            line = _crab_line(detail, "crab: no app folder named")
            if line:
                raise NotFoundError(line, detail=detail) from exc
        if subcommand == "pull":
            line = _crab_line(detail, "crab: wrappers pull stopped:")
            if line and "has local edits" in line:
                raise ConflictError(line, detail=detail) from exc
        raise


def _check_relpath(relpath: str) -> str:
    """A wrapper path relative to the wrappers folders: no absolute path, no `..` part."""
    if not relpath or len(relpath) > _MAX_RELPATH:
        raise InputError(f"relpath must be 1 to {_MAX_RELPATH} characters.")
    if relpath.startswith(("/", "-")) or ".." in relpath.split("/"):
        raise InputError(
            "relpath must be relative to the wrappers folders (no leading '/' or '-', no '..')."
        )
    if any(ord(c) < 32 or c == "\x7f" for c in relpath):
        raise InputError("relpath must not contain control characters.")
    return relpath


@router.get("/api/wrappers/{target}/list")
async def wrappers_list(target: str, request: Request) -> dict:
    """`crab wrappers list --json` on the target.

    Listing loads every wrapper module, so allow a generous timeout.
    """
    with (
        watching(request, target),
        stage(
            "wrappers-list",
            "Listing the wrappers",
            "`crab wrappers list --json` to load every wrapper module",
            90.0,
        ),
    ):
        return await _run(
            target, request, ["wrappers", "list", "--json"], timeout=90.0, subcommand="list"
        )


@router.get("/api/wrappers/{target}/show")
async def wrappers_show(target: str, request: Request, relpath: str = Query()) -> dict:
    """`crab wrappers show <relpath> --json` on the target."""
    checked = _check_relpath(relpath)
    return await _run(
        target,
        request,
        ["wrappers", "show", checked, "--json"],
        timeout=60.0,
        subcommand="show",
    )


@router.get("/api/wrappers/{target}/source")
async def wrappers_source(target: str, request: Request, relpath: str = Query()) -> dict:
    """The wrapper's source text: `crab wrappers show <relpath> --json --source` on the target.

    The engine reads the file and guards the path (inside the wrappers folders, 256 KiB cap), so a
    cluster target works the same way. An older crab that does not know `--source` is outdated.
    """
    checked = _check_relpath(relpath)
    data = await _run(
        target,
        request,
        ["wrappers", "show", checked, "--json", "--source"],
        timeout=60.0,
        subcommand="show",
    )
    code = data.get("code")
    if not isinstance(code, dict):
        where = "This laptop's" if target == _LOCAL_TARGET else "This cluster's"
        raise CrabOutdatedError(
            f"{where} crab does not return a wrapper's source. Update it there (crab update), "
            "then retry."
        )
    answer: dict = {"relpath": data.get("relpath", checked), "code": code}
    if target == _LOCAL_TARGET and isinstance(code.get("text"), str):
        # What the editor sends back with a save, so an edit made on an older text is refused.
        answer["sha256"] = _sha256(code["text"].encode("utf-8"))
    return answer


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _local_wrapper_file(relpath: str) -> Path:
    """The real file `relpath` names in `local/wrappers` (symlinks resolved, kept inside it).

    Raises:
        InputError: not a wrapper `.py` path, a shipped wrapper, or it resolves outside the folder.
        NotFoundError: no such file anywhere on the search path.
    """
    if not is_wrapper_relpath(Path(relpath)):
        raise InputError("Only a wrapper's .py file can be saved here (not a _helper or a sample).")
    local_dir, *shipped_dirs = (Path(folder) for folder in wrapper_search_path())
    try:
        folder = local_dir.resolve(strict=True)
        real = (folder / relpath).resolve(strict=True)
    except (OSError, RuntimeError):
        if any((shipped / relpath).is_file() for shipped in shipped_dirs):
            raise InputError(
                f"{relpath} is a shipped wrapper and is never edited in place. Copy it into "
                "local/wrappers (same path) and edit the copy."
            ) from None
        raise NotFoundError(
            f"No wrapper {relpath} in local/wrappers. Saving never creates a file."
        ) from None
    if not real.is_relative_to(folder):
        raise InputError(f"{relpath} points outside local/wrappers and is not saved.")
    if not real.is_file():
        raise NotFoundError(f"No wrapper {relpath} in local/wrappers. Saving never creates a file.")
    return real


def _write_atomically(real: Path, data: bytes) -> None:
    """Replace `real` with `data` through a temp file next to it, keeping its mode.

    Raises:
        SaveError: the file could not be written; the original is untouched and no temp file stays.
    """
    tmp_name = ""
    try:
        fd, tmp_name = tempfile.mkstemp(dir=real.parent, prefix=".crab-edit-", suffix=".tmp")
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.chmod(tmp_name, stat.S_IMODE(real.stat().st_mode))
        os.replace(tmp_name, real)
    except OSError as exc:
        if tmp_name:
            Path(tmp_name).unlink(missing_ok=True)
        raise SaveError(
            f"Could not save {real.name}: {exc.strerror or exc}. The file is unchanged."
        ) from exc


@router.put("/api/wrappers/local/source")
async def wrappers_save_source(body: WrapperSourceEdit) -> dict:
    """Save a new text for a wrapper in this laptop's `local/wrappers` (never a cluster, never shipped).

    Refused with the file untouched when the path leaves `local/wrappers`, the file is missing
    (nothing is created), the text is over the engine's source cap or does not parse as Python,
    or the file no longer matches `sha` (the sha256 the source route returned; 409).
    """
    relpath = _check_relpath(body.relpath)
    real = _local_wrapper_file(relpath)
    try:
        data = body.text.encode("utf-8")
    except UnicodeEncodeError:
        raise InputError("The text is not valid Unicode and cannot be saved.") from None
    if len(data) > SOURCE_CAP:
        raise InputError(
            f"The text is too big ({len(data) // 1024} KiB; the limit is {SOURCE_CAP // 1024} KiB)."
        )
    current = real.read_bytes()
    if len(current) > SOURCE_CAP:
        raise InputError(f"{relpath} is too big to edit here ({SOURCE_CAP // 1024} KiB limit).")
    try:
        current.decode("utf-8")
    except UnicodeDecodeError:
        raise InputError(f"{relpath} is not UTF-8 text and is not edited here.") from None
    if _sha256(current) != body.sha:
        raise ConflictError(
            f"{relpath} changed on disk since you opened it. Reload it, then redo the edit."
        )
    try:
        ast.parse(body.text, filename=relpath)
    except SyntaxError as exc:
        where = f"line {exc.lineno}" if exc.lineno else "the text"
        raise InputError(f"Not saved: syntax error at {where}: {exc.msg}.") from exc
    except (ValueError, RecursionError) as exc:
        raise InputError(f"Not saved: the text does not parse as Python ({exc}).") from exc
    _write_atomically(real, data)
    return {"relpath": relpath, "sha256": _sha256(data)}


@router.post("/api/wrappers/{target}/test")
async def wrappers_test(target: str, body: WrapperTest, request: Request) -> dict:
    """`crab wrappers test <app> --json` on the target: the sample cases of one app folder.

    Running the cases runs the wrappers' own code there (as listing them does). A failing case is
    data in the answer (`failed`), not an HTTP error.
    """
    with (
        watching(request, target),
        stage(
            "wrappers-test",
            "Testing the wrapper",
            "`crab wrappers test --json` to parse each sample output",
            180.0,
        ),
    ):
        return await _run(
            target,
            request,
            ["wrappers", "test", body.app, "--json"],
            timeout=180.0,
            subcommand="test",
        )


@router.get("/api/wrappers/{target}/status")
async def wrappers_status(target: str, request: Request) -> dict:
    """`crab wrappers status --json` on the target (runs `git ls-remote`, 20 s cap there)."""
    return await _run(
        target, request, ["wrappers", "status", "--json"], timeout=45.0, subcommand="status"
    )


@router.post("/api/wrappers/{target}/pull")
async def wrappers_pull(target: str, request: Request) -> dict:
    """`crab wrappers pull --json` on the target; local edits to tracked files refuse (409)."""
    with (
        watching(request, target),
        stage(
            "wrappers-pull",
            "Updating the wrappers",
            "`crab wrappers pull --json` (git fetches the wrappers from GitHub)",
            180.0,
        ),
    ):
        return await _run(
            target, request, ["wrappers", "pull", "--json"], timeout=180.0, subcommand="pull"
        )


@router.post("/api/wrappers/{target}/receipts")
async def wrappers_import_binary(target: str, body: ReceiptImport, request: Request) -> dict:
    """Record where a benchmark's binary lives on the target (`crab receipts set`)."""
    return await _run(target, request, _receipt_args(body), timeout=30.0, subcommand="receipts")
