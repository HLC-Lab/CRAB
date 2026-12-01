"""Run ``sbatchman sync`` from the dashboard: can it run, how it is started, what it said.

SbatchMan pushes the umbrella clone to the clusters that have a sync block in its
``remotes-config.toml`` (ADR-026, ADR-048). The dashboard only starts that command in the
umbrella root and reads the result; it never launches anything.

Facts about SbatchMan this module relies on (read in the umbrella's ``sbatchman`` folder):

* ``remote/ssh.py:35-36``: the config file is ``platformdirs.user_config_dir("sbatchman",
  "sbatchman")/remotes-config.toml``. ``load_config()`` (``ssh.py:131-136``) calls
  ``ensure_config()``, which writes a default file when there is none, so a status read must
  not use it: this module reads the file itself, with the same folder rule as install.sh's
  ``sync_config_dir`` (``$XDG_CONFIG_HOME/sbatchman`` or ``~/.config/sbatchman``; macOS
  ``~/Library/Application Support/sbatchman``).
* ``remote/sync.py:27-71``: the rsync call is ``rsync -zvrh --update -e "ssh -p PORT" ...``, so
  no ssh option can be added through arguments. ssh must not be able to ask anything: the child
  has no stdin, no controlling terminal (a new session) and no GUI askpass (``build_env``), so
  without the ssh agent it fails at once instead of waiting for a password.
* ``remote/sync.py:157-241``: a block that works prints ``✓ <alias> done``, one whose rsync
  fails prints ``✗ <alias> failed (rsync exit N)``, any other error ``✗ <alias>: <text>``. The
  command exits 0 in every case, so the verdict comes from those lines, never the exit code alone.
"""

from __future__ import annotations

import asyncio
import dataclasses
import importlib
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from crab.web.errors import ConflictError, CrabWebError

CONFIG_NAME = "remotes-config.toml"

# A sync of the umbrella is a few MB at most; five minutes covers a slow link and still ends a
# hung ssh.
TIMEOUT_SECONDS = 300.0
# After SIGTERM the child gets this long to go before SIGKILL; it also bounds how long the
# output reader may stay open after the child is gone (a background ssh can keep the pipe).
KILL_GRACE_SECONDS = 5.0
TAIL_LINES = 200
# The output is kept in memory while the child runs: only its end is ever shown.
MAX_OUTPUT_BYTES = 1_000_000
MAX_CONFIG_BYTES = 1_000_000

INSTALL_HINT = (
    "Run `./install.sh --role laptop --sync-cluster NAME --sync-remote PATH` in the umbrella "
    "folder (add `--sync-host HOST --sync-user USER` when the cluster has no block yet)."
)


class SbatchmanMissingError(CrabWebError):
    """There is no ``sbatchman`` to run."""

    code = "sbatchman_missing"
    http_status = 409


@dataclass(frozen=True)
class SyncBlock:
    """A (cluster, alias) pair whose blocks push this umbrella. ``remote`` is the first block's;
    ``count`` is how many blocks the config has for the pair (SbatchMan pushes each one)."""

    cluster: str
    alias: str
    remote: str
    count: int = 1


@dataclass(frozen=True)
class SyncState:
    """Whether a sync can run. ``reason`` says why not when ``ready`` is false."""

    ready: bool
    reason: str = ""
    config_file: str = ""
    blocks: list[SyncBlock] = field(default_factory=list)
    # The reason is a missing program (sbatchman, rsync), not the config.
    tool_missing: bool = False


@dataclass(frozen=True)
class CommandSpec:
    argv: list[str]
    cwd: Path
    env: dict[str, str]


@dataclass(frozen=True)
class RunOutput:
    """What a run left: ``exit_code`` is None when it was stopped for taking too long."""

    exit_code: int | None
    output: str
    timed_out: bool


@dataclass(frozen=True)
class BlockVerdict:
    alias: str
    cluster: str
    ok: bool
    detail: str


@dataclass(frozen=True)
class SyncRun:
    ok: bool
    message: str
    blocks: list[BlockVerdict]
    exit_code: int | None
    output_tail: list[str]
    seconds: float


Runner = Callable[[CommandSpec, float], Awaitable[RunOutput]]


# --- status: which sync blocks exist for this umbrella ----------------------------------


