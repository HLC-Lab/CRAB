"""Typed answers of ``/api/remotes/{name}/fabric``, ``/fabric/state`` and ``/fabric/node/{host}``.

The fabric models mirror ``crab.core.allocation.fabric.fabric_to_json`` (what ``crab fabric
--json`` prints); the answers mirror ``contract.gather_fabric``. The JSON key ``schema`` is the
contract schema number: the Python field is ``contract_schema`` because ``schema`` shadows a
pydantic model method. Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class FabricLevel(BaseModel):
    index: int
    name: str


class FabricGroup(BaseModel):
    id: str
    level: int
    parent: str | None = None
    hosts: str
    count: int


class FabricProfile(BaseModel):
    id: str
    hosts: str
    cpus: int | None = None
    memory_mb: int | None = None
    gpus: int = 0
    gpu_type: str | None = None
    features: list[str] = Field(default_factory=list)
    partitions: list[str] = Field(default_factory=list)
    source: str


class FabricLink(BaseModel):
    """A cable between two groups that are not parent and child, declared by the preset."""

    a: str
    b: str
    kind: str
    mult: int = 1
    source: str


class FabricCoords(BaseModel):
    """Torus positions: the grid `dims`, `wrap` per axis and one position per host."""

    dims: list[int]
    wrap: bool
    at: dict[str, list[int]]


class Fabric(BaseModel):
    """`layout_hint` is "tree", "dragonfly", "torus" or "flat"; `links` and `coords` may be empty."""

    fabric_version: int
    source: str
    layout_hint: str = "tree"
    levels: list[FabricLevel]
    groups: list[FabricGroup]
    profiles: list[FabricProfile]
    hosts: str
    unplaced: str = ""
    notes: list[str] = Field(default_factory=list)
    links: list[FabricLink] = Field(default_factory=list)
    coords: FabricCoords | None = None
    hash: str


class FabricAnswer(BaseModel):
    """The static fabric, or `available: false` with a note; plus where the copy came from.

    `node_facts` is "hidden" when the site hides node details from users (Slurm
    `PrivateData=nodes`): the fabric is the switch tree alone, with one unknown profile.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    scheduler: str | None = None
    fabric: Fabric | None = None
    available: bool | None = None
    note: str | None = None
    node_facts: str | None = None
    cached_at: str
    from_cache: bool


class FabricStateAnswer(BaseModel):
    """Node states as a compressed hostlist per state, or `available: false` with a note.

    `partial` is true when only some hosts have a state (the others are unknown): on a cluster
    that hides node details (`node_facts` "hidden") only the nodes of the user's own jobs do.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    fabric_version: int | None = None
    states: dict[str, str] = Field(default_factory=dict)
    taken_at: str | None = None
    available: bool | None = None
    note: str | None = None
    partial: bool = False
    node_facts: str | None = None


class NodeDetailProfile(BaseModel):
    """What the scheduler (or a local preset) says about one node's hardware."""

    cpus: int | None = None
    memory_mb: int | None = None
    gres: str | None = None
    gpus: int = 0
    gpu_type: str | None = None
    features: list[str] = Field(default_factory=list)
    partitions: list[str] = Field(default_factory=list)


class NodeDetailJob(BaseModel):
    """The user's own running job on the node (the one a live probe ran through)."""

    id: str
    name: str
    user: str


class NodeDetailSources(BaseModel):
    """Where each part came from: `profile` is "slurm", "preset" or (node details hidden) a probe
    source; `probe` is "probe-live", "probe-cache-host", "probe-cache-profile" or null (no probe)."""

    profile: str | None = None
    probe: str | None = None


class NodeDetailAnswer(BaseModel):
    """One node in detail, mirroring ``contract.gather_node_detail``.

    `state` is a state bucket ("idle", "mixed", ...). `topology` is the preset's declared
    `topology` block and `probe` the node dict of ``crab probe --json`` (GPUs, NIC ports, CPU,
    memory, `gpu_info`, `gpu_links`); both are free-form objects and null when absent.
    `probed_at` is when the probe was taken (a cached probe keeps its own time). An
    `available: false` answer has only `host` and `notes`. `node_facts` is "hidden" when the site
    hides node details from users: the profile then comes from the probe (`sources.profile` is a
    probe source) and `state` is "allocated" only with the user's own job on the node.
    """

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    node_detail_version: int
    host: str
    available: bool
    state: str | None = None
    profile: NodeDetailProfile | None = None
    job: NodeDetailJob | None = None
    topology: dict[str, Any] | None = None
    probe: dict[str, Any] | None = None
    sources: NodeDetailSources = Field(default_factory=NodeDetailSources)
    probed_at: str | None = None
    notes: list[str] = Field(default_factory=list)
    node_facts: str | None = None
