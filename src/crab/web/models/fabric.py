"""Typed answers of ``/api/remotes/{name}/fabric`` and ``/fabric/state``.

The fabric models mirror ``crab.core.allocation.fabric.fabric_to_json`` (what ``crab fabric
--json`` prints); the answers mirror ``contract.gather_fabric``. The JSON key ``schema`` is the
contract schema number: the Python field is ``contract_schema`` because ``schema`` shadows a
pydantic model method. Responses are serialized by alias, so the key on the wire stays ``schema``.
"""

from __future__ import annotations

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
    """The static fabric, or `available: false` with a note; plus where the copy came from."""

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    scheduler: str | None = None
    fabric: Fabric | None = None
    available: bool | None = None
    note: str | None = None
    cached_at: str
    from_cache: bool


class FabricStateAnswer(BaseModel):
    """Node states as a compressed hostlist per state, or `available: false` with a note."""

    model_config = ConfigDict(populate_by_name=True)

    contract_schema: int = Field(alias="schema")
    fabric_version: int | None = None
    states: dict[str, str] = Field(default_factory=dict)
    taken_at: str | None = None
    available: bool | None = None
    note: str | None = None
