"""Typed answer of ``/api/remotes/{name}/queue``.

The models mirror ``crab.core.allocation.queue.queue_to_json`` (what ``crab jobs --json`` prints);
the answer mirrors ``contract.gather_jobs``. The JSON key ``schema`` is the contract schema number:
the Python field is ``contract_schema`` because ``schema`` shadows a pydantic model method.
Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator

from crab.core.allocation.queue import QUEUE_VERSION


class QueueJob(BaseModel):
    """One running or pending job.

    `state` is "RUNNING" or "PENDING" (the bucket); `slurm_state` is Slurm's own state, such as
    "COMPLETING". `nodes` is empty for a pending job; `expected_nodes` holds the hosts Slurm plans for it, or
    is empty. `start` is ISO 8601 with the cluster's UTC offset, or null. `mine` marks the current
    user's jobs and `crab` the jobs CRAB submitted (name starts with `crab_`).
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


class QueueCounts(BaseModel):
    running: int
    pending: int
    nodes_busy: int


class QueueAnswer(BaseModel):
    """The cluster's queue, or `available: false` with a note.

    `visibility` is "all", "own" (the site hides other users' jobs), "mine" (only the user's
    jobs were asked for) or "unknown".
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
    available: bool | None = None
    note: str | None = None

    @field_validator("queue_version")
    @classmethod
    def _known_version(cls, value: int | None) -> int | None:
        """A queue payload of another version is a contract error, not a guess."""
        if value is not None and value != QUEUE_VERSION:
            raise ValueError(f"queue_version {value} is not {QUEUE_VERSION}")
        return value