def config_file() -> Path:
    """SbatchMan's ``remotes-config.toml`` on this machine (the file may not exist)."""
    try:
        import platformdirs

        base = Path(platformdirs.user_config_dir("sbatchman", "sbatchman"))
    except ImportError:  # the same rule as platformdirs, as install.sh's sync_config_dir guesses
        if sys.platform == "darwin":
            base = Path.home() / "Library" / "Application Support" / "sbatchman"
        else:
            xdg = os.environ.get("XDG_CONFIG_HOME", "").strip()
            base = (Path(xdg) if xdg else Path.home() / ".config") / "sbatchman"
    return base / CONFIG_NAME


def _toml() -> Any:
    """``tomllib`` (Python 3.11+) or ``tomli``; None when neither is there."""
    for name in ("tomllib", "tomli"):
        try:
            return importlib.import_module(name)
        except ImportError:
            continue
    return None


def _local_folder(root: Path, local: str) -> Path:
    """Where SbatchMan reads a block's ``local``: ``~`` expanded, a relative path from the cwd
    (the command runs in the umbrella root), symlinks resolved."""
    return (root / Path(local).expanduser()).resolve()


@dataclass(frozen=True)
class _Entry:
    """One complete ``[[clusters.sync_dirs]]`` pair of the config, as SbatchMan reads it."""

    name: str | None
    alias: str | None
    remote: str
    folder: Path


def _entries(doc: Mapping[str, Any], root: Path) -> list[_Entry]:
    """Every pair SbatchMan can push (``sync.py:157-185``: it skips a pair without ``local`` or
    ``remote``). ``name`` and ``alias`` are None when the key is missing: SbatchMan never
    selects such a pair once ``--clusters`` and ``--aliases`` are given."""
    out: list[_Entry] = []
    clusters = doc.get("clusters", [])
    for cluster in clusters if isinstance(clusters, list) else []:
        if not isinstance(cluster, dict):
            continue
        name = cluster.get("name")
        pairs = cluster.get("sync_dirs", [])
        for pair in pairs if isinstance(pairs, list) else []:
            if not isinstance(pair, dict):
                continue
            local = str(pair.get("local", "")).strip()
            remote = str(pair.get("remote", "")).strip()
            if not local or not remote:
                continue
            alias = pair.get("alias")
            out.append(
                _Entry(
                    name=name if isinstance(name, str) and name else None,
                    alias=alias if isinstance(alias, str) and alias else None,
                    remote=remote,
                    folder=_local_folder(root, local),
                )
            )
    return out


def sync_status(root: Path, config: Path) -> SyncState:
    """The (cluster, alias) pairs of ``config`` that push ``root``, or why none can run.

    SbatchMan selects blocks by exact cluster ``name`` (every ``[[clusters]]`` entry with that
    name) and exact ``alias``. A pair is run on its own (``--clusters C --aliases A``), and only
    when every block that selects would push this umbrella: otherwise the run would copy another
    folder to a cluster.
    """
    where = str(config)

    def refuse(reason: str, blocks: list[SyncBlock] | None = None) -> SyncState:
        return SyncState(ready=False, reason=reason, config_file=where, blocks=blocks or [])

    toml = _toml()
    if toml is None:
        return refuse(
            "Reading SbatchMan's sync settings needs Python 3.11 or newer (tomllib), or the "
            "`tomli` package."
        )
    try:
        with config.open("rb") as handle:
            data = handle.read(MAX_CONFIG_BYTES)
    except FileNotFoundError:
        return refuse(f"SbatchMan has no sync settings yet: {where} does not exist. {INSTALL_HINT}")
    except OSError as e:
        return refuse(f"Could not read {where}: {e}.")
    try:
        doc = toml.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:  # TOMLDecodeError is a ValueError
        return refuse(f"{where} is not valid TOML ({e}). Fix it or move it away.")

    here = root.resolve()
    entries = _entries(doc, root)
    mine = [e for e in entries if e.folder == here]
    if not mine:
        others = list(dict.fromkeys(str(e.folder) for e in entries))
        if others:
            return refuse(
                f"The sync blocks in {where} push other folders ({', '.join(others)}), not this "
                f"umbrella ({here}). Run `./install.sh --role laptop --sync-cluster NAME "
                "--sync-remote PATH --replace-sync` in this folder to point the block here."
            )
        return refuse(f"{where} has no sync block. {INSTALL_HINT}")

    blocks: list[SyncBlock] = []
    problems: list[str] = []
    for entry in mine:
        if entry.name is None or entry.alias is None:
            missing = "name" if entry.name is None else "alias"
            problems.append(
                f"A sync block for this umbrella has no `{missing}` in {where}, so SbatchMan "
                f"never pushes it (cluster {entry.name or '?'}, remote {entry.remote}). Add the "
                f"`{missing}`."
            )
            continue
        selected = [e for e in entries if e.name == entry.name and e.alias == entry.alias]
        foreign = [e for e in selected if e.folder != here and e.folder.is_dir()]
        if foreign:
            folders = ", ".join(dict.fromkeys(str(e.folder) for e in foreign))
            reason = (
                f"`sbatchman sync` for cluster {entry.name}, alias {entry.alias} would also push "
                f"another folder ({folders}). Run `./install.sh --role laptop --sync-cluster "
                f"{entry.name} --sync-remote PATH --replace-sync` in this folder, or remove that "
                f"block from {where}."
            )
            if reason not in problems:
                problems.append(reason)
            continue
        existing = next(
            (b for b in blocks if (b.cluster, b.alias) == (entry.name, entry.alias)), None
        )
        if existing is None:
            blocks.append(SyncBlock(cluster=entry.name, alias=entry.alias, remote=entry.remote))
        else:
            blocks[blocks.index(existing)] = dataclasses.replace(existing, count=existing.count + 1)
    if problems:
        return refuse(" ".join(problems), blocks)
    return SyncState(ready=True, config_file=where, blocks=blocks)


