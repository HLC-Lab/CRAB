"""Measured network traffic: the NIC counters of the nodes of the user's own running jobs.

A normal user cannot read switch counters. What they can do is read the NIC counters of nodes
they already hold: `crab traffic --json` runs one `srun --overlap` step inside each running job of
the user (never a new allocation) that executes `crab traffic --sample` on every node of the job;
each node reads its NIC counters twice, `interval` seconds apart. This module runs those steps
(`measure_jobs`), reads the optional admin file (`read_admin_links`) and assembles the payload
(`traffic_payload`). The commands run through the injected scheduler, so it does no IO of its own
besides the admin file.

At most `MAX_JOBS` jobs are sampled (largest first), `POOL_SIZE` steps at a time, each with a time
limit of the interval plus `STEP_SLACK_S`; `total_timeout_s` is the bound for the whole call.
Heterogeneous jobs (their id has a ``+``) are not sampled, and a note says so.

The admin file is published by the cluster's administrators and named by the preset's
`fabric_counters` key. It holds per-link loads they can read from the switches::

    {"generated_at": "2026-03-01T12:00:00Z",
     "links": [{"a": "<group id or switch name>", "b": "...", "load": 0.42, "xmit_wait": 12.5}]}

`load` is 0 to 1; `xmit_wait` is optional. A file older than `STALE_AFTER_S` is passed through
with `stale` set; a missing or damaged file gives a note and no links, never an error.

The payload, `traffic_version` 1: ``{"traffic_version", "generated_at", "interval_s", "measured",
"hosts", "links", "links_source", "links_generated_at", "links_stale", "failed", "skipped_jobs",
"notes"}``. `measured` is true when at least one NIC of one host has a rate. `hosts` maps a host to ``{"nics": [{name, kind, gbps_out, gbps_in, xmit_wait_per_s,
link_layer}], "job"}``; `links_source` is "admin-file" when a file was read, else None.
"""

from __future__ import annotations

import json
import math
import os
import stat
import subprocess
import sys
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_detail import short_name
from crab.core.allocation.queue import QueueJob
from crab.core.execution.nic_counters import Sample, nic_rates, parse_sample

TRAFFIC_VERSION = 1
DEFAULT_INTERVAL_S = 2.0
MAX_JOBS = 16
POOL_SIZE = 4
STEP_SLACK_S = 30.0
STALE_AFTER_S = 600
SOURCE_ADMIN_FILE = "admin-file"

_ADMIN_FILE_MAX_BYTES = 8 * 1024 * 1024
_NOTE_NAMES_SHOWN = 5
_ERROR_TAIL_CHARS = 200
_HET_NOTE = "Heterogeneous jobs are not sampled ({count} skipped)."
_NO_RATE_NOTE = (
    "No NIC gave a rate: the nodes answered, but none of their NICs has counters that can be "
    "turned into one."
)


class TrafficScheduler(Protocol):
    """What the measurement needs from the scheduler (`SlurmScheduler` has it)."""

    def sample_via_job(self, job: str, nodes: int, argv: list[str], timeout: float) -> str: ...


def sample_argv(interval_s: float) -> list[str]:
    """What runs on each node: this interpreter's `crab traffic --sample`."""
    return [sys.executable, "-m", "crab", "traffic", "--sample", "--interval", f"{interval_s:g}"]


def total_timeout_s(interval_s: float, jobs: int = MAX_JOBS) -> float:
    """The longest `measure_jobs` can take for `jobs` jobs: one wave of steps per `POOL_SIZE` jobs."""
    waves = math.ceil(min(jobs, MAX_JOBS) / POOL_SIZE)
    return waves * (interval_s + STEP_SLACK_S)


# --------------------------------------------------------------------------- #
# measuring
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Measurement:
    """The result of sampling the user's jobs.

    `hosts` is the payload's `hosts` map; `failed` lists ``{"host", "job", "reason"}`` for every
    node that gave no counters; `notes` are one line per NIC problem; `skipped_jobs` counts the
    running jobs beyond `MAX_JOBS` that were not sampled.
    """

    hosts: dict[str, dict[str, Any]] = field(default_factory=dict)
    failed: list[dict[str, Any]] = field(default_factory=list)
    skipped_jobs: int = 0
    notes: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _StepResult:
    job: QueueJob
    expected: list[str]
    samples: list[Sample]
    reason: str | None  # why the step failed, None when it ended cleanly


def _error_reason(error: Exception, timeout: float) -> str:
    """One short line on why a step failed."""
    if isinstance(error, subprocess.TimeoutExpired):
        return f"it did not answer in {timeout:g} s"
    if isinstance(error, subprocess.CalledProcessError):
        stderr = error.stderr if isinstance(error.stderr, str) else ""
        tail = stderr.strip().splitlines()[-1:] or [""]
        text = f"it exited with status {error.returncode}"
        return f"{text}: {tail[0][:_ERROR_TAIL_CHARS]}" if tail[0] else text
    return f"{type(error).__name__}: {error}"[:_ERROR_TAIL_CHARS]


