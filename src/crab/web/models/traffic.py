"""Typed answer of ``/api/remotes/{name}/traffic``.

The models mirror ``crab.core.allocation.traffic.traffic_payload`` (what ``crab traffic --json``
prints); the answer mirrors ``contract.gather_traffic``. The JSON key ``schema`` is the contract
schema number: the Python field is ``contract_schema`` because ``schema`` shadows a pydantic model
method. Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator

from crab.core.allocation.traffic import TRAFFIC_VERSION


class TrafficNic(BaseModel):
    """One NIC's rates over the sampled interval; a rate is null when it could not be worked out.

    `gbps_out` and `gbps_in` are gigabits per second; `xmit_wait_per_s` is the rate of the port's
    `port_xmit_wait` counter (clock ticks per second spent unable to send: congestion
    back-pressure), null for a NIC that has no such counter. `kind` is "infiniband" (also RoCE:
    see `link_layer`), "ethernet" or "cxi" (listed, no counters read).
    """

    name: str
    kind: str
    gbps_out: float | None = None
    gbps_in: float | None = None
    xmit_wait_per_s: float | None = None
    link_layer: str | None = None


class TrafficHost(BaseModel):
    """The NICs of one node that was sampled, and the id of the user's job it was sampled through."""

    nics: list[TrafficNic] = Field(default_factory=list)
    job: str


class TrafficLink(BaseModel):
    """One link load from the admin file: `a` and `b` are group ids or switch names, `load` 0 to 1."""

    a: str
    b: str
    load: float
    xmit_wait: float | None = None


class TrafficFailure(BaseModel):
    """A node (null when the job's hostlist was unreadable) that gave no counters, and why."""

    host: str | None = None
    job: str
    reason: str


class TrafficAnswer(BaseModel):
    """Measured traffic, or `available: false` with a note.

    `measured` is true when at least one node answered. `links` come from the admin file the preset
    names (`links_source` "admin-file", else null); `links_stale` says it is older than ten minutes
    or of unknown age. `failed` lists nodes that gave no counters, `skipped_jobs` counts running
    jobs that were not sampled, and `notes` explains what is missing.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    traffic_version: int | None = None
    generated_at: str | None = None
    interval_s: float | None = None
    measured: bool = False
    hosts: dict[str, TrafficHost] = Field(default_factory=dict)
    links: list[TrafficLink] = Field(default_factory=list)
    links_source: str | None = None
    links_generated_at: str | None = None
    links_stale: bool = False
    failed: list[TrafficFailure] = Field(default_factory=list)
    skipped_jobs: int = 0
    notes: list[str] = Field(default_factory=list)
    available: bool | None = None
    note: str | None = None

    @field_validator("traffic_version")
    @classmethod
    def _known_version(cls, value: int | None) -> int | None:
        """A traffic payload of another version is a contract error, not a guess."""
        if value is not None and value != TRAFFIC_VERSION:
            raise ValueError(f"traffic_version {value} is not {TRAFFIC_VERSION}")
        return value
