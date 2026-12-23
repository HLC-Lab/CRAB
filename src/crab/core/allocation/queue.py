"""The cluster's job queue: `squeue` text in, running and pending jobs out.

Pure logic with no Slurm call, so tests need no cluster. The text is what
``squeue -a -h -t R,PD -o SQUEUE_FORMAT`` prints, one job per line, fields split on ``|``. Slurm cannot
escape a ``|`` in a job name, but the name is the only free-text field of the line: the id and the
user come first and eleven fixed fields come last, so whatever lies between them is the name.
A line with fewer than fourteen fields is skipped and counted in `Queue.skipped`.

`%T` prints more states than RUNNING and PENDING. `QueueJob.state` is the bucket (RUNNING or
PENDING) and `slurm_state` the state as Slurm printed it.

A running job keeps the hostlist exactly as printed (compressed). A pending job has no `nodes`;
when Slurm has planned it, `expected_nodes` holds the hosts it expects to use. Times stay as
Slurm prints them (`1:02:03`, `1-00:00:00`); `start` is ISO 8601 with the cluster's UTC
offset (squeue prints local time; the offset is added), or None when Slurm has no start time yet.
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any

from crab.core.allocation.hostlist import expand_hostlist

QUEUE_VERSION = 1

# id, user, name, state, node count, nodes, elapsed, limit, time left, reason, start time,
# scheduled nodes, partition, GRES per node.
SQUEUE_FORMAT = "%i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b"
_FIELDS = 14
_TAIL_FIELDS = 11  # the fixed fields after the name: state ... gres

# `%T` states that count as running, and as pending (any state starting with PENDING too).
_RUNNING_STATES = frozenset(
    {"RUNNING", "CONFIGURING", "RESIZING", "SIGNALING", "STAGE_OUT", "COMPLETING"}
)
_PENDING_STATES = frozenset(
    {"PENDING", "REQUEUED", "REQUEUE_HOLD", "REQUEUE_FED", "SPECIAL_EXIT", "RESV_DEL_HOLD"}
)

# squeue prints these where a value is missing or does not apply.
_BLANK = frozenset({"", "N/A", "(null)", "INVALID"})
_CRAB_PREFIX = "crab_"
_ID = re.compile(r"^(\d+)(.*)$")
# A pending array row: `123_[0-99%10]`, `123_[1,3,7-11:2]`. A list squeue cut short has no match.
_ARRAY = re.compile(r"^\d+_\[([0-9,:%-]+)\]$")
_SPAN = re.compile(r"(\d+)(?:-(\d+)(?::(\d+))?)?")
_PRIVATE_DATA = re.compile(r"^\s*PrivateData\s*=\s*(.*?)\s*$", re.MULTILINE)


@dataclass(frozen=True)
class QueueJob:
    """One queued job.

    `nodes` is empty for a pending job; `expected_nodes` is empty when Slurm has not planned one.
    `state` is "RUNNING" or "PENDING" (the bucket); `slurm_state` is what Slurm printed, such as
    "COMPLETING" or "REQUEUE_HOLD".
    `elapsed`, `limit`, `left`, `start` and `gres` are None when squeue printed nothing for them.
    `mine` is true for the current user's jobs, `crab` for a job CRAB submitted (`crab_` name).
    `tasks` is how many array tasks a row such as ``123_[0-99]`` stands for, None when the row is
    not such a list or squeue cut it short.
    """

    id: str
    user: str
    name: str
    state: str
    slurm_state: str
    nodes: str
    node_count: int
    elapsed: str | None
    limit: str | None
    left: str | None
    reason: str
    start: str | None
    expected_nodes: str
    partition: str
    gres: str | None
    mine: bool
    crab: bool
    tasks: int | None = None


@dataclass(frozen=True)
class Queue:
    """The jobs of one `squeue` call: running by size (largest first), pending by start, then id."""

    running: tuple[QueueJob, ...]
    pending: tuple[QueueJob, ...]
    skipped: int


def _nodes(raw: str) -> str:
    return "" if raw in _BLANK else raw


def _text(raw: str) -> str | None:
    return None if raw in _BLANK else raw


def iso_with_offset(raw: str) -> str | None:
    """A Slurm time as ISO 8601 text with a UTC offset, or None when it is blank or not a time.

    Slurm prints the cluster's local time without an offset; this runs on the cluster, so the
    local zone is the cluster's. A time that already has an offset keeps it.
    """
    if raw in _BLANK:
        return None
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.astimezone()  # a naive time is local: attach this zone's offset
    return moment.isoformat(timespec="seconds")


_start = iso_with_offset


def _bucket(slurm_state: str) -> str | None:
    """ "RUNNING" or "PENDING" for a Slurm job state, None for a state this view does not list."""
    if slurm_state in _RUNNING_STATES:
        return "RUNNING"
    if slurm_state in _PENDING_STATES or slurm_state.startswith("PENDING"):
        return "PENDING"
    return None


def _array_tasks(job_id: str) -> int | None:
    """The number of task ids in an array row's id, or None when it does not give them all."""
    match = _ARRAY.match(job_id)
    if match is None:
        return None
    total = 0
    for part in match.group(1).split("%")[0].split(","):  # `%N` limits how many run at once
        span = _SPAN.fullmatch(part)
        if span is None:
            return None
        first = int(span[1])
        last, step = int(span[2] or first), int(span[3] or 1)
        if last < first or step < 1:
            return None
        total += (last - first) // step + 1
    return total