def sbatchman_binary() -> Path | None:
    """The ``sbatchman`` of this Python's environment, else the one on PATH, else None."""
    # Not resolved: a venv's python is a symlink to the system python, whose folder has no sbatchman.
    beside = Path(sys.executable).parent / "sbatchman"
    if beside.is_file():
        return beside
    found = shutil.which("sbatchman")
    return Path(found) if found else None


def missing_tool() -> str:
    """Why the sync cannot start on this machine (no sbatchman, no rsync), or ``""``."""
    if sbatchman_binary() is None:
        return _SBATCHMAN_MISSING
    if shutil.which("rsync") is None:
        return (
            "rsync is not installed on this machine, and the dashboard syncs with rsync only. "
            "Install rsync, then run `./install.sh --role laptop` again."
        )
    return ""


_SBATCHMAN_MISSING = (
    "SbatchMan is not installed in this environment. Run `./install.sh --role laptop` in the "
    "umbrella folder, then start crab web from that environment."
)


def current_status(root: Path) -> SyncState:
    """``sync_status`` of this machine's config, not ready too when a tool is missing."""
    state = sync_status(root, config_file())
    if not state.ready:
        return state
    problem = missing_tool()
    if problem:
        return dataclasses.replace(state, ready=False, reason=problem, tool_missing=True)
    return state


# --- the command -------------------------------------------------------------------------


def build_env(environ: Mapping[str, str]) -> dict[str, str]:
    """The child's environment: the caller's (the ssh agent socket comes along), with no way to
    open a password window."""
    env = dict(environ)
    for name in ("DISPLAY", "WAYLAND_DISPLAY", "SSH_ASKPASS"):
        env.pop(name, None)
    env["SSH_ASKPASS_REQUIRE"] = "never"
    # SbatchMan's ✓ and ✗ go through Python's stdout; a pipe would encode them with the locale.
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUNBUFFERED"] = "1"
    env["NO_COLOR"] = "1"
    # Rich wraps its lines at 80 columns on a pipe, which would split a result line.
    env["COLUMNS"] = "500"
    return env


def build_command(root: Path, block: SyncBlock, *, environ: Mapping[str, str]) -> CommandSpec:
    """``sbatchman sync`` in ``root`` for one (cluster, alias) pair. SbatchMan filters by
    cluster and by alias as a cross product, so a run holds exactly one pair.
    ``--backend rsync`` keeps it off the sftp backend."""
    binary = sbatchman_binary()
    if binary is None:
        raise SbatchmanMissingError(_SBATCHMAN_MISSING)
    argv = [
        str(binary),
        "sync",
        "--backend",
        "rsync",
        "--clusters",
        block.cluster,
        "--aliases",
        block.alias,
    ]
    return CommandSpec(argv=argv, cwd=root, env=build_env(environ))


# --- the verdict -------------------------------------------------------------------------