def _output_text(output: object) -> str:
    if isinstance(output, bytes):
        return output.decode(errors="replace")
    return output if isinstance(output, str) else ""


def _parse_samples(text: str) -> list[Sample]:
    samples = [parse_sample(line) for line in text.splitlines() if line.strip()]
    return [sample for sample in samples if sample is not None]


def _expected_hosts(job: QueueJob) -> list[str]:
    try:
        return expand_hostlist(job.nodes)
    except ValueError:
        return []


def _run_step(
    scheduler: TrafficScheduler, job: QueueJob, argv: list[str], timeout: float
) -> _StepResult:
    """Run the sample step of one job; a failure is part of the result, never raised."""
    expected = _expected_hosts(job)
    try:
        text = scheduler.sample_via_job(job.id, job.node_count, argv, timeout)
    except subprocess.CalledProcessError as error:
        # Some nodes may have answered before the step failed.
        return _StepResult(
            job, expected, _parse_samples(_output_text(error.stdout)), _error_reason(error, timeout)
        )
    except (OSError, subprocess.SubprocessError) as error:
        return _StepResult(job, expected, [], _error_reason(error, timeout))
    return _StepResult(job, expected, _parse_samples(text), None)


def _nic_notes(problems: dict[str, list[str]]) -> list[str]:
    """One note per distinct problem, naming the first few `host nic` pairs it hit."""
    notes = []
    for reason, where in problems.items():
        shown = ", ".join(where[:_NOTE_NAMES_SHOWN])
        more = len(where) - _NOTE_NAMES_SHOWN
        notes.append(f"{reason.rstrip('.')} ({shown}{f' and {more} more' if more > 0 else ''}).")
    return notes


def measure_jobs(
    scheduler: TrafficScheduler, jobs: Sequence[QueueJob], interval_s: float
) -> Measurement:
    """Sample every node of the first `MAX_JOBS` of `jobs` (largest first), `POOL_SIZE` at a time.

    A node that two jobs share is reported once, for the first (larger) job. A step that fails
    puts its silent nodes under `failed` with the reason and keeps the nodes that answered. A host
    is never in both `hosts` and `failed`: one that any step reached is measured, and a host that
    several steps missed is listed once. A heterogeneous job (id with a ``+``) is not sampled and
    is not counted in `skipped_jobs`; a note names how many were left out.
    """
    plain = [job for job in jobs if "+" not in job.id]
    het = len(jobs) - len(plain)
    chosen = plain[:MAX_JOBS]
    argv = sample_argv(interval_s)
    timeout = interval_s + STEP_SLACK_S
    with ThreadPoolExecutor(max_workers=POOL_SIZE) as pool:
        futures = [pool.submit(_run_step, scheduler, job, argv, timeout) for job in chosen]
        steps = [future.result() for future in futures]
    hosts: dict[str, dict[str, Any]] = {}
    missed: list[dict[str, Any]] = []
    problems: dict[str, list[str]] = {}
    for step in steps:
        answered: set[str] = set()
        for sample in step.samples:
            host = sample.host if sample.host in step.expected else short_name(sample.host)
            answered.add(host)
            if host in hosts:
                continue
            nics = []
            for rate in nic_rates(sample.first, sample.second, sample.elapsed_s):
                nics.append(
                    {
                        "name": rate.name,
                        "kind": rate.kind,
                        "gbps_out": rate.gbps_out,
                        "gbps_in": rate.gbps_in,
                        "xmit_wait_per_s": rate.xmit_wait_per_s,
                        "link_layer": rate.link_layer,
                    }
                )
                for note in rate.notes:
                    problems.setdefault(note, []).append(f"{host} {rate.name}")
            hosts[host] = {"nics": nics, "job": step.job.id}
        silent = [host for host in step.expected if host not in answered]
        reason = step.reason or "it printed no counters"
        missed.extend({"host": host, "job": step.job.id, "reason": reason} for host in silent)
        if not step.expected and not step.samples:
            missed.append({"host": None, "job": step.job.id, "reason": reason})
    # A later step may have reached a host an earlier one missed: build `failed` only now.
    failed: list[dict[str, Any]] = []
    listed: set[str] = set()
    for entry in missed:
        host = entry["host"]
        if host is not None and (host in hosts or host in listed):
            continue
        if host is not None:
            listed.add(host)
        failed.append(entry)
    notes = _nic_notes(problems)
    if het:
        notes.insert(0, _HET_NOTE.format(count=het))
    return Measurement(hosts, failed, max(0, len(plain) - MAX_JOBS), notes)


# --------------------------------------------------------------------------- #
# the admin file
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class AdminLinks:
    """What the admin file said. `parsed` is False when it could not be read or understood.

    `stale` is true when the file is older than `STALE_AFTER_S` or its age is unknown.
    """

    parsed: bool
    links: list[dict[str, Any]]
    generated_at: str | None
    stale: bool
    notes: list[str]


def _unparsed(note: str) -> AdminLinks:
    return AdminLinks(False, [], None, False, [note])