def _job_from_line(line: str, user: str) -> QueueJob | None:
    parts = [part.strip() for part in line.split("|")]
    if len(parts) < _FIELDS:
        return None
    job_id, owner = parts[0], parts[1]
    name = "|".join(parts[2:-_TAIL_FIELDS])
    (slurm_state, count, nodes, elapsed, limit, left, reason) = parts[-_TAIL_FIELDS:-4]
    (start, expected, partition, gres) = parts[-4:]
    state = _bucket(slurm_state)
    if not job_id or state is None:
        return None
    try:
        node_count = int(count)
    except ValueError:
        return None
    return QueueJob(
        id=job_id,
        user=owner,
        name=name,
        state=state,
        slurm_state=slurm_state,
        nodes=_nodes(nodes),
        node_count=node_count,
        elapsed=_text(elapsed),
        limit=_text(limit),
        left=_text(left),
        reason=reason,
        start=_start(start),
        expected_nodes=_nodes(expected),
        partition=partition,
        gres=_text(gres),
        mine=owner == user,
        crab=name.startswith(_CRAB_PREFIX),
        tasks=_array_tasks(job_id),
    )


def _id_key(job_id: str) -> tuple[int, str]:
    """Order ids by their number, then by the array part: `7_9` before `7_10`."""
    match = _ID.match(job_id)
    if match is None:
        return (0, job_id)
    rest = match.group(2)
    digits = re.search(r"\d+", rest)
    return (int(match.group(1)), f"{int(digits.group()):012d}{rest}" if digits else rest)


def parse_squeue(text: str, user: str) -> Queue:
    """Parse squeue text into running and pending jobs.

    Args:
        text: the output of ``squeue -a -h -t R,PD -o SQUEUE_FORMAT``.
        user: the current user, for `QueueJob.mine`.

    A line with too few fields, a bad node count or a state this view does not know is skipped
    and counted; a blank line is ignored.
    """
    running: list[QueueJob] = []
    pending: list[QueueJob] = []
    skipped = 0
    for line in text.splitlines():
        if not line.strip():
            continue
        job = _job_from_line(line, user)
        if job is None:
            skipped += 1
        elif job.state == "RUNNING":
            running.append(job)
        else:
            pending.append(job)
    running.sort(key=lambda job: (-job.node_count, _id_key(job.id)))
    pending.sort(key=lambda job: (job.start is None, job.start or "", _id_key(job.id)))
    return Queue(tuple(running), tuple(pending), skipped)


def private_data_hides_jobs(config_text: str) -> bool | None:
    """Whether ``PrivateData`` in ``scontrol show config`` hides other users' jobs.

    True when the value lists `jobs` (or `all`), False when it does not, None when the text has
    no ``PrivateData`` line.
    """
    match = _PRIVATE_DATA.search(config_text)
    if match is None:
        return None
    values = {value.strip().lower() for value in match.group(1).split(",")}
    return "jobs" in values or "all" in values


def _busy_hosts(running: tuple[QueueJob, ...]) -> int:
    """How many distinct hosts the running jobs hold; a job with an unreadable hostlist adds none."""
    hosts: set[str] = set()
    for job in running:
        try:
            hosts.update(expand_hostlist(job.nodes))
        except ValueError:
            continue
    return len(hosts)


def _job_json(job: QueueJob) -> dict[str, Any]:
    """One job as JSON; `tasks` only when known, so a large queue does not carry a null per job."""
    data = asdict(job)
    if job.tasks is None:
        del data["tasks"]
    return data


def queue_to_json(queue: Queue, user: str, visibility: str, generated_at: str) -> dict[str, Any]:
    """The queue payload `crab jobs --json` prints (without the contract `schema`).

    `visibility` says what the call could see: ``"all"``, ``"own"`` (the site hides other users'
    jobs), ``"mine"`` (only the user's jobs were asked for) or ``"unknown"``.
    """
    return {
        "queue_version": QUEUE_VERSION,
        "generated_at": generated_at,
        "user": user,
        "visibility": visibility,
        "running": [_job_json(job) for job in queue.running],
        "pending": [_job_json(job) for job in queue.pending],
        "counts": {
            "running": len(queue.running),
            "pending": len(queue.pending),
            "nodes_busy": _busy_hosts(queue.running),
        },
        "skipped": queue.skipped,
    }
