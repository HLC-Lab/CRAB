"""A forecast: where and when a job shape would start, from `sbatch --test-only`.

Pure logic with no Slurm call. `sbatch --test-only` validates a request and prints Slurm's
estimate on stderr, `sbatch: Job <id> to start at <time> using <n> processors on nodes <list> in
partition <name>`; it submits nothing. A shape comes from `#SBATCH` directives (a run config's,
or a preset's) and from flags; only the keys that decide where and when a job lands are kept.

Every value ends up in an argument of a command that is run without a shell, but each is still
checked: a value starting with `-` could be read as another option.
"""

from __future__ import annotations

import re
import shlex
from collections.abc import Iterable
from dataclasses import dataclass, replace
from typing import Any

from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist
from crab.core.allocation.queue import iso_with_offset

FORECAST_VERSION = 1

_NODES = re.compile(r"^[1-9]\d*(-[1-9]\d*)?$")
_TIME = re.compile(r"^(\d+|\d+:\d{1,2}|\d+:\d{1,2}:\d{1,2}|\d+-\d+(:\d{1,2}){0,2})$")
_GRES = re.compile(
    r"^[A-Za-z][A-Za-z0-9_]*(:[A-Za-z0-9_.]+)*(,[A-Za-z][A-Za-z0-9_]*(:[A-Za-z0-9_.]+)*)*$"
)
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.,:+@-]*$")

# The sbatch keys that shape a forecast (long name), and the short options that stand for them.
_SHORT = {
    "A": "account",
    "q": "qos",
    "p": "partition",
    "N": "nodes",
    "t": "time",
    "C": "constraint",
    "c": "cpus-per-task",
}
_FIELD_KEYS = frozenset({"nodes", "time", "gres", "account", "qos", "partition"})
_EXTRA = ("constraint", "reservation", "cpus-per-task", "gpus-per-node", "mem")

_START = re.compile(
    r"Job\s+\d+\s+to\s+start\s+at\s+(\S+)(?:\s+\S+){0,3}?\s+using\s+(\d+)\s+processors\s+"
    r"on\s+nodes?\s+(\S+)\s+in\s+partition\s+(\S+)"
)
_ERROR_LINE = re.compile(r"^(?:sbatch:\s*)?error:\s*(.*\S)\s*$")


@dataclass(frozen=True)
class ForecastShape:
    """The request of a forecast; a field that is `None` (or false) is left out of the command.

    `nodes` is a count or a `min-max` range as Slurm takes it, `time` a Slurm time limit (minutes
    or `[D-]HH:MM[:SS]`), `gres` such as `gpu:4`. `extra` holds the other kept keys (constraint,
    reservation, cpus-per-task, gpus-per-node, mem) as `(key, value)` pairs.
    """

    nodes: str | None = None
    time: str | None = None
    account: str | None = None
    qos: str | None = None
    partition: str | None = None
    gres: str | None = None
    exclusive: bool = False
    extra: tuple[tuple[str, str], ...] = ()

    def validate(self) -> None:
        """Raise ValueError naming the first value Slurm or the command line must not see."""
        checks: list[tuple[str, str | None, re.Pattern[str]]] = [
            ("nodes", self.nodes, _NODES),
            ("time", self.time, _TIME),
            ("account", self.account, _NAME),
            ("qos", self.qos, _NAME),
            ("partition", self.partition, _NAME),
            ("gres", self.gres, _GRES),
        ]
        checks += [(key, value, _NAME) for key, value in self.extra]
        for label, value, pattern in checks:
            if value is not None and not pattern.match(value):
                raise ValueError(f"'{value}' is not a valid {label} for a forecast")


def _directive_pairs(lines: Iterable[str]) -> Iterable[tuple[str, str | bool]]:
    """(long key, value or True) of each `#SBATCH` line or bare directive; unreadable ones skipped."""
    for line in lines:
        text = line.strip()
        if text.startswith("#SBATCH"):
            text = text[len("#SBATCH") :].strip()
        try:
            tokens = shlex.split(text)
        except ValueError:
            continue
        if not tokens or not tokens[0].startswith("-"):
            continue
        first = tokens[0]
        if first.startswith("--"):
            key, equals, value = first[2:].partition("=")
            rest: str | None = value if equals else (tokens[1] if len(tokens) > 1 else None)
        else:
            key = _SHORT.get(first[1:2], first[1:2])
            glued = first[2:].lstrip("=")
            rest = glued if glued else (tokens[1] if len(tokens) > 1 else None)
        key = _SHORT.get(key, key) if len(key) == 1 else key
        yield key, (rest if rest is not None else True)


