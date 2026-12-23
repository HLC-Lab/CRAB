"""Pure switch-tree model ("fabric") above a cluster's nodes.

The fabric is built from parsed topology facts and node profiles, with no IO and no
Slurm calls. It is printed as canonical JSON for the web dashboard.

Beyond the containment tree, a fabric can carry a `layout_hint` (how to draw it), `joins`
(what is linked to what, see `crab.core.allocation.wiring`) and optional `coords` (torus
positions). Slurm prints only the tree, so anything it does not say comes from a preset or the
scheduler's configuration, never from a measurement.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any

from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist, natural_key
from crab.core.allocation.topology import TopologyFacts
from crab.core.execution import fabric_physical as physical_json
from crab.core.execution.fabric_physical import (
    DEFAULT_NET,
    FabricPhysical,
    JoinEnd,
    parse_fabric_physical,
)

FABRIC_VERSION = 1
LAYOUT_HINTS = ("tree", "dragonfly", "torus")
#: The most axes a grid may have (Tofu has six).
MAX_DIMS = 6
"""The layouts a preset can declare; a fabric with no switch tree says "flat" instead."""


@dataclass(frozen=True)
class Level:
    """One depth of the switch tree; index 0 is the leaf switches."""

    index: int
    name: str


@dataclass(frozen=True)
class Group:
    """One switch: its level, its parent switch (if any) and every host below it.

    `physical` is the index of the preset's documented kind that describes this switch (into
    `Fabric.physical.kinds`), or None when no kind does.

    `switch` says whether there is a switch here: True for a leaf or a documented group, False
    for a group that only holds others (its members are linked to each other directly), None
    when only the scheduler's tree names it above the leaves.
    """

    id: str
    level: int
    parent: str | None
    hosts: str
    count: int
    physical: int | None = None
    switch: bool | None = None


@dataclass(frozen=True)
class NodeProfile:
    """Per-node facts known from Slurm or a preset."""

    id: str
    hosts: str
    cpus: int | None
    memory_mb: int | None
    gpus: int
    gpu_type: str | None
    features: tuple[str, ...]
    partitions: tuple[str, ...]
    source: str


@dataclass(frozen=True)
class Link:
    """A cable between two groups that are not parent and child, such as a dragonfly global link."""

    a: str
    b: str
    kind: str
    mult: int
    source: str


@dataclass(frozen=True)
class Join:
    """Links between two sets, within one group of level `level` or across several.

    As `PresetJoin`, plus where the statement comes from (`source`: "scheduler", "preset",
    "derived" from a preset's counts, or "probe") and `kind` as an index into the documented
    kinds. Every count is None when nobody gave it.
    """

    start: JoinEnd
    end: JoinEnd
    scope: str
    level: int
    pattern: str
    source: str
    links: int | None = None
    total: int | None = None
    gbps: float | None = None
    net: str = DEFAULT_NET
    kind: int | None = None


@dataclass(frozen=True)
class Coords:
    """Grid positions (torus or mesh): the `dims`, whether each axis `wrap`s and one position
    per host."""

    dims: tuple[int, ...]
    wrap: tuple[bool, ...]
    at: tuple[tuple[str, tuple[int, ...]], ...]


@dataclass(frozen=True)
class Fabric:
    """The cluster's switch tree, its node profiles and any nodes left unplaced.

    `layout_hint` is "tree" (the default), "dragonfly", "torus", or "flat" for a fabric that is
    one group. `coords` stays empty unless a preset declared a torus, and `links` is always
    empty: `joins` says what is linked (see `wiring.with_joins`). `physical` is the
    preset's documented description of the real network (see `with_physical`), else None.
    `no_access` lists the hosts no partition open to this user holds (see `with_access`): "" when
    every host is reachable, None when it is not known.
    """

    levels: tuple[Level, ...]
    groups: tuple[Group, ...]
    profiles: tuple[NodeProfile, ...]
    hosts: str
    unplaced: str
    source: str
    notes: tuple[str, ...]
    layout_hint: str = "tree"
    links: tuple[Link, ...] = ()
    coords: Coords | None = None
    physical: FabricPhysical | None = None
    no_access: str | None = None
    joins: tuple[Join, ...] = ()


def flat_fabric(
    hosts: Sequence[str],
    profiles: Sequence[NodeProfile] = (),
    notes: Sequence[str] = (),
) -> Fabric:
    """Build a flat fabric for a plain host list, with one ``all`` group."""
    known = _unique(list(hosts) + _profile_hosts(profiles))
    group = Group(
        id="all",
        level=0,
        parent=None,
        hosts=compress_hostlist(known),
        count=len(known),
    )
    return Fabric(
        levels=(Level(index=0, name="all"),),
        groups=(group,),
        profiles=tuple(profiles),
        hosts=group.hosts,
        unplaced="",
        source="flat",
        notes=tuple(notes),
        layout_hint="flat",
    )


def fabric_from_facts(
    facts: TopologyFacts | None,
    profiles: Sequence[NodeProfile] = (),
    level_names: Sequence[str] | None = None,
    source: str = "slurm-topology",
    notes: Sequence[str] = (),
) -> Fabric:
    """Build the fabric from switch chains and node profiles.

    Args:
        facts: parsed switch chains, or None for a flat fabric.
        profiles: node profiles to attach.
        level_names: optional names, leaf first; missing names use the defaults.
        source: provenance label for the fabric.
        notes: free-form notes to keep on the fabric.
    """
    chain_map = facts.chains if facts is not None else {}
    if not any(chain_map.values()):
        return flat_fabric([], profiles, notes)

    out_notes = list(notes)
    depth = max(len(chain) for chain in chain_map.values())
    levels = tuple(
        Level(
            index=index,
            name=(
                level_names[index]
                if level_names is not None and index < len(level_names)
                else _default_level_name(index)
            ),
        )
        for index in range(depth)
    )

    switch_level: dict[str, int] = {}
    switch_places: dict[str, set[int]] = {}
    switch_parent: dict[str, str | None] = {}
    switch_hosts: dict[str, list[str]] = {}
    ordered_hosts = sorted(chain_map, key=natural_key)
    for host in ordered_hosts:
        chain = chain_map[host]
        for position, switch in enumerate(chain):
            switch_places.setdefault(switch, set()).add(position)
            switch_hosts.setdefault(switch, []).append(host)
    for switch, places in switch_places.items():
        # A switch that owns hosts is a leaf. Any other switch sits at its height above the
        # deepest leaf below it (Slurm's Level), so an uneven tree, where a leaf hangs straight
        # off a top switch, still puts that top switch above its level-1 switches.
        level = 0 if 0 in places else max(places)
        switch_level[switch] = level
        # An uneven tree is normal (the note is only for a switch that is a leaf and an uplink at once).
        if len(places) > 1 and 0 in places:
            listed = ", ".join(str(item) for item in sorted(places))
            out_notes.append(f"switch {switch!r} appears at levels {listed}; kept at level {level}")
    # A switch's parent comes from the first chain that holds it at its kept level.
    for host in ordered_hosts:
        chain = chain_map[host]
        for position, switch in enumerate(chain):
            if switch_level[switch] != position or switch in switch_parent:
                continue
            switch_parent[switch] = chain[position + 1] if position + 1 < len(chain) else None

    raw_groups: list[Group] = []
    for switch, level in switch_level.items():
        hosts_here = _unique(switch_hosts[switch])
        raw_groups.append(
            Group(
                id=switch,
                level=level,
                parent=switch_parent.get(switch),
                hosts=compress_hostlist(hosts_here),
                count=len(hosts_here),
            )
        )
    # switch_hosts lists are in natural host order, so [0] is each switch's first host.
    raw_groups.sort(key=lambda group: (group.level, natural_key(switch_hosts[group.id][0])))

    placed = set(chain_map)
    profile_hosts = _profile_hosts(profiles)
    unplaced = [host for host in profile_hosts if host not in placed]
    known = _unique(list(ordered_hosts) + profile_hosts)
    return Fabric(
        levels=levels,
        groups=tuple(raw_groups),
        profiles=tuple(profiles),
        hosts=compress_hostlist(known),
        unplaced=compress_hostlist(unplaced),
        source=source,
        notes=tuple(out_notes),
    )


def with_layout_hint(
    f: Fabric,
    hint: str | None,
    torus_dims: Sequence[int] | None = None,
    source: str = "preset",
    torus_wrap: bool | Sequence[bool] = True,
) -> Fabric:
    """Apply the layout a preset (or the scheduler's configuration) declares to a fabric.

    Args:
        f: the fabric built from the scheduler's tree or the preset's map.
        hint: "tree", "dragonfly" or "torus"; None leaves the fabric as it is.
        torus_dims: the torus grid (1 to 6 positive ints), required for "torus".
        torus_wrap: whether the axes close into a loop: one flag for all, or one per axis
            (False on every axis is a mesh).
        source: who declared it, for the join it adds.

    A flat fabric (one group) stays "flat" under "tree" and "dragonfly", the latter with a note;
    a torus needs no switch tree, so "torus" applies to a flat fabric too. "dragonfly" adds one
    join across the groups below the root: every two are linked, by how many links is not said.
    "torus" adds the join of the nodes to their neighbours on the grid.

    Raises:
        ValueError: the hint is unknown, the torus has no valid dims, or its dims hold fewer
            slots than the fabric has hosts.
    """
    if hint is None:
        return f
    if hint not in LAYOUT_HINTS:
        raise ValueError(f"unknown layout hint {hint!r}; allowed: {', '.join(LAYOUT_HINTS)}")
    if hint == "torus":
        if torus_dims is None:
            raise ValueError("the torus layout needs its dims")
        nodes = JoinEnd("nodes")
        grid = Join(nodes, nodes, "in", len(f.levels) - 1, "grid", source)
        coords = _torus_coords(f, tuple(torus_dims), torus_wrap)
        return replace(f, layout_hint="torus", coords=coords, joins=(grid,))
    if f.source == "flat":
        if hint == "tree":
            return f
        note = f"The {hint} layout hint is ignored: the fabric has no switch tree."
        return replace(f, notes=f.notes + (note,))
    if hint == "tree":
        return replace(f, layout_hint="tree")
    level = _level_below_root(f)
    groups = JoinEnd("groups", level)
    direct = Join(groups, groups, "across", level, "every", source)
    return replace(f, layout_hint="dragonfly", joins=(direct,))


def with_access(f: Fabric, open_hosts: Sequence[str] | None) -> Fabric:
    """Mark the hosts the user cannot reach: every host of the fabric outside `open_hosts`.

    None means the scheduler did not say which hosts are open to the user; nothing is marked then.
    """
    if open_hosts is None:
        return f
    reachable = set(open_hosts)
    closed = [host for host in expand_hostlist(f.hosts) if host not in reachable]
    return replace(f, no_access=compress_hostlist(closed))


def with_physical(f: Fabric, physical: FabricPhysical | None) -> Fabric:
    """Attach a preset's documented network to a fabric: each group gets its first matching kind.

    A group no kind matches keeps `physical` None (no documented facts for it). None leaves the
    fabric as it is.
    """
    if physical is None:
        return f
    groups = tuple(
        replace(group, physical=physical.kind_index(group.level, group.id, group.hosts))
        for group in f.groups
    )
    return replace(f, groups=groups, physical=physical)


def fabric_hash(f: Fabric) -> str:
    """Return the first 16 hex chars of the sha256 over the canonical JSON."""
    body = _fabric_body(f)
    text = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def fabric_to_json(f: Fabric) -> dict[str, Any]:
    """Return the JSON-ready dict for a fabric, including its hash."""
    body = _fabric_body(f)
    body["hash"] = fabric_hash(f)
    return body


def fabric_from_json(d: dict[str, Any]) -> Fabric:
    """Rebuild a fabric from :func:`fabric_to_json` output.

    Raises:
        ValueError: if a required key is missing or the fabric version is not supported.
    """
    if not isinstance(d, dict):
        raise ValueError("fabric JSON must be an object")
    version = _require(d, "fabric_version", "fabric")
    if version != FABRIC_VERSION:
        raise ValueError(f"unsupported fabric_version {version!r}")
    source = _require(d, "source", "fabric")
    hosts = _require(d, "hosts", "fabric")
    unplaced = _require(d, "unplaced", "fabric")
    notes = _require(d, "notes", "fabric")
    raw_levels = _require(d, "levels", "fabric")
    raw_groups = _require(d, "groups", "fabric")
    raw_profiles = _require(d, "profiles", "fabric")

    levels = tuple(
        Level(index=_require_int(item, "index", "level"), name=_require_str(item, "name", "level"))
        for item in _require_list(raw_levels, "levels")
    )
    groups = tuple(
        Group(
            id=_require_str(item, "id", "group"),
            level=_require_int(item, "level", "group"),
            parent=_optional_str(item, "parent", "group"),
            hosts=_require_str(item, "hosts", "group"),
            count=_require_int(item, "count", "group"),
            physical=_group_physical(item),
            switch=_group_switch(item),
        )
        for item in _require_list(raw_groups, "groups")
    )
    profiles = tuple(
        NodeProfile(
            id=_require_str(item, "id", "profile"),
            hosts=_require_str(item, "hosts", "profile"),
            cpus=_optional_int(item, "cpus", "profile"),
            memory_mb=_optional_int(item, "memory_mb", "profile"),
            gpus=_require_int(item, "gpus", "profile"),
            gpu_type=_optional_str(item, "gpu_type", "profile"),
            features=tuple(_require_str_seq(item, "features", "profile")),
            partitions=tuple(_require_str_seq(item, "partitions", "profile")),
            source=_require_str(item, "source", "profile"),
        )
        for item in _require_list(raw_profiles, "profiles")
    )
    return Fabric(
        levels=levels,
        groups=groups,
        profiles=profiles,
        hosts=hosts,
        unplaced=unplaced,
        source=source,
        notes=tuple(_require_str_seq({"notes": notes}, "notes", "fabric")),
        layout_hint=_layout_hint_from_json(d, source),
        links=_links_from_json(d.get("links", [])),
        joins=_joins_from_json(d.get("joins", [])),
        coords=_coords_from_json(d["coords"]) if d.get("coords") is not None else None,
        physical=(
            parse_fabric_physical(d["physical"], "fabric")
            if d.get("physical") is not None
            else None
        ),
        no_access=_optional_str({"no_access": d.get("no_access")}, "no_access", "fabric"),
    )


def group_counts(f: Fabric) -> dict[int, int]:
    """Return how many groups exist at each level."""
    counts: dict[int, int] = {}
    for group in f.groups:
        counts[group.level] = counts.get(group.level, 0) + 1
    return counts


def _fabric_body(f: Fabric) -> dict[str, Any]:
    """Return the JSON dict of a fabric without its derived hash."""
    body: dict[str, Any] = {
        "fabric_version": FABRIC_VERSION,
        "source": f.source,
        "layout_hint": f.layout_hint,
        "levels": [{"index": level.index, "name": level.name} for level in f.levels],
        "groups": [_group_body(group) for group in f.groups],
        "profiles": [
            {
                "id": profile.id,
                "hosts": profile.hosts,
                "cpus": profile.cpus,
                "memory_mb": profile.memory_mb,
                "gpus": profile.gpus,
                "gpu_type": profile.gpu_type,
                "features": list(profile.features),
                "partitions": list(profile.partitions),
                "source": profile.source,
            }
            for profile in f.profiles
        ],
        "hosts": f.hosts,
        "unplaced": f.unplaced,
        "no_access": f.no_access,
        "notes": list(f.notes),
    }
    body["links"] = [
        {"a": link.a, "b": link.b, "kind": link.kind, "mult": link.mult, "source": link.source}
        for link in f.links
    ]
    body["joins"] = [_join_body(join) for join in f.joins]
    body["coords"] = (
        None
        if f.coords is None
        else {
            "dims": list(f.coords.dims),
            # One flag while every axis agrees, as before meshes could mix; else one per axis.
            "wrap": f.coords.wrap[0] if len(set(f.coords.wrap)) == 1 else list(f.coords.wrap),
            "at": {host: list(place) for host, place in f.coords.at},
        }
    )
    if f.physical is not None:
        body["physical"] = physical_json.to_json(f.physical)
    return body


def _join_body(join: Join) -> dict[str, Any]:
    """One join as JSON; every key is always there."""
    return {
        "from": {"set": join.start.set, "level": join.start.level},
        "to": {"set": join.end.set, "level": join.end.level},
        "scope": join.scope,
        "level": join.level,
        "pattern": join.pattern,
        "links": join.links,
        "total": join.total,
        "gbps": join.gbps,
        "net": join.net,
        "source": join.source,
        "kind": join.kind,
    }


def _join_end(item: Any, key: str) -> JoinEnd:
    end = _require_item(_require(_require_item(item, "join"), key, "join"), "join end")
    return JoinEnd(_require_str(end, "set", "join end"), _optional_int(end, "level", "join end"))


def _joins_from_json(raw: Any) -> tuple[Join, ...]:
    return tuple(
        Join(
            start=_join_end(item, "from"),
            end=_join_end(item, "to"),
            scope=_require_str(item, "scope", "join"),
            level=_require_int(item, "level", "join"),
            pattern=_require_str(item, "pattern", "join"),
            source=_require_str(item, "source", "join"),
            links=_optional_int(item, "links", "join"),
            total=_optional_int(item, "total", "join"),
            gbps=_require(item, "gbps", "join"),
            net=_require_str(item, "net", "join"),
            kind=_optional_int(item, "kind", "join"),
        )
        for item in _require_list(raw, "joins")
    )


def _group_body(group: Group) -> dict[str, Any]:
    """One group as JSON; `physical` is there only when a documented kind describes it."""
    body: dict[str, Any] = {
        "id": group.id,
        "level": group.level,
        "parent": group.parent,
        "hosts": group.hosts,
        "count": group.count,
    }
    body["switch"] = group.switch
    if group.physical is not None:
        body["physical"] = group.physical
    return body


def _group_physical(item: Any) -> int | None:
    """The kind index of a group's JSON (absent: no kind describes it)."""
    value = _require_item(item, "group").get("physical")
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("group.physical must be a non-negative integer")
    return value


def _level_below_root(f: Fabric) -> int:
    """The level of the groups under the single top switch; the top level itself when there are
    several top switches (or one level only), which are then the groups."""
    top = max(group.level for group in f.groups)
    roots = sum(1 for group in f.groups if group.level == top)
    return top - 1 if roots == 1 and top >= 1 else top


def _torus_coords(f: Fabric, dims: tuple[int, ...], wrap: bool | Sequence[bool] = True) -> Coords:
    """Place the fabric's hosts on a torus grid, row-major in their canonical order."""
    if not 1 <= len(dims) <= MAX_DIMS or any(
        isinstance(size, bool) or not isinstance(size, int) or size < 1 for size in dims
    ):
        raise ValueError(
            f"torus dims must be 1 to {MAX_DIMS} positive integers, got {list(dims)!r}"
        )
    flags = (wrap,) * len(dims) if isinstance(wrap, bool) else tuple(wrap)
    if len(flags) != len(dims) or not all(isinstance(flag, bool) for flag in flags):
        raise ValueError(f"torus wrap must be one boolean or one per axis, got {wrap!r}")
    hosts = expand_hostlist(f.hosts)
    slots = math.prod(dims)
    if slots < len(hosts):
        raise ValueError(
            f"torus dims {list(dims)} hold {slots} hosts but the fabric lists {len(hosts)}"
        )
    at: list[tuple[str, tuple[int, ...]]] = []
    for number, host in enumerate(hosts):
        place: list[int] = []
        rest = number
        for size in reversed(dims):
            place.append(rest % size)
            rest //= size
        at.append((host, tuple(reversed(place))))
    return Coords(dims=dims, wrap=flags, at=tuple(at))


def _layout_hint_from_json(d: dict[str, Any], source: str) -> str:
    """The payload's hint; an old payload without one is "flat" for a flat fabric, else "tree"."""
    if "layout_hint" not in d:
        return "flat" if source == "flat" else "tree"
    hint = d["layout_hint"]
    if not isinstance(hint, str) or hint not in ("flat", *LAYOUT_HINTS):
        raise ValueError(f"fabric.layout_hint must be one of flat, {', '.join(LAYOUT_HINTS)}")
    return hint


def _links_from_json(raw: Any) -> tuple[Link, ...]:
    return tuple(
        Link(
            a=_require_str(item, "a", "link"),
            b=_require_str(item, "b", "link"),
            kind=_require_str(item, "kind", "link"),
            mult=_require_int(item, "mult", "link"),
            source=_require_str(item, "source", "link"),
        )
        for item in _require_list(raw, "links")
    )


def _coords_from_json(raw: Any) -> Coords:
    obj = _require_item(raw, "coords")
    dims = _require(obj, "dims", "coords")
    wrap = _require(obj, "wrap", "coords")
    at = _require(obj, "at", "coords")
    if not isinstance(dims, list) or not all(
        isinstance(size, int) and not isinstance(size, bool) for size in dims
    ):
        raise ValueError("coords.dims must be a list of integers")
    flags = [wrap] * len(dims) if isinstance(wrap, bool) else wrap
    if (
        not isinstance(flags, list)
        or len(flags) != len(dims)
        or not all(isinstance(flag, bool) for flag in flags)
    ):
        raise ValueError("coords.wrap must be a boolean or a list of one per dim")
    if not isinstance(at, dict):
        raise ValueError("coords.at must be an object")
    places: list[tuple[str, tuple[int, ...]]] = []
    for host, place in at.items():
        if not isinstance(place, list) or not all(
            isinstance(part, int) and not isinstance(part, bool) for part in place
        ):
            raise ValueError(f"coords.at.{host} must be a list of integers")
        places.append((host, tuple(place)))
    return Coords(dims=tuple(dims), wrap=tuple(flags), at=tuple(places))


def _default_level_name(index: int) -> str:
    return "leaf" if index == 0 else f"level{index}"


def _profile_hosts(profiles: Sequence[NodeProfile]) -> list[str]:
    """Return every host named in the profiles' host lists, in order."""
    names: list[str] = []
    for profile in profiles:
        names.extend(expand_hostlist(profile.hosts))
    return names


def _unique(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def _group_switch(item: Any) -> bool | None:
    value = _require_item(item, "group").get("switch")
    if value is not None and not isinstance(value, bool):
        raise ValueError("group.switch must be a boolean or null")
    return value


def _require(d: dict[str, Any], key: str, where: str) -> Any:
    if key not in d:
        raise ValueError(f"{where} is missing key {key!r}")
    return d[key]


def _require_list(value: Any, where: str) -> list[Any]:
    if not isinstance(value, list):
        raise ValueError(f"{where} must be a list")
    return value


def _require_item(item: Any, where: str) -> dict[str, Any]:
    if not isinstance(item, dict):
        raise ValueError(f"{where} entries must be objects")
    return item


def _require_str(item: Any, key: str, where: str) -> str:
    obj = _require_item(item, where)
    value = _require(obj, key, where)
    if not isinstance(value, str):
        raise ValueError(f"{where}.{key} must be a string")
    return value


def _optional_str(item: Any, key: str, where: str) -> str | None:
    obj = _require_item(item, where)
    value = _require(obj, key, where)
    if value is not None and not isinstance(value, str):
        raise ValueError(f"{where}.{key} must be a string or null")
    return value


def _require_int(item: Any, key: str, where: str) -> int:
    obj = _require_item(item, where)
    value = _require(obj, key, where)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{where}.{key} must be an integer")
    return value


def _optional_int(item: Any, key: str, where: str) -> int | None:
    obj = _require_item(item, where)
    value = _require(obj, key, where)
    if value is not None and (isinstance(value, bool) or not isinstance(value, int)):
        raise ValueError(f"{where}.{key} must be an integer or null")
    return value


def _require_str_seq(item: Any, key: str, where: str) -> list[str]:
    obj = _require_item(item, where)
    value = _require(obj, key, where)
    if not isinstance(value, list) or not all(isinstance(part, str) for part in value):
        raise ValueError(f"{where}.{key} must be a list of strings")
    return value