_NO_RESULT = "no result line"


def parse_verdict(output: str, exit_code: int | None, block: SyncBlock) -> BlockVerdict:
    """The outcome of one run for ``block``, read from the result lines that name its alias.

    The block is ok only when the exit code is 0 and it printed as many ``✓`` lines as the
    config has blocks for the pair (``block.count``), with no ``✗`` line. A silent run fails:
    ``sbatchman sync`` skips a block without a word when its local folder is gone.
    """
    alias = re.escape(block.alias)
    done = re.compile(rf"^\s*✓\s+{alias}\s+done\s*$")
    failed = re.compile(rf"^\s*✗\s+{alias}\s+failed\s+\(rsync exit\s+(\d+)\)\s*$")
    error = re.compile(rf"^\s*✗\s+{alias}:\s*(.*?)\s*$")
    successes = 0
    failures: list[str] = []
    for line in output.splitlines():
        if done.match(line):
            successes += 1
        elif m := failed.match(line):
            failures.append(f"rsync exit {m.group(1)}")
        elif m := error.match(line):
            failures.append(m.group(1) or "failed")
    if failures:
        detail = failures[0]
    elif successes < block.count:
        detail = _NO_RESULT
    elif successes > block.count:
        # A block for another folder appeared between the status read and the run.
        detail = "pushed more folders than expected; check remotes-config.toml"
    elif exit_code is None:
        detail = "sbatchman did not finish"
    elif exit_code != 0:
        detail = f"sbatchman exited with code {exit_code}"
    else:
        detail = ""
    return BlockVerdict(alias=block.alias, cluster=block.cluster, ok=not detail, detail=detail)


# --- the runner --------------------------------------------------------------------------

# How often a child's exit is looked for. The exit itself is read from the process, not from
# `Process.wait()`: until the fix in Python 3.13 (gh-119710) it also waits for the output pipe to
# close, which a background ssh can hold open.
POLL_SECONDS = 0.05


def _signal_group(proc: Any, sig: int) -> None:
    """Signal the process group of a child this module started (it leads its own session),
    only while the child has not been reaped: a reaped pid may belong to someone else."""
    if proc.returncode is not None or proc.pid <= 1:
        return
    try:
        os.killpg(proc.pid, sig)
    except ProcessLookupError:
        pass


async def _exited(proc: Any, seconds: float) -> bool:
    """Wait up to ``seconds`` for the child to exit; True when it has."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + seconds
    while proc.returncode is None:
        if loop.time() >= deadline:
            return False
        await asyncio.sleep(POLL_SECONDS)
    return True


async def _stop(proc: Any, grace: float) -> None:
    """SIGTERM the child's group, SIGKILL it when it is still there after ``grace`` seconds."""
    _signal_group(proc, signal.SIGTERM)
    if await _exited(proc, grace):
        return
    _signal_group(proc, signal.SIGKILL)
    await _exited(proc, grace)


# The child that is running now, for `stop_running` at shutdown.
_CHILD: Any = None
# Set by `stop_running`: the sync in progress starts no further child.
_ABORTED = False


