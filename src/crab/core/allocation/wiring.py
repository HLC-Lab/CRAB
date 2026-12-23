"""What is linked to what: the joins of a fabric and which of its groups are switches.

A containment tree says which nodes sit under which switch, not which cables exist. `with_joins`
puts three sources together, the better one first:

1. the joins a preset writes (`fabric_physical.joins`), and the one a declared layout adds;
2. joins derived from a preset's counts (`node_links`, `up_links`, `switches`);
3. the scheduler's tree (or a preset's `switches` map), with no counts.

Links that run directly across the groups of one level mean that whatever the tree puts above
them is a name, not a switch: those groups are marked so and nothing is joined to them.

A count nobody gave stays None. Pure: no IO.
"""

from __future__ import annotations

from dataclasses import replace

from crab.core.allocation.fabric import Fabric, Group, Join
from crab.core.execution.fabric_physical import (
    DEFAULT_NET,
    JoinEnd,
    PhysicalKind,
    PresetJoin,
)

_NODES = JoinEnd("nodes")


def with_joins(f: Fabric) -> Fabric:
    """Fill in `joins` and each group's `switch`, from the tree, the hint and the documented facts.

    Call it last, on a fabric that already has its layout hint (`with_layout_hint`) and its
    documented kinds (`with_physical`).
    """
    top = len(f.levels) - 1
    notes: list[str] = []
    written = _written(f, top, notes)
    hinted = list(f.joins)
    if any(_runs_across(join) for join in written):
        hinted = [join for join in hinted if not _runs_across(join)]
    declared = written + hinted
    across = [join.level for join in declared if _runs_across(join)]
    direct = min(across) if across else None

    joins = list(declared)
    for join in _derived(f):
        if not _covered(f, join, joins) and not _into_container(join, direct):
            joins.append(join)
    # A torus is its own wiring: the switches Slurm may name over it are not part of it.
    if f.layout_hint != "torus":
        for join in _from_tree(f):
            if not _covered(f, join, joins) and not _into_container(join, direct):
                joins.append(join)

    groups = tuple(replace(group, switch=_is_switch(f, group, direct)) for group in f.groups)
    return replace(f, joins=tuple(joins), groups=groups, notes=f.notes + tuple(notes))


def _runs_across(join: Join) -> bool:
    """Whether the join links groups of one level to each other on the machine's network."""
    return join.scope == "across" and join.net == DEFAULT_NET


def _written(f: Fabric, top: int, notes: list[str]) -> list[Join]:
    """The preset's joins that fit this fabric's tree, with their kind as an index."""
    if f.physical is None:
        return []
    names = [kind.name for kind in f.physical.kinds]
    present = {group.physical for group in f.groups}
    joins: list[Join] = []
    for written in f.physical.joins:
        if written.level > top:
            notes.append(
                f"A join of the preset names level {written.level}, which this cluster's tree "
                "does not have."
            )
            continue
        kind = names.index(written.kind) if written.kind is not None else None
        if kind is None or kind in present:
            joins.append(_from_preset(written, kind))
    return joins


def _from_preset(join: PresetJoin, kind: int | None) -> Join:
    return Join(
        start=join.start,
        end=join.end,
        scope=join.scope,
        level=join.level,
        pattern=join.pattern,
        source="preset",
        links=join.links,
        total=join.total,
        gbps=join.gbps,
        net=join.net,
        kind=kind,
    )


def _covered(f: Fabric, join: Join, joins: list[Join]) -> bool:
    """Whether earlier joins already state these links: one of its kind or of every kind, or
    one of its own for each kind of group a join of every kind would stand for."""
    kinds = {
        other.kind
        for other in joins
        if (other.start, other.end, other.net) == (join.start, join.end, join.net)
    }
    if None in kinds or join.kind in kinds:
        return True
    if join.kind is not None:
        return False
    members = _from_side(f, join)
    return bool(members) and all(group.physical in kinds for group in members)


def _from_side(f: Fabric, join: Join) -> list[Group]:
    """The groups whose `start` side a join of the tree stands for."""
    level = join.start.level if join.start.level is not None else 0
    members = [group for group in f.groups if group.level == level]
    if join.end.level is None or join.end.level <= level:
        return members
    by_id = {group.id: group for group in f.groups}
    return [
        group
        for group in members
        if group.parent is not None and by_id[group.parent].level == join.end.level
    ]


