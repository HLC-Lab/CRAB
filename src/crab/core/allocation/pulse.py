"""The machine's pulse: `sdiag` counters and `scontrol show partition` totals.

Pure logic with no Slurm call. A plain user can read both even where the site hides other users'
jobs and the node state (`PrivateData`): `sdiag` counts the whole machine, `scontrol show
partition` lists each partition's size. Each parser tolerates missing lines: what is missing is
`None`, never a failure.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

PULSE_VERSION = 1

# `Data since      Mon Dec 21 00:00:00 2026 (1797811200)`: the date text, then its epoch.
_EPOCH = re.compile(r"\((\d{9,})\)")
_KEY_LINE = re.compile(r"^\s*([A-Za-z][A-Za-z ()]*?):\s+(\S.*?)\s*$")
_INT = re.compile(r"^-?\d+$")

# `Jobs ...` counters of the top of the sdiag output, and the JSON key each one fills.
_JOB_COUNTERS = {
    "Jobs submitted": "submitted",
    "Jobs started": "started",
    "Jobs completed": "completed",
    "Jobs canceled": "canceled",
    "Jobs failed": "failed",
    "Jobs pending": "pending",
    "Jobs running": "running",
}
# The cycle lines of the main scheduler and of the backfill section, and the JSON key of each.
_CYCLE_FIELDS = {
    "Last cycle": "last_cycle_us",
    "Mean cycle": "mean_cycle_us",
    "Last queue length": "last_queue_length",
}


def _iso(epoch: int) -> str:
    """The epoch as ISO 8601 with the zone of this machine: sdiag runs on the cluster."""
    return datetime.fromtimestamp(epoch).astimezone().isoformat(timespec="seconds")


def _epoch_of(text: str) -> str | None:
    match = _EPOCH.search(text)
    return _iso(int(match.group(1))) if match else None


def _section_of(line: str) -> str | None:
    """The section a non-indented sdiag line opens, or None for a line that opens none."""
    if line.startswith("Main schedule statistics"):
        return "schedule"
    if line.startswith("Backfilling stats"):
        return "backfill"
    return None


def parse_sdiag(text: str) -> dict[str, Any] | None:
    """The pulse of one `sdiag` text, or None when it holds nothing readable.

    The answer has `running`, `pending`, `submitted`, `started`, `completed`, `canceled` and
    `failed` (whole-machine job counts), `since` (the start of the counters, ISO 8601 with the
    cluster's offset), and `schedule` and `backfill` (`last_cycle_us`, `mean_cycle_us`,
    `last_queue_length`; `backfill` also `last_cycle_at`). Whatever the text lacks is `None`,
    and a section with no readable line is `None` as a whole.
    """
    pulse: dict[str, Any] = {key: None for key in _JOB_COUNTERS.values()}
    pulse["since"] = None
    sections: dict[str, dict[str, Any]] = {}
    section: str | None = None
    found = False
    for raw in text.splitlines():
        if not raw.strip():
            continue
        if not raw[0].isspace():
            opened = _section_of(raw)
            if opened is not None:
                section = opened
                sections.setdefault(section, {})
                continue
            if raw.startswith("Data since"):
                pulse["since"] = _epoch_of(raw)
                found = found or pulse["since"] is not None
                continue
            if not _KEY_LINE.match(raw) or raw.rstrip().endswith(":"):
                section = None  # another block (RPC statistics, ...)
        match = _KEY_LINE.match(raw)
        if match is None:
            continue
        key, value = match.group(1).strip(), match.group(2)
        if section is None:
            name = _JOB_COUNTERS.get(key)
            if name is not None and _INT.match(value):
                pulse[name] = int(value)
                found = True
            continue
        fields = sections[section]
        if key in _CYCLE_FIELDS and _INT.match(value) and _CYCLE_FIELDS[key] not in fields:
            fields[_CYCLE_FIELDS[key]] = int(value)
            found = True
        elif key == "Last cycle when" and section == "backfill":
            fields["last_cycle_at"] = _epoch_of(value)
    if not found:
        return None
    pulse["schedule"] = _section(sections.get("schedule"), False)
    pulse["backfill"] = _section(sections.get("backfill"), True)
    return pulse


def _section(fields: dict[str, Any] | None, with_time: bool) -> dict[str, Any] | None:
    """A cycle section with every key present (missing ones `None`), or None when it has no line."""
    if not fields:
        return None
    section: dict[str, Any] = {name: fields.get(name) for name in _CYCLE_FIELDS.values()}
    if with_time:
        section["last_cycle_at"] = fields.get("last_cycle_at")
    return section


def _gpus_of(tres: str | None) -> int | None:
    """The GPU count of a `TRES=` text such as `cpu=8,gres/gpu=4`: 0 without one, None without TRES."""
    if tres is None:
        return None
    for item in tres.split(","):
        name, _, value = item.partition("=")
        if name == "gres/gpu" and _INT.match(value):
            return int(value)
    return 0


def _number(value: str | None) -> int | None:
    return int(value) if value is not None and _INT.match(value) else None


def parse_partitions(text: str) -> list[dict[str, Any]]:
    """The partitions of `scontrol show partition`: name, state, size and time limit of each.

    Each entry has `name`, `state` (`UP`, `DOWN`, ...), `nodes` (`TotalNodes`), `cpus`
    (`TotalCPUs`), `gpus` (`gres/gpu` of `TRES`), `max_time` (`MaxTime`, as printed) and `hosts`
    (the `Nodes` host list). A value the text lacks is `None`; a block with no `PartitionName`
    is skipped.
    """
    partitions: list[dict[str, Any]] = []
    for block in re.split(r"\n\s*\n", text):
        fields: dict[str, str] = {}
        for token in block.split():
            key, sep, value = token.partition("=")
            if sep:
                fields.setdefault(key, value)
        name = fields.get("PartitionName")
        if not name:
            continue
        partitions.append(
            {
                "name": name,
                "state": fields.get("State"),
                "nodes": _number(fields.get("TotalNodes")),
                "cpus": _number(fields.get("TotalCPUs")),
                "gpus": _gpus_of(fields.get("TRES")),
                "max_time": fields.get("MaxTime"),
                "hosts": fields.get("Nodes"),
            }
        )
    return partitions