async def run_process(
    spec: CommandSpec, timeout: float, *, grace: float = KILL_GRACE_SECONDS
) -> RunOutput:
    """Run ``spec`` for at most ``timeout`` seconds, stdout and stderr merged.

    The child has no stdin and leads a new session (no controlling terminal, so ssh cannot
    prompt on /dev/tty). On a timeout, or when this task is cancelled, its process group gets
    SIGTERM, then SIGKILL after ``grace`` seconds.
    """
    global _CHILD
    proc = await asyncio.create_subprocess_exec(
        *spec.argv,
        cwd=str(spec.cwd),
        env=spec.env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    _CHILD = proc
    tail = bytearray()

    async def pump() -> None:
        assert proc.stdout is not None
        while True:
            chunk = await proc.stdout.read(65536)
            if not chunk:
                return
            tail.extend(chunk)
            if len(tail) > MAX_OUTPUT_BYTES:
                del tail[: len(tail) - MAX_OUTPUT_BYTES]

    reader = asyncio.create_task(pump())
    timed_out = False
    try:
        timed_out = not await _exited(proc, timeout)
    finally:
        try:
            await _stop(proc, grace)
            try:
                await asyncio.wait_for(reader, grace)
            except asyncio.TimeoutError:
                pass  # a background process still holds the pipe; the output so far is enough
        finally:
            reader.cancel()
            _CHILD = None
    return RunOutput(
        exit_code=None if timed_out else proc.returncode,
        output=bytes(tail).decode("utf-8", errors="replace"),
        timed_out=timed_out,
    )


# The seam: tests replace it with a fake that never starts a process.
RUNNER: Runner = run_process

# One sync at a time. Only ever checked with `locked()` before taking it, so it never waits and
# never binds to an event loop.
_LOCK = asyncio.Lock()


def is_running() -> bool:
    return _LOCK.locked()


async def stop_running(grace: float = KILL_GRACE_SECONDS) -> None:
    """Stop the sync in progress, if any: its child's process group, and no further child."""
    global _ABORTED
    if not _LOCK.locked():
        return
    _ABORTED = True
    if _CHILD is not None:
        await _stop(_CHILD, grace)


def _mask_home(line: str, home: str) -> str:
    """Replace the user's home folder at the start of a path in ``line`` with ``~``, so the
    tail shown in the dashboard does not leak the user name. A path that merely starts with
    the same text (``/home/alice2`` when home is ``/home/alice``) is left alone."""
    home = home.rstrip("/")
    if not home:
        return line
    return re.sub(re.escape(home) + r"(?=/|[^\w.-]|$)", "~", line)


async def run_sync(
    root: Path,
    blocks: Sequence[SyncBlock],
    *,
    runner: Runner | None = None,
    timeout: float | None = None,
) -> SyncRun:
    """Run ``sbatchman sync`` once per block (cluster, alias), one after the other, and read
    each run's own output. ``timeout`` bounds all runs together; a run that is cut off, and
    every run after it, fails.

    Raises:
        ConflictError: another sync is running.
        SbatchmanMissingError: there is no ``sbatchman`` to run.
    """
    global _ABORTED
    if _LOCK.locked():
        raise ConflictError("A sync is already running. Wait for it to finish.")
    limit = TIMEOUT_SECONDS if timeout is None else timeout
    run = runner or RUNNER
    verdicts: list[BlockVerdict] = []
    output: list[str] = []
    exit_codes: list[int | None] = []
    timed_out = False
    async with _LOCK:
        _ABORTED = False
        specs = [build_command(root, block, environ=os.environ) for block in blocks]
        started = time.monotonic()
        for block, spec in zip(blocks, specs, strict=True):
            left = limit - (time.monotonic() - started)
            if _ABORTED:
                verdicts.append(BlockVerdict(block.alias, block.cluster, False, "stopped"))
                continue
            # A child started with less than the kill grace left could not be stopped in time.
            if timed_out or left < KILL_GRACE_SECONDS:
                timed_out = True
                reason = "not started: time budget used up"
                verdicts.append(BlockVerdict(block.alias, block.cluster, False, reason))
                continue
            out = await run(spec, left)
            if len(blocks) > 1:
                output.append(f"--- {block.cluster} / {block.alias} ---")
            output.extend(out.output.splitlines())
            exit_codes.append(out.exit_code)
            if out.timed_out:
                timed_out = True
                verdicts.append(BlockVerdict(block.alias, block.cluster, False, "timed out"))
            elif _ABORTED:
                verdicts.append(BlockVerdict(block.alias, block.cluster, False, "stopped"))
            else:
                verdicts.append(parse_verdict(out.output, out.exit_code, block))
        seconds = round(time.monotonic() - started, 1)
    failed = sum(1 for v in verdicts if not v.ok)
    if not verdicts:
        message = "There is no sync block to run."
    elif timed_out:
        message = f"The sync timed out after {limit:g} s and was stopped."
    elif _ABORTED:
        message = "The sync was stopped because the dashboard is shutting down."
    elif failed:
        message = f"{failed} of {len(verdicts)} sync blocks failed."
    else:
        message = f"Synced {len(verdicts)} sync block{'s' if len(verdicts) != 1 else ''}."
    code: int | None = None
    if not timed_out and exit_codes and None not in exit_codes:
        code = next((c for c in exit_codes if c), 0)
    home = str(Path.home())
    return SyncRun(
        ok=bool(verdicts) and failed == 0,
        message=message,
        blocks=verdicts,
        exit_code=code,
        output_tail=[_mask_home(line, home) for line in output[-TAIL_LINES:]],
        seconds=seconds,
    )
