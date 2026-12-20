"""A preset's `fabric_physical`: the real network behind Slurm's switch tree, per kind of group.

Slurm's `topology/tree` folds a whole island of spine switches into one switch and says nothing
about link counts, rates or contention. A preset can describe those facts for each kind of Slurm
group (a level plus optional switch-name and host selectors). The tree stays the skeleton; these
facts are labels on it, and the answer always says they are documented, not measured.

Pure: no IO. Every error is a `ValueError` that starts with where the problem is, such as
`preset 'lab': fabric_physical: kind 'GPU leaf': node_links.count`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from crab.core.allocation.hostlist import expand_hostlist
from crab.core.execution.topology import Topology, parse_topology
from crab.core.execution.topology import to_json as topology_to_json

FABRIC_PHYSICAL_KEYS = ("source", "kinds")
KIND_KEYS = (
    "name",
    "level",
    "groups",
    "hosts",
    "switches",
    "switch_groups",
    "model",
    "node_links",
    "up_links",
    "contention",
    "topology",
)
NODE_LINK_KEYS = ("count", "gbps", "shared_by", "note")
UP_LINK_KEYS = ("count", "gbps")


@dataclass(frozen=True)
class NodeLinks:
    """The links from one node to its leaf switch: `count` cables of `gbps` each.

    `shared_by` is how many nodes share one network card (None: the card is not shared).
    """

    count: int
    gbps: float
    shared_by: int | None = None
    note: str | None = None


@dataclass(frozen=True)
class UpLinks:
    """All the links from one group of a kind to its parent group: `count` links of `gbps` each."""

    count: int
    gbps: float


@dataclass(frozen=True)
class PhysicalKind:
    """The documented facts of one kind of Slurm group.

    A group matches when its level is `level`, its switch name is in `groups` (when set) and every
    host under it is in `hosts` (when set). `groups_text` and `hosts_text` are the selectors as
    written; `groups` and `hosts` are their expansions.
    """

    name: str
    level: int
    groups_text: str | None = None
    groups: frozenset[str] | None = None
    hosts_text: str | None = None
    hosts: frozenset[str] | None = None
    switches: int | None = None
    switch_groups: int | None = None
    model: str | None = None
    node_links: NodeLinks | None = None
    up_links: UpLinks | None = None
    contention: str | None = None
    topology: Topology | None = None

    def matches(self, level: int, group_id: str, hosts_text: str) -> bool:
        """Whether a Slurm group (its level, switch name and hostlist) is of this kind.

        `hosts_text` is the group's hosts as a hostlist; it is expanded only when the kind has a
        `hosts` selector and the level and switch name already match.
        """
        if level != self.level:
            return False
        if self.groups is not None and group_id not in self.groups:
            return False
        if self.hosts is None:
            return True
        return all(host in self.hosts for host in expand_hostlist(hosts_text))


@dataclass(frozen=True)
class FabricPhysical:
    """The documented physical network: where it is described (`source`) and its kinds, in order."""

    source: str
    kinds: tuple[PhysicalKind, ...]

    def kind_index(self, level: int, group_id: str, hosts_text: str) -> int | None:
        """The index of the first kind a group matches, or None when no kind describes it."""
        for index, kind in enumerate(self.kinds):
            if kind.matches(level, group_id, hosts_text):
                return index
        return None


def _count(value: object, where: str, minimum: int = 1) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f"{where}: must be a whole number of at least {minimum}, got {value!r}.")
    return value


def _rate(value: object, where: str) -> float:
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
        or value <= 0
    ):
        raise ValueError(f"{where}: must be a number above 0, got {value!r}.")
    return value


def _text(value: object, where: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{where}: must be a non-empty string, got {value!r}.")
    return value


def _object(value: object, where: str, allowed: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{where}: must be an object.")
    for key in value:
        if key not in allowed:
            raise ValueError(f"{where}: unknown key {key!r}; allowed: {', '.join(allowed)}.")
    return value


def _hostlist(value: object, where: str) -> frozenset[str]:
    text = _text(value, where)
    try:
        names = expand_hostlist(text)
    except ValueError as error:
        raise ValueError(f"{where}: {error}") from error
    return frozenset(names)


def _parse_node_links(value: object, where: str) -> NodeLinks:
    body = _object(value, where, NODE_LINK_KEYS)
    for key in ("count", "gbps"):
        if key not in body:
            raise ValueError(f"{where}.{key}: required.")
    shared_by = _count(body["shared_by"], f"{where}.shared_by", 2) if "shared_by" in body else None
    note = _text(body["note"], f"{where}.note") if "note" in body else None
    return NodeLinks(
        _count(body["count"], f"{where}.count"),
        _rate(body["gbps"], f"{where}.gbps"),
        shared_by,
        note,
    )


def _parse_up_links(value: object, where: str) -> UpLinks:
    body = _object(value, where, UP_LINK_KEYS)
    for key in UP_LINK_KEYS:
        if key not in body:
            raise ValueError(f"{where}.{key}: required.")
    return UpLinks(_count(body["count"], f"{where}.count"), _rate(body["gbps"], f"{where}.gbps"))


def _parse_kind(value: object, index: int, where: str, seen: set[str]) -> PhysicalKind:
    label = f"kinds[{index}]"
    if isinstance(value, dict) and isinstance(value.get("name"), str) and value["name"].strip():
        label = f"kind {value['name']!r}"
    here = f"{where}: {label}"
    body = _object(value, here, KIND_KEYS)
    if "name" not in body:
        raise ValueError(f"{here}: name: required.")
    name = _text(body["name"], f"{here}: name")
    if name in seen:
        raise ValueError(f"{where}: duplicate kind name {name!r}.")
    seen.add(name)
    if "level" not in body:
        raise ValueError(f"{here}: level: required.")
    level = _count(body["level"], f"{here}: level", 0)
    for key in ("node_links", "topology"):
        if key in body and level != 0:
            raise ValueError(f"{here}: {key}: only valid at level 0 (the leaf switches).")
    groups_text = _text(body["groups"], f"{here}: groups") if "groups" in body else None
    hosts_text = _text(body["hosts"], f"{here}: hosts") if "hosts" in body else None
    return PhysicalKind(
        name=name,
        level=level,
        groups_text=groups_text,
        groups=_hostlist(groups_text, f"{here}: groups") if groups_text is not None else None,
        hosts_text=hosts_text,
        hosts=_hostlist(hosts_text, f"{here}: hosts") if hosts_text is not None else None,
        switches=_count(body["switches"], f"{here}: switches") if "switches" in body else None,
        switch_groups=(
            _count(body["switch_groups"], f"{here}: switch_groups")
            if "switch_groups" in body
            else None
        ),
        model=_text(body["model"], f"{here}: model") if "model" in body else None,
        node_links=(
            _parse_node_links(body["node_links"], f"{here}: node_links")
            if "node_links" in body
            else None
        ),
        up_links=(
            _parse_up_links(body["up_links"], f"{here}: up_links") if "up_links" in body else None
        ),
        contention=(
            _text(body["contention"], f"{here}: contention") if "contention" in body else None
        ),
        topology=(parse_topology(body["topology"], here) if "topology" in body else None),
    )


def parse_fabric_physical(value: object, where: str) -> FabricPhysical:
    """Validate a preset's `fabric_physical`. `where` names the preset, e.g. `preset 'lab'`.

    Raises:
        ValueError: a key is unknown or missing, a value has the wrong type or range, a kind name
            repeats, a selector is not a hostlist, or `node_links` or `topology` is above level 0.
    """
    here = f"{where}: fabric_physical"
    body = _object(value, here, FABRIC_PHYSICAL_KEYS)
    if "source" not in body:
        raise ValueError(f"{here}.source: required, say where these facts come from.")
    source = _text(body["source"], f"{here}.source")
    kinds = body.get("kinds")
    if not isinstance(kinds, list) or not kinds:
        raise ValueError(f"{here}.kinds: must be a non-empty list of kinds.")
    seen: set[str] = set()
    return FabricPhysical(
        source, tuple(_parse_kind(kind, index, here, seen) for index, kind in enumerate(kinds))
    )


def kind_to_json(kind: PhysicalKind) -> dict[str, Any]:
    """One kind in the preset shape (selectors as written, `topology` in its normal form)."""
    data: dict[str, Any] = {"name": kind.name, "level": kind.level}
    if kind.groups_text is not None:
        data["groups"] = kind.groups_text
    if kind.hosts_text is not None:
        data["hosts"] = kind.hosts_text
    if kind.switches is not None:
        data["switches"] = kind.switches
    if kind.switch_groups is not None:
        data["switch_groups"] = kind.switch_groups
    if kind.model is not None:
        data["model"] = kind.model
    if kind.node_links is not None:
        links: dict[str, Any] = {"count": kind.node_links.count, "gbps": kind.node_links.gbps}
        if kind.node_links.shared_by is not None:
            links["shared_by"] = kind.node_links.shared_by
        if kind.node_links.note is not None:
            links["note"] = kind.node_links.note
        data["node_links"] = links
    if kind.up_links is not None:
        data["up_links"] = {"count": kind.up_links.count, "gbps": kind.up_links.gbps}
    if kind.contention is not None:
        data["contention"] = kind.contention
    if kind.topology is not None:
        data["topology"] = topology_to_json(kind.topology)
    return data


def to_json(physical: FabricPhysical) -> dict[str, Any]:
    """The block in the preset shape; `parse_fabric_physical` reads it back to an equal block."""
    return {"source": physical.source, "kinds": [kind_to_json(kind) for kind in physical.kinds]}
