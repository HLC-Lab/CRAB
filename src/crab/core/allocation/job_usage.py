"""Live usage of the user's own running jobs: `sstat` (CPU, memory per step), `sacct` (energy).

Pure logic with no Slurm call. A plain user can read both for their own jobs even where the site
hides everything else. The texts are the parsable ones (`-P`, no header, `|` between fields).
A value that is blank, `Unknown` or `n/a` is `None`.
"""

from __future__ import annotations

import re
from typing import Any

_BLANK = frozenset({"", "unknown", "n/a", "none", "invalid"})
_SIZE = re.compile(r"^(\d+(?:\.\d+)?)([KMGTP]?)$", re.IGNORECASE)
_UNITS = {"": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4, "P": 1024**5}


def _cpu_seconds(raw: str) -> float | None:
    """An `AveCPU` such as `1-00:00:10`, `01:02:03`, `12:40.500` or `00:00.250` in seconds."""
    text = raw.strip()
    if text.lower() in _BLANK:
        return None
    days = 0
    if "-" in text:
        day_text, _, text = text.partition("-")
        if not day_text.isdigit():
            return None
        days = int(day_text)
    try:
        parts = [float(part) for part in text.split(":")]
    except ValueError:
        return None
    if not 1 <= len(parts) <= 3:
        return None
    seconds = 0.0
    for part in parts:
        seconds = seconds * 60 + part
    return days * 86400 + seconds


def _bytes(raw: str) -> int | None:
    """A `MaxRSS` such as `10240K`, `2048M`, `1.5G` or a plain byte count, in bytes."""
    text = raw.strip()
    if text.lower() in _BLANK:
        return None
    match = _SIZE.match(text)
    if match is None:
        return None
    return int(float(match.group(1)) * _UNITS[match.group(2).upper()])


def parse_sstat(text: str) -> list[dict[str, Any]]:
    """The steps of `sstat -j JOB -a -n -P --format=JobID,AveCPU,MaxRSS`, in the order printed.

    Each entry has `step` (`batch`, `extern` or the step number: what follows the job id and its
    dot), `ave_cpu_s` (seconds) and `max_rss_bytes`. A line that is not readable is skipped.
    """
    steps: list[dict[str, Any]] = []
    for line in text.splitlines():
        fields = line.strip().split("|")
        if len(fields) < 3:
            continue
        step_id = fields[0].partition(".")[2]
        if not step_id:
            continue
        steps.append(
            {
                "step": step_id,
                "ave_cpu_s": _cpu_seconds(fields[1]),
                "max_rss_bytes": _bytes(fields[2]),
            }
        )
    return steps


def parse_energy(text: str, job_id: str) -> int | None:
    """The joules of `sacct -j JOB -n -X -P -o JobID,ConsumedEnergyRaw` for `job_id`, or None.

    None when the line is missing, blank, not a number, or 0 (the site does not meter energy).
    """
    for line in text.splitlines():
        fields = line.strip().split("|")
        if len(fields) < 2 or fields[0] != job_id:
            continue
        try:
            joules = int(float(fields[1]))
        except ValueError:
            return None
        return joules if joules > 0 else None
    return None