def _moment(text: object) -> datetime | None:
    """An ISO 8601 time; one without a zone is taken as UTC. None for anything else."""
    if not isinstance(text, str):
        return None
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=timezone.utc)


def _number(value: object) -> float | None:
    """`value` as a finite number, or None (a bool is not a number here)."""
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return None
    return value


def _link(entry: object) -> dict[str, Any] | None:
    if not isinstance(entry, dict):
        return None
    a, b, load = entry.get("a"), entry.get("b"), _number(entry.get("load"))
    if not isinstance(a, str) or not a or not isinstance(b, str) or not b:
        return None
    if load is None or not 0 <= load <= 1:
        return None
    wait = _number(entry.get("xmit_wait"))
    return {
        "a": a,
        "b": b,
        "load": load,
        "xmit_wait": wait if wait is not None and wait >= 0 else None,
    }


def _read_limited(path: Path) -> str | None:
    """The file's text, or None when it holds more than the size cap.

    Raises:
        OSError: the path cannot be read, or is not a regular file (a FIFO would block on open).
    """
    info = os.stat(path)
    if not stat.S_ISREG(info.st_mode):
        raise OSError("not a regular file")
    if info.st_size > _ADMIN_FILE_MAX_BYTES:
        return None
    with path.open("rb") as handle:
        data = handle.read(_ADMIN_FILE_MAX_BYTES + 1)
    if len(data) > _ADMIN_FILE_MAX_BYTES:
        return None
    return data.decode("utf-8")


def read_admin_links(path: str, now: datetime) -> AdminLinks:
    """Read the admin link file at `path` (`~` is expanded) as of `now`. Never raises.

    A link needs non-empty text `a` and `b` and a `load` from 0 to 1; others are skipped and
    counted in one note. An unusable `xmit_wait` is dropped from its link. Only a regular file
    under the size cap is read (checked with `stat`, before the file is opened).
    """
    resolved = Path(os.path.expanduser(path))
    try:
        text = _read_limited(resolved)
    except (OSError, UnicodeDecodeError) as error:
        return _unparsed(f"The admin counters file {path} cannot be read: {error}.")
    if text is None:
        return _unparsed(f"The admin counters file {path} is too large to read.")
    try:
        data = json.loads(text)
    except ValueError:
        return _unparsed(f"The admin counters file {path} is not valid JSON.")
    entries = data.get("links") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        return _unparsed(f'The admin counters file {path} has no "links" list.')
    notes: list[str] = []
    links = [link for link in (_link(entry) for entry in entries) if link is not None]
    if len(links) < len(entries):
        notes.append(
            f"{len(entries) - len(links)} links of the admin counters file were skipped "
            "(each needs text a and b and a load from 0 to 1)."
        )
    raw_time = data.get("generated_at")
    generated = _moment(raw_time)
    stale = False
    if generated is None:
        stale = True
        notes.append("The admin counters file has no usable generated_at, so its age is unknown.")
    elif (now - generated).total_seconds() > STALE_AFTER_S:
        stale = True
        notes.append(
            f"The admin counters file is older than {STALE_AFTER_S // 60} minutes "
            f"(generated {raw_time})."
        )
    return AdminLinks(True, links, raw_time if generated is not None else None, stale, notes)


# --------------------------------------------------------------------------- #
# the payload
# --------------------------------------------------------------------------- #
def _has_rate(hosts: dict[str, dict[str, Any]]) -> bool:
    """Whether any NIC of any host has a rate (zero counts: an idle NIC was measured)."""
    return any(
        nic.get(key) is not None
        for host in hosts.values()
        for nic in host.get("nics", [])
        for key in ("gbps_out", "gbps_in", "xmit_wait_per_s")
    )


def traffic_payload(
    generated_at: str,
    interval_s: float,
    measurement: Measurement | None,
    admin: AdminLinks | None,
    notes: list[str],
) -> dict[str, Any]:
    """The `crab traffic --json` payload (without the contract `schema`).

    `measurement` is None when no node was sampled (no job of the user, or `squeue` failed);
    `notes` then says why. `admin` is None when the preset names no admin file. `measured` is true
    when at least one NIC of one node has a rate; nodes that answered with no usable counter
    (a Slingshot NIC, saturated or missing counters) are still in `hosts`, and a note says so.
    """
    measured = measurement if measurement is not None else Measurement()
    admin_notes = admin.notes if admin is not None else []
    has_rate = _has_rate(measured.hosts)
    rate_notes = [_NO_RATE_NOTE] if measured.hosts and not has_rate else []
    return {
        "traffic_version": TRAFFIC_VERSION,
        "generated_at": generated_at,
        "interval_s": interval_s,
        "measured": has_rate,
        "hosts": measured.hosts,
        "links": admin.links if admin is not None else [],
        "links_source": SOURCE_ADMIN_FILE if admin is not None and admin.parsed else None,
        "links_generated_at": admin.generated_at if admin is not None else None,
        "links_stale": admin.stale if admin is not None else False,
        "failed": measured.failed,
        "skipped_jobs": measured.skipped_jobs,
        "notes": [*notes, *measured.notes, *rate_notes, *admin_notes],
    }