def _into_container(join: Join, direct: int | None) -> bool:
    """Whether a join ends on a level that only holds the directly linked groups."""
    if direct is None:
        return False
    return any(end.level is not None and end.level > direct for end in (join.start, join.end))


def _own_switches(kind: PhysicalKind | None, level: int) -> int | None:
    """How many switches one group holds: a leaf is one unless documented otherwise."""
    if kind is not None and kind.switches is not None:
        return kind.switches
    return 1 if level == 0 else None


def _derived(f: Fabric) -> list[Join]:
    """The joins a preset's counts imply, one per kind of group."""
    if f.physical is None:
        return []
    by_id = {group.id: group for group in f.groups}
    joins: list[Join] = []
    for index, kind in enumerate(f.physical.kinds):
        members = [group for group in f.groups if group.physical == index]
        if not members:
            continue
        if kind.level == 0 and (kind.node_links is not None or kind.switches is not None):
            count = kind.node_links.count if kind.node_links is not None else None
            joins.append(
                Join(
                    start=_NODES,
                    end=JoinEnd("switches", 0),
                    scope="in",
                    level=0,
                    pattern="every",
                    source="derived",
                    # with several switches in the group, which one gets how many is not said
                    links=count if _own_switches(kind, 0) == 1 else None,
                    total=count,
                    gbps=kind.node_links.gbps if kind.node_links is not None else None,
                    kind=index,
                )
            )
        if kind.up_links is None:
            continue
        above: dict[int, list[Group]] = {}
        for group in members:
            if group.parent is not None:
                parent = by_id[group.parent]
                above.setdefault(parent.level, []).append(parent)
        for level, parents in sorted(above.items()):
            joins.append(_uplink(f, index, kind, level, parents))
    return joins


def _uplink(f: Fabric, index: int, kind: PhysicalKind, level: int, parents: list[Group]) -> Join:
    """The join from one kind's switches to the switches of their parent groups."""
    assert f.physical is not None and kind.up_links is not None
    own = _own_switches(kind, kind.level)
    peers = [
        count
        for parent in parents
        if (
            count := _own_switches(
                f.physical.kinds[parent.physical] if parent.physical is not None else None,
                parent.level,
            )
        )
        is not None
    ]
    wide = max(peers) if peers else None
    total = kind.up_links.count
    # A switch with fewer uplinks than there are switches above cannot reach every one.
    every = wide is None or (own is not None and total // own >= wide)
    return Join(
        start=JoinEnd("switches", kind.level),
        end=JoinEnd("switches", level),
        scope="in",
        level=level,
        pattern="every" if every else "unknown",
        source="derived",
        links=total if own == 1 and wide == 1 else None,
        total=total,
        gbps=kind.up_links.gbps,
        kind=index,
    )


def _from_tree(f: Fabric) -> list[Join]:
    """Each node to its leaf switch and each switch to its parent, as the tree has them.

    The tree gives no counts. A flat fabric has no switch to join to.
    """
    if f.source == "flat":
        return []
    source = "scheduler" if f.source == "slurm-topology" else "preset"
    by_id = {group.id: group for group in f.groups}
    pairs = sorted(
        {(group.level, by_id[group.parent].level) for group in f.groups if group.parent is not None}
    )
    nodes = Join(_NODES, JoinEnd("switches", 0), "in", 0, "every", source)
    return [nodes] + [
        Join(JoinEnd("switches", low), JoinEnd("switches", high), "in", high, "every", source)
        for low, high in pairs
    ]


def _is_switch(f: Fabric, group: Group, direct: int | None) -> bool | None:
    """True for a leaf or a documented switch, False for a mere container, None when only the
    tree names it."""
    if direct is not None and group.level > direct:
        return False
    if group.level == 0 and f.source != "flat" and f.layout_hint != "torus":
        return True
    kind = (
        f.physical.kinds[group.physical]
        if f.physical is not None and group.physical is not None
        else None
    )
    if kind is not None and any(
        fact is not None for fact in (kind.switches, kind.model, kind.node_links, kind.up_links)
    ):
        return True
    written = f.physical.joins if f.physical is not None else ()
    names = [entry.name for entry in f.physical.kinds] if f.physical is not None else []
    named = any(
        JoinEnd("switches", group.level) in (join.start, join.end)
        and (join.kind is None or names.index(join.kind) == group.physical)
        for join in written
    )
    return True if named else None
