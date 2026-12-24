"""Response shapes of ``crab probe --missing`` and ``--submit``, passed through by the backend."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ProbeMeasured(BaseModel):
    """The saved probe that describes a kind: the node it was taken on and when.

    `other_features` is true when that node has the same CPUs, memory and GRES but other features.
    """

    host: str
    probed_at: str
    other_features: bool = False


class ProbeKind(BaseModel):
    """One hardware kind of the cluster: every node with the same CPUs, memory, GRES and features.

    `state` is "measured", "queued" (`job` is its probe job in the queue) or "missing". `example`
    is a node to measure it on, idle when `example_idle`; null when every node of the kind is
    closed to the user or down, so no job can measure it now.
    """

    id: str
    key: str
    cpus: int | None = None
    memory_mb: int | None = None
    gres: str = ""
    gpus: int = 0
    gpu_type: str | None = None
    features: list[str] = Field(default_factory=list)
    partitions: list[str] = Field(default_factory=list)
    nodes: int
    state: Literal["measured", "queued", "missing"]
    measured: ProbeMeasured | None = None
    job: str | None = None
    example: str | None = None
    example_idle: bool = False


class ProbeKindsAnswer(BaseModel):
    """The kinds of a cluster, or `available: false` with a note (no Slurm, or it hides nodes)."""

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    available: bool = True
    note: str | None = None
    kinds: list[ProbeKind] = Field(default_factory=list)
    missing: int = 0


class ProbeSubmitRequest(BaseModel):
    """`kinds` null means every missing kind. Jobs are submitted only with `confirm`; `dry_run`
    returns the scripts and submits nothing."""

    kinds: list[str] | None = None
    dry_run: bool = False
    confirm: bool = False


class ProbeJob(BaseModel):
    """One probe job: 1 node for 2 minutes. `script` is on a dry run only."""

    kind: str
    node: str
    partition: str | None = None
    job_id: str | None = None
    script: str | None = None


class ProbeSkipped(BaseModel):
    kind: str
    reason: str


class ProbeSubmitAnswer(BaseModel):
    """What was submitted (or would be), what was skipped, and the node minutes it costs."""

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    dry_run: bool
    jobs: list[ProbeJob] = Field(default_factory=list)
    skipped: list[ProbeSkipped] = Field(default_factory=list)
    node_minutes: int = 0
