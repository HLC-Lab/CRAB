"""Typed answer of ``/api/remotes/{name}/queue``.

The models mirror ``crab.core.allocation.queue.queue_to_json`` (what ``crab jobs --json`` prints);
the answer mirrors ``contract.gather_jobs``. The JSON key ``schema`` is the contract schema number:
the Python field is ``contract_schema`` because ``schema`` shadows a pydantic model method.
Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_validator,
    model_serializer,
)

from crab.core.allocation.queue import QUEUE_VERSION


class JobUsageStep(BaseModel):
    """The live usage of one step of an own running job, from `sstat`.

    `step` is `batch`, `extern` or the step number; `ave_cpu_s` is the average CPU time in
    seconds and `max_rss_bytes` the peak resident memory. Either is null when `sstat` printed none.
    """

    step: str
    ave_cpu_s: float | None = None
    max_rss_bytes: int | None = None


class JobUsage(BaseModel):
    steps: list[JobUsageStep] = Field(default_factory=list)


class QueueJob(BaseModel):
    """One running or pending job.

    `state` is "RUNNING" or "PENDING" (the bucket); `slurm_state` is Slurm's own state, such as
    "COMPLETING". `nodes` is empty for a pending job; `expected_nodes` holds the hosts Slurm plans for it, or
    is empty. `start` is ISO 8601 with the cluster's UTC offset, or null. `mine` marks the current
    user's jobs and `crab` the jobs CRAB submitted (name starts with `crab_`). `usage` and
    `energy_j` (joules) are present only on the user's own running jobs, when `usage` was asked
    for and the site let `sstat` and `sacct` answer. `tasks` is how many array tasks a pending
    row such as ``123_[0-99]`` stands for; it is left out when the id does not say.
    """

    id: str
    user: str
    name: str
    state: str
    slurm_state: str
    nodes: str
    node_count: int
    elapsed: str | None = None
    limit: str | None = None
    left: str | None = None
    reason: str
    start: str | None = None
    expected_nodes: str
    partition: str
    gres: str | None = None
    mine: bool
    crab: bool
    tasks: int | None = None
    usage: JobUsage | None = None
    energy_j: int | None = None

    @model_serializer(mode="wrap")
    def _without_absent_usage(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        """`tasks`, `usage` and `energy_j` are left out when the cluster sent none."""
        data = handler(self)
        for key in ("tasks", "usage", "energy_j"):
            if data.get(key) is None:
                data.pop(key, None)
        return data


class QueueCounts(BaseModel):
    running: int
    pending: int
    nodes_busy: int


class QueueGone(BaseModel):
    """The ids that left each list since the answer the browser holds."""

    running: list[str] = Field(default_factory=list)
    pending: list[str] = Field(default_factory=list)


class QueueAnswer(BaseModel):
    """The cluster's queue, or `available: false` with a note.

    `visibility` is "all", "own" (the site hides other users' jobs), "mine" (only the user's
    jobs were asked for) or "unknown".

    `rev` names this answer's jobs. Asked with ``since=<rev>``, the dashboard may answer with
    only the differences: `base` is then that revision, `running` and `pending` hold the new and
    changed jobs (a change of `elapsed` or `left` alone does not count) and `gone` the ids that
    left. `counts` are always those of the whole queue.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    queue_version: int | None = None
    generated_at: str | None = None
    user: str | None = None
    visibility: str | None = None
    running: list[QueueJob] = Field(default_factory=list)
    pending: list[QueueJob] = Field(default_factory=list)
    counts: QueueCounts | None = None
    skipped: int = 0
    rev: str | None = None
    base: str | None = None
    gone: QueueGone | None = None
    available: bool | None = None
    note: str | None = None

    @field_validator("queue_version")
    @classmethod
    def _known_version(cls, value: int | None) -> int | None:
        """A queue payload of another version is a contract error, not a guess."""
        if value is not None and value != QUEUE_VERSION:
            raise ValueError(f"queue_version {value} is not {QUEUE_VERSION}")
        return value
