"""Build and run the cluster's ``crab … --json`` over a Transport.

Non-interactive SSH shells don't activate venvs or source rc files, so for a
remote profile we explicitly ``cd`` into the CRAB repo, source its venv, and
run ``crab``: all under ``bash -lc`` so module systems and login config load.
For a local profile we invoke the same interpreter that runs the backend.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
from typing import Any

from crab.cli.contract import CONTRACT_SCHEMA
from crab.web.connections.transport import CmdResult, Transport
from crab.web.errors import ContractError, CrabOutdatedError, RemoteCommandError
from crab.web.store.profiles import Profile

# The first bracket of a line: where a value that `crab --json` printed can start.
_JSON_START = re.compile(r"^[ \t]*([{\[])", re.MULTILINE)
# A bracket that opens JSON, not a message such as `[node01] hello`: alone on its line, or followed
# by a string or an object.
_JSON_OPENING = re.compile(r"[{\[][ \t\r]*(?:$|\")|\[[ \t]*\{", re.MULTILINE)
# A line that closes a value opened on an earlier line.
_JSON_CLOSING = re.compile(r"^[ \t]*[}\]]", re.MULTILINE)


class RemotePath(str):
    """An argument to ``crab`` that is a path on the cluster, so a leading ``~`` expands.

    Callers wrap only real paths (a staged config, ``--data-dir``, ``--binary``);
    every other argument is plain text and is quoted literally.
    """


def remote_path_expr(path: str) -> str:
    """Quote a remote path while preserving ``~``/``$HOME`` expansion.

    ``shlex.quote('~/CRAB')`` would stop tilde expansion, so a leading ``~`` becomes a
    double-quoted ``"$HOME"`` and the rest is single-quoted (bash joins the two words).
    Only ``$HOME`` expands; ``$(...)``, backticks and other variables in the rest stay literal.
    """
    if path == "~":
        return '"$HOME"'
    if path.startswith("~/"):
        return '"$HOME"/' + shlex.quote(path[2:])
    return shlex.quote(path)


def crab_dir(profile: Profile) -> str:
    """The CRAB repo directory: a ``CRAB`` subfolder of the profile's base dir.

    ``remote_crab`` is the *base* directory (default ``~``); CRAB always lives at
    ``<base>/CRAB``, so the dashboard can create that subfolder on install and
    find it again on every command.
    """
    base = profile.remote_crab.rstrip("/") or "~"
    return f"{base}/CRAB"


def build_crab_command(profile: Profile, args: list[str]) -> str:
    """Return the shell command that runs ``crab <args>`` for this profile.

    A ``RemotePath`` arg is quoted with ``remote_path_expr`` so a leading ``~``
    still expands, the same as ``crab_dir``/``venv`` below. Every other arg is
    plain text (an experiment name, a pre-run command) and gets ``shlex.quote``,
    so a ``~`` in it reaches ``crab`` literally.
    """
    crab_args = " ".join(
        remote_path_expr(a) if isinstance(a, RemotePath) else shlex.quote(a) for a in args
    )

    if profile.is_local():
        # The backend already runs inside CRAB's environment.
        return f"{shlex.quote(sys.executable)} -m crab {crab_args}"

    parts: list[str] = list(profile.remote_setup)
    if profile.crab_command is not None:
        # An install the user manages (pipx): the command is self-contained, so no
        # checkout to cd into and no venv to activate.
        parts.append(f"{remote_path_expr(profile.crab_command)} {crab_args}")
        return f"bash -lc {shlex.quote(' && '.join(parts))}"
    cdir = crab_dir(profile)
    venv = profile.venv_activate or f"{cdir}/.venv/bin/activate"
    parts.append(f"cd {remote_path_expr(cdir)}")
    parts.append(f". {remote_path_expr(venv)}")
    parts.append(f"crab {crab_args}")
    inner = " && ".join(parts)
    # Wrap so the remote login shell hands `inner` to a login bash verbatim.
    return f"bash -lc {shlex.quote(inner)}"


def output_tail(result: CmdResult, limit: int = 2000) -> str:
    """The last ``limit`` characters of a command's stderr, else stdout, stripped.

    A command's own error comes last, after any login-shell or module noise, so the
    tail is what keeps it.
    """
    return (result.stderr or result.stdout or "").strip()[-limit:]


def _parse_json_output(stdout: str) -> Any:
    """Parse ``crab --json`` output that a login shell may have wrapped in noise.

    The whole output is tried first (so lists work too). If that fails, the last complete JSON
    object alone on its lines wins, on one line or indented: a greeting or a module message before
    or after the JSON does not break parsing. An object inside a list or glued to other text is not
    a result. Raises ``JSONDecodeError`` when no JSON is found, or when some of it is cut off or
    damaged: an object found there may be only a part of the result.
    """
    try:
        return json.loads(stdout)
    except json.JSONDecodeError as whole:
        decoder = json.JSONDecoder()
        length = len(stdout.rstrip())
        found = None
        found_end = 0
        position = 0
        while start := _JSON_START.search(stdout, position):
            try:
                value, end = decoder.raw_decode(stdout, start.start(1))
            except json.JSONDecodeError as error:
                if _JSON_OPENING.match(stdout, start.start(1)):
                    raise whole from None  # damaged: what follows is inside it
                if error.pos >= length or error.msg.startswith("Unterminated string"):
                    break  # cut off: what follows is inside it
                position = start.end()  # a message that starts with a bracket
                continue
            position = end
            line_rest = stdout[end:].partition("\n")[0]
            if isinstance(value, dict) and not line_rest.strip():
                found = value
                found_end = end
        if found is None or _JSON_CLOSING.search(stdout, found_end):
            raise whole
        return found


def parse_crab_json(args: list[str], result: CmdResult) -> Any:
    """The JSON a finished ``crab <args>`` printed, or a typed error.

    A nonzero exit raises ``RemoteCommandError`` (``detail`` is the output tail);
    output without any JSON raises ``ContractError``.
    """
    if not result.ok:
        raise RemoteCommandError(
            f"`crab {' '.join(args)}` failed on the cluster (exit {result.rc}).",
            detail=output_tail(result),
        )

    try:
        return _parse_json_output(result.stdout)
    except json.JSONDecodeError as exc:
        raise ContractError(
            "Could not parse JSON from the cluster's `crab` output: the remote "
            "CRAB may be missing, too old, or not reachable via the configured "
            "path/venv.",
            detail=f"{exc}; stdout[:500]={result.stdout[:500]!r}; "
            f"stderr[:500]={result.stderr[:500]!r}",
        ) from exc


def check_schema(parsed: Any) -> None:
    """Raise ``CrabOutdatedError`` when a result's contract ``schema`` is not this dashboard's.

    Only a dict that carries a ``schema`` key is checked: lists (``history``) and
    ``crab run --json`` (the engine's ``{job_id, data_dir, system}``) have none and pass.
    The sentences match ``bootstrap.contract_skew``.
    """
    if not isinstance(parsed, dict) or "schema" not in parsed:
        return
    remote = parsed["schema"]
    if remote == CONTRACT_SCHEMA:
        return
    if isinstance(remote, int) and remote > CONTRACT_SCHEMA:
        raise CrabOutdatedError(
            "This cluster's CRAB is newer than the dashboard. "
            "Run crab update on this laptop, then restart crab web.",
            detail=f"schema {remote}, dashboard {CONTRACT_SCHEMA}",
        )
    raise CrabOutdatedError(
        "This cluster's CRAB is older than the dashboard. "
        "Run crab update on the cluster, then reconnect.",
        detail=f"schema {remote!r}, dashboard {CONTRACT_SCHEMA}",
    )


async def run_crab_json(
    transport: Transport, profile: Profile, args: list[str], timeout: float = 30.0
) -> Any:
    """Run ``crab <args>`` (which must include ``--json``), parse and schema-check the result."""
    command = build_crab_command(profile, args)
    result = await transport.run(command, timeout=timeout)
    parsed = parse_crab_json(args, result)
    check_schema(parsed)
    return parsed
