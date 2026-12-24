"""Typed answers of ``/api/remotes/{name}/fabric``, ``/fabric/state`` and ``/fabric/node/{host}``.

The fabric models mirror ``crab.core.allocation.fabric.fabric_to_json`` (what ``crab fabric
--json`` prints); the answers mirror ``contract.gather_fabric``. The JSON key ``schema`` is the
contract schema number: the Python field is ``contract_schema`` because ``schema`` shadows a
pydantic model method. Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, SerializerFunctionWrapHandler, model_serializer


def _without_absent_joins(data: dict[str, Any]) -> dict[str, Any]:
    """Leave out `joins` when the preset writes none, as the CLI does."""
    if data.get("joins") is None:
        data.pop("joins", None)
    return data


def _drop_absent_physical(data: dict[str, Any]) -> dict[str, Any]:
    """Leave out `physical` when it is null, so an undocumented fabric serializes as it always did,
    and `facts` when the cluster's CRAB sends none."""
    for key in ("physical", "facts"):
        if data.get(key) is None:
            data.pop(key, None)
    return data


class FabricLevel(BaseModel):
    index: int
    name: str


class FabricGroup(BaseModel):
    """One switch of the tree.

    `physical` indexes `Fabric.physical.kinds`; the key is left out when no documented kind
    describes the switch (a preset without `fabric_physical` answers exactly as before).
    `switch` is true for a leaf or a documented switch, false for a group that only holds others
    (draw a frame, no box), null when only the scheduler's tree names it (or an older CRAB).
    """

    id: str
    level: int
    parent: str | None = None
    hosts: str
    count: int
    physical: int | None = None
    switch: bool | None = None

    @model_serializer(mode="wrap")
    def _without_absent_physical(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        return _drop_absent_physical(handler(self))


class FabricNetworkPorts(BaseModel):
    """The active ports of the high speed network `crab probe` found on a node of this profile:
    `count` ports of `gbps` each (one entry a port, null when a port gives no rate), on which node
    and when. `note` says what the preset writes when it differs."""

    count: int
    gbps: list[float | None]
    host: str
    probed_at: str
    note: str | None = None

    @model_serializer(mode="wrap")
    def _without_absent_note(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        data = handler(self)
        if data.get("note") is None:
            data.pop("note", None)
        return data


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
    network_ports: FabricNetworkPorts | None = None

    @model_serializer(mode="wrap")
    def _without_unmeasured_ports(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        data = handler(self)
        if data.get("network_ports") is None:
            data.pop("network_ports", None)
        return data


class FabricLink(BaseModel):
    """A cable between two groups that are not parent and child, declared by the preset."""

    a: str
    b: str
    kind: str
    mult: int = 1
    source: str


class FabricJoinEnd(BaseModel):
    """One side of a join: "nodes" (no level), the "switches" of the level `level` groups, or
    those "groups" (somewhere inside each, which box is not known)."""

    set: str
    level: int | None = None


class FabricJoin(BaseModel):
    """Links between two sets, within one group of level `level` ("in") or across several.

    `pattern` is "every", "matched", "grid", "list" or "unknown". `links` is per joined pair,
    `total` all the links of one node or of one `from` group; null means nobody gave the number.
    `source` is "scheduler", "preset", "derived" or "probe". `kind` indexes
    `Fabric.physical.kinds` when the join is for the `from` side of that kind only; a join of
    kind null holds for the groups no join of the same ends names.
    """

    model_config = ConfigDict(populate_by_name=True)

    start: FabricJoinEnd = Field(alias="from")
    end: FabricJoinEnd = Field(alias="to")
    scope: str
    level: int
    pattern: str
    links: int | None = None
    total: int | None = None
    gbps: float | None = None
    net: str = "fabric"
    source: str
    kind: int | None = None


class FabricCoords(BaseModel):
    """Torus positions: the grid `dims`, `wrap` per axis and one position per host."""

    dims: list[int]
    wrap: bool | list[bool]
    at: dict[str, list[int]]


class FabricNodeLinks(BaseModel):
    """The links from one node to its leaf switch: `count` cables of `gbps` each."""

    count: int
    gbps: float
    shared_by: int | None = None
    note: str | None = None


class FabricUpLinks(BaseModel):
    """All the links from one group of a kind to its parent group."""

    count: int
    gbps: float


class FabricPhysicalKind(BaseModel):
    """The documented facts of one kind of group, as the preset wrote them.

    `groups` and `hosts` are the selectors (hostlists); `topology` is the preset `topology`
    block for the nodes under these leaves (level 0 only), a free-form object.
    """

    name: str
    level: int
    groups: str | None = None
    hosts: str | None = None
    switches: int | None = None
    switch_groups: int | None = None
    model: str | None = None
    node_links: FabricNodeLinks | None = None
    up_links: FabricUpLinks | None = None
    contention: str | None = None
    topology: dict[str, Any] | None = None


class FabricPhysical(BaseModel):
    """The preset's documented description of the real network: where it comes from and its kinds."""

    source: str
    kinds: list[FabricPhysicalKind]
    joins: list[dict[str, Any]] | None = None

    @model_serializer(mode="wrap")
    def _as_written(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        return _without_absent_joins(handler(self))


class FabricFact(BaseModel):
    """Where one thing the fabric shows comes from, and in plain words what said so."""

    source: Literal["scheduler", "measured", "preset", "none"]
    detail: str


class FabricInternalsFact(FabricFact):
    """The inside of the nodes: `measured` of `total` node kinds (`total` null when unknown)."""

    measured: int = 0
    total: int | None = None


class FabricFacts(BaseModel):
    """The source of the switch tree, the layout's shape, the node kinds, the inside of the nodes
    and the switch and cable numbers."""

    tree: FabricFact
    shape: FabricFact
    node_kinds: FabricFact
    node_internals: FabricInternalsFact
    switch_counts: FabricFact
    link_counts: FabricFact
    link_speeds: FabricFact


class Fabric(BaseModel):
    """`layout_hint` is "tree", "dragonfly", "torus" or "flat"; `links` and `coords` may be empty.

    `physical` is present when the preset documents the real network (`fabric_physical`).
    `no_access` is a hostlist of the nodes no partition open to the user holds: "" when every node
    is reachable, null when the cluster's CRAB could not tell. Such a node has facts and a state,
    but a layout must not choose it.
    """

    fabric_version: int
    source: str
    layout_hint: str = "tree"
    levels: list[FabricLevel]
    groups: list[FabricGroup]
    profiles: list[FabricProfile]
    hosts: str
    unplaced: str = ""
    no_access: str | None = None
    notes: list[str] = Field(default_factory=list)
    links: list[FabricLink] = Field(default_factory=list)
    joins: list[FabricJoin] = Field(default_factory=list)
    coords: FabricCoords | None = None
    physical: FabricPhysical | None = None
    facts: FabricFacts | None = None
    hash: str

    @model_serializer(mode="wrap")
    def _without_absent_physical(self, handler: SerializerFunctionWrapHandler):  # type: ignore[no-untyped-def]
        return _drop_absent_physical(handler(self))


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
    """Where each part came from: `profile` is "slurm", "preset", "documented" (node details hidden
    and no probe) or (node details hidden) a probe source; `probe` is "probe-live",
    "probe-cache-host", "probe-cache-profile", "probe-cache-hardware" (another node with the same
    CPUs, memory and GRES, other features), "documented" (no probe: `topology` is the preset's
    documented description, not measured) or null (no probe)."""

    profile: str | None = None
    probe: str | None = None


class NodeDetailAnswer(BaseModel):
    """One node in detail, mirroring ``contract.gather_node_detail``.

    `state` is a state bucket ("idle", "mixed", ...). `topology` is the preset's declared
    `topology` block and `probe` the node dict of ``crab probe --json`` (GPUs, NIC ports, CPU,
    memory, `gpu_info`, `gpu_links`); both are free-form objects and null when absent. A declared
    block that the node's GPU or CPU numbers contradict is null too, and a note says so.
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