def shape_from_directives(lines: Iterable[str]) -> ForecastShape:
    """The forecast shape of `#SBATCH` directive lines; later lines win.

    Keeps nodes, time, account, qos, partition, gres, exclusive and the `_EXTRA` keys; drops the
    rest (job name, log paths, mail, tasks per node, ...).
    """
    fields: dict[str, Any] = {}
    extra: dict[str, str] = {}
    for key, value in _directive_pairs(lines):
        if key == "exclusive":
            fields["exclusive"] = value is True or str(value).lower() not in ("no", "false")
        elif value is True:
            continue
        elif key in _FIELD_KEYS:
            fields[key] = value
        elif key in _EXTRA:
            extra[key] = str(value)
    return ForecastShape(**fields, extra=tuple(sorted(extra.items())))


def with_overrides(
    shape: ForecastShape,
    *,
    nodes: int | None = None,
    gpus_per_node: int | None = None,
    time: str | None = None,
    qos: str | None = None,
    account: str | None = None,
    partition: str | None = None,
    exclusive: bool | None = None,
) -> ForecastShape:
    """`shape` with the flags that were given put over it (a flag that is `None` changes nothing).

    Raises:
        ValueError: `nodes` is below 1 or `gpus_per_node` below 0.
    """
    changes: dict[str, Any] = {}
    if nodes is not None:
        if nodes < 1:
            raise ValueError("nodes must be at least 1")
        changes["nodes"] = str(nodes)
    if gpus_per_node is not None:
        if gpus_per_node < 0:
            raise ValueError("gpus per node cannot be negative")
        changes["gres"] = f"gpu:{gpus_per_node}" if gpus_per_node else None
    for name, value in (
        ("time", time),
        ("qos", qos),
        ("account", account),
        ("partition", partition),
    ):
        if value is not None:
            changes[name] = value
    if exclusive is not None:
        changes["exclusive"] = exclusive
    return replace(shape, **changes)


def forecast_argv(shape: ForecastShape) -> list[str]:
    """The `sbatch --test-only` command of a shape. It submits nothing: `--wrap true` is never run.

    Raises:
        ValueError: a value of the shape is not safe or not valid.
    """
    shape.validate()
    argv = ["sbatch", "--test-only"]
    for flag, value in (
        ("account", shape.account),
        ("qos", shape.qos),
        ("partition", shape.partition),
        ("nodes", shape.nodes),
        ("gres", shape.gres),
        ("time", shape.time),
    ):
        if value is not None:
            argv.append(f"--{flag}={value}")
    if shape.exclusive:
        argv.append("--exclusive")
    argv += [f"--{key}={value}" for key, value in shape.extra]
    return [*argv, "--wrap", "true"]


def shape_to_json(shape: ForecastShape) -> dict[str, Any]:
    """The shape as the answer echoes it: only the fields that were set."""
    shown: dict[str, Any] = {
        key: value
        for key, value in (
            ("nodes", shape.nodes),
            ("time", shape.time),
            ("account", shape.account),
            ("qos", shape.qos),
            ("partition", shape.partition),
            ("gres", shape.gres),
        )
        if value is not None
    }
    if shape.exclusive:
        shown["exclusive"] = True
    shown.update(dict(shape.extra))
    return shown


def _refusal(rc: int, text: str) -> str:
    """One line that says why Slurm refused: its `error:` lines, else the first line, else the exit code."""
    errors = []
    for line in text.splitlines():
        match = _ERROR_LINE.match(line.strip())
        if match is not None:
            errors.append(match.group(1))
    if errors:
        return "; ".join(errors)
    for line in text.splitlines():
        stripped = line.strip()
        if stripped:
            return stripped
    return f"sbatch exited with code {rc}"


def refused_answer(reason: str) -> dict[str, Any]:
    """The forecast keys of a request that got no estimate: empty, with the one-line `reason`."""
    return {
        "start": None,
        "nodes": [],
        "hostlist": None,
        "partition": None,
        "processors": None,
        "refused": reason,
    }


def parse_test_only(rc: int, stdout: str, stderr: str) -> dict[str, Any]:
    """What `sbatch --test-only` said: the estimate, or why it refused.

    The answer has `start` (ISO 8601 with the cluster's offset), `nodes` (the host names,
    expanded), `hostlist` (as Slurm printed it), `partition`, `processors` and `refused` (one
    line, or `None`). A refusal leaves the first five empty.
    """
    match = _START.search(stderr) or _START.search(stdout)
    if rc == 0 and match is not None:
        raw_start, processors, hostlist, partition = match.groups()
        try:
            nodes = expand_hostlist(hostlist)
        except ValueError:
            nodes = []
        return {
            "start": iso_with_offset(raw_start),
            "nodes": nodes,
            "hostlist": compress_hostlist(nodes) if nodes else hostlist,
            "partition": partition,
            "processors": int(processors),
            "refused": None,
        }
    reason = "Slurm printed no start estimate" if rc == 0 else _refusal(rc, stderr or stdout)
    return refused_answer(reason)
