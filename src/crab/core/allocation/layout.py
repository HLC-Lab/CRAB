"""The ``layout`` block: named groups of nodes placed by switch label or within one cell.

`parse_layout` validates the block, `group_counts` turns node counts and shares into whole
nodes, `resolve` picks hosts for a run, and `check` verifies the hosts a job actually got.
The module is pure: it reads no cluster and runs no command.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from crab.core.allocation.topology import TopologyFacts

_ORDERS = ("linear", "interleaved", "random")
_CORES = ("disjoint", "shared")
_LAYOUT_KEYS = {"groups", "switches", "order", "seed", "stride", "cores", "strict", "idle_wait"}
_GROUP_KEYS = {"nodes", "share", "switch", "hosts", "within"}
_RULE_KEYS = {"from", "distance"}
_DISTANCES = ("near", "far")
_NEED_FACTS = (
    "switch labels and within need switch facts (the scheduler's topology or the preset's "
    "switches map)"
)


@dataclass(frozen=True)
class Group:
    """One named node group: a count or a share, an optional label, optional fixed hosts.

    ``within`` is "near" when every host of the group must sit under one switch one level
    above the leaves, or None for no such constraint.
    """

    name: str
    nodes: int | None
    share: float | None
    switch: str | None
    hosts: tuple[str, ...] | None
    within: str | None = None


@dataclass(frozen=True)
class SwitchRule:
    """``label`` must sit at ``distance`` from ``from_label`` on the fabric."""

    from_label: str
    distance: str


@dataclass(frozen=True)
class Layout:
    """A validated ``layout`` block."""

    groups: dict[str, Group]
    switches: dict[str, SwitchRule]
    order: str
    seed: int | None
    strict: bool
    idle_wait: float | None
    stride: int = 1
    cores: str = "disjoint"


@dataclass(frozen=True)
class Resolution:
    """The hosts chosen for every group, plus whether every rule could be met."""

    groups: dict[str, list[str]]
    met: bool
    reasons: list[str]
    seed: int | None


@dataclass(frozen=True)
class Check:
    """The verdict on an existing placement, with the achieved switch facts."""

    met: bool
    reasons: list[str]
    achieved: dict[str, Any]


def parse_layout(raw: dict[str, Any], where: str, *, experiment: bool = False) -> Layout:
    """Validate a ``layout`` block and return it as frozen dataclasses.

    Args:
        raw: the parsed object under ``layout``.
        where: the config file or section, used to prefix every error message.
        experiment: when true, refuse the job-only parts (switches, idle_wait, group
            switch labels, within and literal hosts); an experiment layout only re-splits
            the job.

    Raises:
        ValueError: for an unknown key, a missing required key, or any ill-typed or
            inconsistent value. The message names ``where`` and the offending key path.
    """
    if not isinstance(raw, dict):
        raise _error(where, "", "the layout must be an object")
    for key in raw:
        if key not in _LAYOUT_KEYS:
            raise _error(where, str(key), "unknown key")
    if experiment:
        for key in ("switches", "idle_wait"):
            if key in raw:
                raise _error(
                    where,
                    key,
                    "is only allowed in global_options; an experiment layout re-splits the job's nodes",
                )

    if "groups" not in raw:
        raise _error(where, "groups", "is required")
    groups_raw = raw["groups"]
    if not isinstance(groups_raw, dict):
        raise _error(where, "groups", "must be an object of group name -> group")
    if not groups_raw:
        raise _error(where, "groups", "must name at least one group")
    groups: dict[str, Group] = {}
    for name, group_raw in groups_raw.items():
        if not isinstance(name, str) or not name:
            raise _error(where, "groups", "group names must be non-empty strings")
        if experiment and isinstance(group_raw, dict):
            if "switch" in group_raw:
                raise _error(
                    where,
                    f"groups.{name}.switch",
                    "is only allowed in global_options; nodes are picked before submit",
                )
            if "within" in group_raw:
                raise _error(
                    where,
                    f"groups.{name}.within",
                    "is only allowed in global_options; nodes are picked before submit",
                )
            if "hosts" in group_raw:
                raise _error(
                    where,
                    f"groups.{name}.hosts",
                    "is only allowed in global_options; an experiment layout re-splits the job's nodes",
                )
        groups[name] = _parse_group(where, name, group_raw)

    shares = [group.share for group in groups.values() if group.share is not None]
    if sum(shares) > 100.1:
        raise _error(where, "groups", f"shares sum to {sum(shares):g}, must not exceed 100")

    order = raw.get("order", "linear")
    if not isinstance(order, str) or order not in _ORDERS:
        raise _error(where, "order", f"must be one of {', '.join(_ORDERS)}")

    seed: int | None = None
    if "seed" in raw:
        if order != "random":
            raise _error(where, "seed", "is only allowed with order random")
        raw_seed = raw["seed"]
        if isinstance(raw_seed, bool) or not isinstance(raw_seed, int):
            raise _error(where, "seed", "must be an integer")
        seed = raw_seed

    stride = 1
    if "stride" in raw:
        if order != "interleaved":
            raise _error(where, "stride", "is only allowed with order interleaved")
        raw_stride = raw["stride"]
        if isinstance(raw_stride, bool) or not isinstance(raw_stride, int) or raw_stride < 1:
            raise _error(where, "stride", "must be an integer of at least 1")
        stride = raw_stride

    cores = raw.get("cores", "disjoint")
    if not isinstance(cores, str) or cores not in _CORES:
        raise _error(where, "cores", f"must be one of {', '.join(_CORES)}")

    strict = raw.get("strict", True)
    if not isinstance(strict, bool):
        raise _error(where, "strict", "must be true or false")

    idle_wait: float | None = None
    if "idle_wait" in raw:
        raw_wait = raw["idle_wait"]
        if (
            isinstance(raw_wait, bool)
            or not isinstance(raw_wait, (int, float))
            or not math.isfinite(raw_wait)
            or raw_wait < 0
        ):
            raise _error(where, "idle_wait", "must be a number of minutes >= 0")
        idle_wait = float(raw_wait)

    rules_raw = raw.get("switches", {})
    if not isinstance(rules_raw, dict):
        raise _error(where, "switches", "must be an object of label -> rule")
    used_labels = {group.switch for group in groups.values() if group.switch is not None}
    rules: dict[str, SwitchRule] = {}
    for label, rule_raw in rules_raw.items():
        if not isinstance(label, str) or not label:
            raise _error(where, "switches", "labels must be non-empty strings")
        rule = _parse_rule(where, label, rule_raw)
        rules[label] = rule
        if label not in used_labels:
            raise _error(where, f"switches.{label}", "this label is not used by any group")
        if rule.from_label not in used_labels:
            raise _error(
                where,
                f"switches.{label}.from",
                f"label {rule.from_label!r} is not used by any group",
            )
    return Layout(
        groups=groups,
        switches=rules,
        order=order,
        seed=seed,
        strict=strict,
        idle_wait=idle_wait,
        stride=stride,
        cores=cores,
    )


def group_counts(layout: Layout, numnodes: int | None) -> dict[str, int]:
    """Return how many nodes every group gets.

    Groups with ``nodes`` keep that count. When any group uses ``share``, ``numnodes`` is
    required: the fixed groups are taken first and the shares split what is left with the
    largest-remainder method.

    Raises:
        ValueError: if the counts do not fit ``numnodes``, a share is used without
            ``numnodes``, or a share group would receive no node.
    """
    fixed = {name: group.nodes for name, group in layout.groups.items() if group.nodes is not None}
    shared = [(name, group) for name, group in layout.groups.items() if group.share is not None]
    if not shared:
        total = sum(value for value in fixed.values() if value is not None)
        if numnodes is not None and numnodes != total:
            raise ValueError(f"layout: numnodes is {numnodes} but the groups add up to {total}")
        return {name: int(fixed[name] or 0) for name in layout.groups}

    if numnodes is None:
        raise ValueError("layout: numnodes is required when a group uses share")
    taken = sum(value for value in fixed.values() if value is not None)
    remaining = numnodes - taken
    if remaining < len(shared):
        raise ValueError(
            f"layout: {numnodes} nodes leave {remaining} for {len(shared)} share groups"
        )
    shares = [float(group.share or 0.0) for _, group in shared]
    extra = _largest_remainder(remaining, shares)
    counts = {name: int(fixed[name] or 0) for name in layout.groups if name in fixed}
    for (name, group), value in zip(shared, extra, strict=True):
        if value < 1:
            raise ValueError(
                f"layout.groups.{name}.share: {group.share}% of the {remaining} leftover nodes "
                "gives no node"
            )
        counts[name] = value
    return {name: counts[name] for name in layout.groups}


def uses_switch_facts(layout: Layout) -> bool:
    """Whether any group is placed by a switch label or by ``within`` (so facts are needed)."""
    return any(
        group.switch is not None or group.within is not None for group in layout.groups.values()
    )


def resolve(
    layout: Layout,
    counts: dict[str, int],
    candidates: list[str],
    facts: TopologyFacts | None,
) -> Resolution:
    """Pick hosts for every group from the job's candidate hosts.

    Literal ``hosts`` groups keep their hosts. Groups with a switch label get distinct
    leaves, most compact first, honouring the ``switches`` distance rules. Groups with
    ``within`` take the hosts of one switch one level above the leaves, leaf by leaf. Groups
    without either take the remaining candidates in the layout's order, or, once labels
    fixed some leaves, the candidates nearest to those leaves.

    Args:
        layout: the parsed layout.
        counts: the node count of every group, from `group_counts`.
        candidates: the hosts this run may use, in the scheduler's order.
        facts: the switch facts, or None when only the preset can supply them.

    Raises:
        ValueError: if the layout uses switch labels or ``within`` and ``facts`` is None.

    Returns:
        The placement. ``met`` is False when a rule could not be met; ``reasons`` names
        each gap, and the groups are still filled with the best placement found.
    """
    reasons: list[str] = []
    placed: dict[str, list[str]] = {name: [] for name in layout.groups}
    available = list(dict.fromkeys(candidates))
    candidate_set = set(available)
    used: set[str] = set()

    for name, group in layout.groups.items():
        if group.hosts is None:
            continue
        chosen = [host for host in group.hosts if host in candidate_set]
        for host in group.hosts:
            if host not in candidate_set:
                reasons.append(f"group {name}: host {host} is not among the job's nodes")
        placed[name] = chosen
        used.update(chosen)
    free = [host for host in available if host not in used]

    if uses_switch_facts(layout) and facts is None:
        raise ValueError(_NEED_FACTS)

    labelled = [
        (name, group)
        for name, group in layout.groups.items()
        if group.switch is not None and group.hosts is None
    ]
    within = [
        (name, group)
        for name, group in layout.groups.items()
        if group.within is not None and group.hosts is None
    ]
    unlabelled = [
        (name, group)
        for name, group in layout.groups.items()
        if group.switch is None and group.within is None and group.hosts is None
    ]
    seed: int | None = None

    if labelled:
        assert facts is not None
        buckets = _leaf_buckets(free, facts)
        leaves = _place_labels(layout, labelled, counts, buckets, facts)
        if leaves is None:
            reasons.extend(_placement_reasons(layout, labelled, counts, buckets, facts))
            pool = _sorted_by_chain(free, facts)
            for name, group in layout.groups.items():
                if group.hosts is None:
                    placed[name] = _take(pool, counts[name])
        else:
            _assign_labels(labelled, counts, leaves, buckets, placed)
            preferred = {
                _cell_key(chain)
                for name, _ in labelled
                for host in placed[name]
                if (chain := facts.chains.get(host))
            }
            _place_within(within, counts, free, placed, facts, preferred, reasons)
            consumed = {host for hosts in placed.values() for host in hosts}
            pool = _sorted_by_distance(
                free, consumed, list(dict.fromkeys(leaves.values())), buckets, facts
            )
            for name, _ in unlabelled:
                placed[name] = _take(pool, counts[name])
    else:
        if within:
            assert facts is not None
            _place_within(within, counts, free, placed, facts, set(), reasons)
        if unlabelled:
            taken = {host for hosts in placed.values() for host in hosts}
            rest = [host for host in free if host not in taken]
            seed = _place_ordered(layout, unlabelled, counts, rest, placed)

    if facts is not None and uses_switch_facts(layout):
        found = [*_label_reasons(layout, placed, facts), *_within_reasons(layout, placed, facts)]
        for reason in found:
            if reason not in reasons:
                reasons.append(reason)
    missing = [name for name in layout.groups if len(placed[name]) < counts[name]]
    if missing:
        detail = ", ".join(
            f"group {name} has {len(placed[name])} of {counts[name]}" for name in missing
        )
        reasons.append(f"not enough nodes: {detail}")
    return Resolution(
        groups={name: placed[name] for name in layout.groups},
        met=not reasons,
        reasons=reasons,
        seed=seed,
    )


def check(
    layout: Layout,
    groups: dict[str, list[str]],
    facts: TopologyFacts | None,
) -> Check:
    """Verify that a job's actual group -> hosts placement meets the layout."""
    reasons: list[str] = []
    placed = {name: list(groups.get(name, [])) for name in layout.groups}
    for name in layout.groups:
        if name not in groups:
            reasons.append(f"group {name} has no hosts")

    seen: dict[str, str] = {}
    for name, hosts in placed.items():
        for host in hosts:
            if host in seen:
                reasons.append(f"host {host} is in groups {seen[host]} and {name}")
            else:
                seen[host] = name

    for name, group in layout.groups.items():
        if group.hosts is not None and sorted(placed[name]) != sorted(group.hosts):
            got = ", ".join(placed[name]) or "none"
            expected = ", ".join(group.hosts)
            reasons.append(f"group {name} has hosts {got}, expected {expected}")

    total = sum(len(hosts) for hosts in placed.values())
    try:
        counts = group_counts(layout, total)
    except ValueError as exc:
        counts = None
        reasons.append(str(exc))
    if counts is not None:
        for name, count in counts.items():
            if len(placed[name]) != count:
                reasons.append(f"group {name} has {len(placed[name])} hosts, expected {count}")

    if uses_switch_facts(layout):
        if facts is None:
            reasons.append(_NEED_FACTS)
        else:
            reasons.extend(_label_reasons(layout, placed, facts))
            reasons.extend(_within_reasons(layout, placed, facts))
    return Check(met=not reasons, reasons=reasons, achieved=_achieved(layout, placed, facts))


def _parse_group(where: str, name: str, raw: Any) -> Group:
    """Validate one group object."""
    if not isinstance(raw, dict):
        raise _error(where, f"groups.{name}", "must be an object")
    for key in raw:
        if key not in _GROUP_KEYS:
            raise _error(where, f"groups.{name}.{key}", "unknown key")
    has_nodes = "nodes" in raw
    has_share = "share" in raw
    if has_nodes == has_share:
        raise _error(where, f"groups.{name}", "give exactly one of nodes or share")

    nodes: int | None = None
    share: float | None = None
    if has_nodes:
        value = raw["nodes"]
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise _error(where, f"groups.{name}.nodes", "must be an integer of at least 1")
        nodes = value
    else:
        value = raw["share"]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise _error(where, f"groups.{name}.share", "must be a number above 0 and at most 100")
        if not 0 < float(value) <= 100:
            raise _error(where, f"groups.{name}.share", "must be a number above 0 and at most 100")
        share = float(value)

    switch = raw.get("switch")
    if switch is not None and (not isinstance(switch, str) or not switch.strip()):
        raise _error(where, f"groups.{name}.switch", "must be a non-empty switch label")

    within: str | None = None
    if "within" in raw:
        if raw["within"] != "near" or not isinstance(raw["within"], str):
            raise _error(where, f"groups.{name}.within", "must be near")
        if switch is not None:
            raise _error(
                where,
                f"groups.{name}.within",
                "cannot be combined with switch: a switch label already keeps the group on one leaf",
            )
        if "hosts" in raw:
            raise _error(where, f"groups.{name}.within", "cannot be combined with hosts")
        within = "near"

    hosts: tuple[str, ...] | None = None
    if "hosts" in raw:
        if has_share:
            raise _error(where, f"groups.{name}.hosts", "cannot be combined with share")
        hosts_raw = raw["hosts"]
        if not isinstance(hosts_raw, list):
            raise _error(where, f"groups.{name}.hosts", "must be a list of host names")
        listed: list[str] = []
        for host in hosts_raw:
            if not isinstance(host, str) or not host:
                raise _error(where, f"groups.{name}.hosts", "every host must be a non-empty string")
            if host in listed:
                raise _error(where, f"groups.{name}.hosts", f"host {host!r} is listed twice")
            listed.append(host)
        if nodes is not None and len(listed) != nodes:
            raise _error(
                where,
                f"groups.{name}.hosts",
                f"has {len(listed)} hosts but nodes is {nodes}",
            )
        hosts = tuple(listed)
    return Group(name=name, nodes=nodes, share=share, switch=switch, hosts=hosts, within=within)


def _parse_rule(where: str, label: str, raw: Any) -> SwitchRule:
    """Validate one entry of the ``switches`` object."""
    if not isinstance(raw, dict):
        raise _error(where, f"switches.{label}", "must be an object with from and distance")
    for key in raw:
        if key not in _RULE_KEYS:
            raise _error(where, f"switches.{label}.{key}", "unknown key")
    if "from" not in raw:
        raise _error(where, f"switches.{label}.from", "is required")
    from_label = raw["from"]
    if not isinstance(from_label, str) or not from_label:
        raise _error(where, f"switches.{label}.from", "must be a non-empty switch label")
    if from_label == label:
        raise _error(where, f"switches.{label}.from", "cannot be the same label")
    if "distance" not in raw:
        raise _error(where, f"switches.{label}.distance", "is required")
    distance = raw["distance"]
    if not isinstance(distance, str) or distance not in _DISTANCES:
        raise _error(where, f"switches.{label}.distance", "must be near or far")
    return SwitchRule(from_label=from_label, distance=distance)


def _error(where: str, path: str, message: str) -> ValueError:
    """Build a ValueError that names the config location and the key path."""
    location = f"{where}: layout" + (f".{path}" if path else "")
    return ValueError(f"{location}: {message}")


def _largest_remainder(total: int, percentages: list[float]) -> list[int]:
    """Split ``total`` items by percentages, giving leftovers to the largest fractions."""
    exact = [total * (value / 100.0) for value in percentages]
    base = [math.floor(value) for value in exact]
    target = min(total, math.floor(sum(exact) + 0.5))
    missing = max(0, target - sum(base))
    order = sorted(range(len(exact)), key=lambda index: (base[index] - exact[index], index))
    for index in order[:missing]:
        base[index] += 1
    return base


def _leaf_buckets(hosts: list[str], facts: TopologyFacts) -> dict[str, list[str]]:
    """Group known hosts by leaf switch, keeping candidate order."""
    buckets: dict[str, list[str]] = {}
    for host in hosts:
        chain = facts.chains.get(host)
        if chain:
            buckets.setdefault(chain[0], []).append(host)
    return buckets


def _cell_key(chain: tuple[str, ...]) -> str:
    """The switch one level above the leaves, or one shared key on a one-level fabric.

    Two hosts are within near exactly when they share this key (their distance is at most 1).
    A one-level fabric (a preset's switches map) has an implied common top.
    """
    return chain[1] if len(chain) > 1 else ""


def _place_within(
    within: list[tuple[str, Group]],
    counts: dict[str, int],
    free: list[str],
    placed: dict[str, list[str]],
    facts: TopologyFacts,
    preferred: set[str],
    reasons: list[str],
) -> None:
    """Give every ``within`` group the hosts of one cell, leaf by leaf.

    Cells are assigned by exact backtracking, so the result does not depend on the order
    of the candidates: groups are tried largest first (ties in layout order), and for each
    group the cells in ``preferred`` (the ones labels already use) come first, then the
    smallest free cell that fits, then candidate order. Two groups can share a cell when its
    free hosts cover both. When no full assignment exists, the same order is applied
    greedily: a group no cell can hold is reported, and is filled with the largest cell
    first, then the nearest remaining hosts, after the groups that got a cell.
    """
    consumed = {host for hosts in placed.values() for host in hosts}
    available = [host for host in free if host not in consumed]
    cells: dict[str, list[str]] = {}
    for host in available:
        chain = facts.chains.get(host)
        if chain:
            cells.setdefault(_cell_key(chain), []).append(host)

    layout_index = {name: index for index, (name, _) in enumerate(within)}
    order = sorted((name for name, _ in within), key=lambda n: (-counts[n], layout_index[n]))
    sizes = {key: len(hosts) for key, hosts in cells.items()}
    assigned = _assign_cells(order, counts, sizes, preferred)
    if assigned is None:
        assigned = _assign_cells(order, counts, sizes, preferred, greedy=True)
    assert assigned is not None

    # Groups with a cell first, so a best-effort fill never takes a host another group needs.
    used: set[str] = set()
    for name in order:
        key = assigned.get(name)
        if key is None:
            continue
        pool = [host for host in cells[key] if host not in used]
        placed[name] = _by_leaf(pool, facts)[: counts[name]]
        used.update(placed[name])
    for name in order:
        if name in assigned:
            continue
        needed = counts[name]
        reasons.append(
            f"group {name}: no switch one level above the leaves has {needed} free hosts "
            "(within near)"
        )
        left = [host for host in available if host not in used]
        remaining: dict[str, list[str]] = {}
        for host in left:
            chain = facts.chains.get(host)
            if chain:
                remaining.setdefault(_cell_key(chain), []).append(host)
        chosen: list[str] = []
        if remaining:
            largest = max(remaining, key=lambda key: len(remaining[key]))
            chosen = _by_leaf(remaining[largest], facts)
        rest = [host for host in left if host not in set(chosen)]
        if chosen:
            rest = _nearest_first(rest, chosen[0], facts)
        placed[name] = (chosen + rest)[:needed]
        used.update(placed[name])


def _assign_cells(
    order: list[str],
    counts: dict[str, int],
    sizes: dict[str, int],
    preferred: set[str],
    greedy: bool = False,
) -> dict[str, str] | None:
    """Return group -> cell, trying groups in ``order`` and cells preferred, best fit, first.

    Backtracks over the cells unless ``greedy``: then every group takes its first cell that
    still fits and a group with none is left out (the result is then always a dict).
    """
    remaining = dict(sizes)
    position = {key: index for index, key in enumerate(sizes)}
    assigned: dict[str, str] = {}

    def candidates(name: str) -> list[str]:
        fits = [key for key in remaining if remaining[key] >= counts[name]]
        return sorted(fits, key=lambda key: (key not in preferred, remaining[key], position[key]))

    def backtrack(index: int) -> bool:
        if index == len(order):
            return True
        name = order[index]
        for key in candidates(name):
            remaining[key] -= counts[name]
            assigned[name] = key
            if backtrack(index + 1):
                return True
            remaining[key] += counts[name]
            del assigned[name]
        return False

    if greedy:
        for name in order:
            fits = candidates(name)
            if fits:
                remaining[fits[0]] -= counts[name]
                assigned[name] = fits[0]
        return assigned
    return dict(assigned) if backtrack(0) else None


def _nearest_first(hosts: list[str], anchor: str, facts: TopologyFacts) -> list[str]:
    """Sort hosts by distance to ``anchor`` (unknown hosts last), keeping candidate order."""
    return sorted(
        hosts,
        key=lambda host: facts.distance(host, anchor) if host in facts.chains else 10**9,
    )


def _by_leaf(hosts: list[str], facts: TopologyFacts) -> list[str]:
    """Order hosts leaf by leaf (leaves by first host), keeping candidate order inside a leaf."""
    ordered: list[str] = []
    for leaf_hosts in _leaf_buckets(hosts, facts).values():
        ordered.extend(leaf_hosts)
    return ordered


def _place_labels(
    layout: Layout,
    labelled: list[tuple[str, Group]],
    counts: dict[str, int],
    buckets: dict[str, list[str]],
    facts: TopologyFacts,
) -> dict[str, str] | None:
    """Return label -> leaf, searching the lowest common ancestor level first."""
    totals: dict[str, int] = {}
    first_seen: dict[str, int] = {}
    for index, (name, group) in enumerate(labelled):
        label = group.switch
        assert label is not None
        totals[label] = totals.get(label, 0) + counts[name]
        first_seen.setdefault(label, index)
    ordered = sorted(totals, key=lambda label: (-totals[label], first_seen[label]))
    leaf_order = list(buckets)
    max_distance = facts.max_distance()
    depth = max((len(chain) for chain in facts.chains.values()), default=1)

    for level in range(1, depth + 1):
        if level < depth:
            ancestors: dict[str, list[str]] = {}
            for leaf in leaf_order:
                chain = facts.chains[buckets[leaf][0]]
                if len(chain) > level:
                    ancestors.setdefault(chain[level], []).append(leaf)
            candidates = list(ancestors.values())
        else:
            candidates = [leaf_order]
        for leaves in candidates:
            placed = _assign_from(
                ordered, totals, leaves, buckets, layout.switches, facts, max_distance
            )
            if placed is not None:
                return placed
    return None


def _assign_from(
    ordered: list[str],
    totals: dict[str, int],
    leaves: list[str],
    buckets: dict[str, list[str]],
    rules: dict[str, SwitchRule],
    facts: TopologyFacts,
    max_distance: int,
) -> dict[str, str] | None:
    """Backtrack over ``leaves`` until every label has one with enough free hosts."""
    assigned: dict[str, str] = {}

    def backtrack(index: int) -> bool:
        if index == len(ordered):
            return True
        label = ordered[index]
        for leaf in leaves:
            if leaf in assigned.values() or len(buckets[leaf]) < totals[label]:
                continue
            valid = True
            for other, other_leaf in assigned.items():
                for rule in _rules_between(rules, label, other):
                    if not _rule_satisfied(rule, leaf, other_leaf, buckets, facts, max_distance):
                        valid = False
                        break
                if not valid:
                    break
            if not valid:
                continue
            assigned[label] = leaf
            if backtrack(index + 1):
                return True
            del assigned[label]
        return False

    if backtrack(0):
        return dict(assigned)
    return None


def _assign_labels(
    labelled: list[tuple[str, Group]],
    counts: dict[str, int],
    leaves: dict[str, str],
    buckets: dict[str, list[str]],
    placed: dict[str, list[str]],
) -> None:
    """Give every labelled group the first hosts of its label's leaf."""
    cursor: dict[str, int] = {}
    for name, group in labelled:
        assert group.switch is not None
        leaf = leaves[group.switch]
        start = cursor.get(leaf, 0)
        placed[name] = list(buckets[leaf][start : start + counts[name]])
        cursor[leaf] = start + counts[name]


def _sorted_by_chain(hosts: list[str], facts: TopologyFacts) -> list[str]:
    """Sort hosts by switch chain, so hosts of one leaf stay together."""
    positions = {host: index for index, host in enumerate(hosts)}

    def key(host: str) -> tuple[int, tuple[str, ...], int]:
        chain = facts.chains.get(host)
        if chain is None:
            return (1, (), positions[host])
        return (0, chain, positions[host])

    return sorted(hosts, key=key)


def _sorted_by_distance(
    hosts: list[str],
    consumed: set[str],
    chosen_leaves: list[str],
    buckets: dict[str, list[str]],
    facts: TopologyFacts,
) -> list[str]:
    """Sort free hosts by distance to the chosen leaves, then candidate order."""
    positions = {host: index for index, host in enumerate(hosts)}
    representatives = [buckets[leaf][0] for leaf in chosen_leaves if buckets[leaf]]

    def key(host: str) -> tuple[int, int]:
        if host in consumed or not representatives or host not in facts.chains:
            return (10**9, positions[host])
        distance = min(facts.distance(host, representative) for representative in representatives)
        return (distance, positions[host])

    return sorted((host for host in hosts if host not in consumed), key=key)


class _GroupSlot:
    """A group as the allocator's linear/interleaved/random helpers see it."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.nodes: list[str] = []

    def set_nodes(self, nodes: list[str]) -> None:
        self.nodes = list(nodes)


def _place_ordered(
    layout: Layout,
    unlabelled: list[tuple[str, Group]],
    counts: dict[str, int],
    hosts: list[str],
    placed: dict[str, list[str]],
) -> int | None:
    """Place unlabelled groups with the allocator's order modes; return the seed used."""
    from crab.core.allocation.allocator import NodeAllocator

    slots = [_GroupSlot(name) for name, _ in unlabelled]
    split = [counts[name] for name, _ in unlabelled]
    if layout.order == "interleaved":
        NodeAllocator.allocate_interleaved(slots, hosts, split, stride=layout.stride)
        drawn = None
    elif layout.order == "random":
        drawn = NodeAllocator.allocate_random(slots, hosts, split, seed=layout.seed)
    else:
        NodeAllocator.allocate_linear(slots, hosts, split)
        drawn = None
    for (name, _), slot in zip(unlabelled, slots, strict=True):
        placed[name] = list(slot.nodes)
    return drawn


def _take(pool: list[str], count: int) -> list[str]:
    """Remove and return up to ``count`` hosts from the front of ``pool``."""
    taken = pool[:count]
    del pool[:count]
    return taken


def _placement_reasons(
    layout: Layout,
    labelled: list[tuple[str, Group]],
    counts: dict[str, int],
    buckets: dict[str, list[str]],
    facts: TopologyFacts,
) -> list[str]:
    """Name the capacity or distance rule that left a label without a leaf."""
    totals: dict[str, int] = {}
    for name, group in labelled:
        assert group.switch is not None
        totals[group.switch] = totals.get(group.switch, 0) + counts[name]
    reasons: list[str] = []
    for label, total in totals.items():
        if not any(len(buckets[leaf]) >= total for leaf in buckets):
            reasons.append(f"no leaf switch has {total} free hosts for label {label}")
    labels = list(totals)
    for index, first in enumerate(labels):
        for second in labels[index + 1 :]:
            if _rules_between(layout.switches, first, second):
                continue
            if not any(
                left != right
                and len(buckets[left]) >= totals[first]
                and len(buckets[right]) >= totals[second]
                for left in buckets
                for right in buckets
            ):
                reasons.append(
                    f"labels {first} and {second} need different leaf switches, but no two "
                    f"leaves have {totals[first]} and {totals[second]} free hosts"
                )
    max_distance = facts.max_distance()
    for label, rule in layout.switches.items():
        if label not in totals or rule.from_label not in totals:
            continue
        possible = any(
            first != second
            and len(buckets[first]) >= totals[label]
            and len(buckets[second]) >= totals[rule.from_label]
            and _rule_satisfied(rule, first, second, buckets, facts, max_distance)
            for first in buckets
            for second in buckets
        )
        if possible:
            continue
        if rule.distance == "far" and max_distance < 2:
            reasons.append(
                f"labels {label} and {rule.from_label} ask for far, but the fabric's largest "
                f"distance is {max_distance}"
            )
        else:
            reasons.append(
                f"no two leaf switches can host labels {label} ({totals[label]} hosts) and "
                f"{rule.from_label} ({totals[rule.from_label]} hosts) at {rule.distance} distance"
            )
    if not reasons:
        reasons.append("no switch placement satisfies all labels")
    return reasons


def _rules_between(rules: dict[str, SwitchRule], first: str, second: str) -> list[SwitchRule]:
    """Return every rule that ties two labels together, in either direction."""
    found: list[SwitchRule] = []
    for label, rule in rules.items():
        if (label == first and rule.from_label == second) or (
            label == second and rule.from_label == first
        ):
            found.append(rule)
    return found


def _rule_satisfied(
    rule: SwitchRule,
    leaf: str,
    other_leaf: str,
    buckets: dict[str, list[str]],
    facts: TopologyFacts,
    max_distance: int,
) -> bool:
    """Check one rule between two leaves."""
    if leaf == other_leaf:
        return False
    distance = facts.distance(buckets[leaf][0], buckets[other_leaf][0])
    if rule.distance == "near":
        return distance == 1
    return distance == max_distance and distance >= 2


def _label_reasons(layout: Layout, placed: dict[str, list[str]], facts: TopologyFacts) -> list[str]:
    """Check same label, different labels and distance rules on a placement."""
    reasons: list[str] = []
    leaves_by_label: dict[str, set[str]] = {}
    first_host_by_label: dict[str, str] = {}
    for name, group in layout.groups.items():
        if group.switch is None:
            continue
        for host in placed[name]:
            chain = facts.chains.get(host)
            if chain is None:
                reasons.append(f"group {name}: host {host} is not in the switch facts")
                continue
            leaves_by_label.setdefault(group.switch, set()).add(chain[0])
            first_host_by_label.setdefault(group.switch, host)

    for label, leaves in leaves_by_label.items():
        if len(leaves) > 1:
            reasons.append(
                f"label {label} is on {len(leaves)} leaf switches "
                f"({', '.join(sorted(leaves))}), expected one"
            )

    labels = list(leaves_by_label)
    for index, first in enumerate(labels):
        for second in labels[index + 1 :]:
            shared = leaves_by_label[first] & leaves_by_label[second]
            if shared:
                reasons.append(f"labels {first} and {second} share leaf switch {sorted(shared)[0]}")

    max_distance = facts.max_distance()
    for label, rule in layout.switches.items():
        other = rule.from_label
        if label not in first_host_by_label or other not in first_host_by_label:
            continue
        distance = facts.distance(first_host_by_label[label], first_host_by_label[other])
        expected = 1 if rule.distance == "near" else max_distance
        if distance == expected and (rule.distance != "far" or expected >= 2):
            continue
        if rule.distance == "far" and max_distance < 2:
            reasons.append(
                f"labels {label} and {other} ask for far, but the fabric's largest distance is "
                f"{max_distance}"
            )
        else:
            reasons.append(
                f"labels {label} and {other} are {distance} switches apart, expected "
                f"{rule.distance} ({expected})"
            )
    return reasons


def _within_reasons(
    layout: Layout, placed: dict[str, list[str]], facts: TopologyFacts
) -> list[str]:
    """Check that every ``within`` group sits under one switch one level above the leaves."""
    reasons: list[str] = []
    for name, group in layout.groups.items():
        if group.within is None:
            continue
        cells: set[str] = set()
        for host in placed[name]:
            chain = facts.chains.get(host)
            if not chain:
                reasons.append(f"group {name}: host {host} is not in the switch facts")
                continue
            cells.add(_cell_key(chain))
        if len(cells) > 1:
            reasons.append(
                f"group {name} spans {len(cells)} switches one level above the leaves "
                f"({', '.join(sorted(cells))}), expected one (within near)"
            )
    return reasons


def _achieved(
    layout: Layout, placed: dict[str, list[str]], facts: TopologyFacts | None
) -> dict[str, Any]:
    """Build the JSON-ready record of what the job got."""
    achieved_groups: dict[str, list[dict[str, str | None]]] = {}
    for name in layout.groups:
        entries: list[dict[str, str | None]] = []
        for host in placed[name]:
            chain = facts.chains.get(host) if facts is not None else None
            entries.append(
                {
                    "host": host,
                    "switch": chain[0] if chain else None,
                    "above": chain[1] if chain and len(chain) > 1 else None,
                }
            )
        achieved_groups[name] = entries

    distances: dict[str, int] = {}
    if facts is not None:
        labels: list[str] = []
        first_host: dict[str, str] = {}
        for name, group in layout.groups.items():
            label = group.switch
            if label is None or label in first_host:
                continue
            for host in placed[name]:
                if host in facts.chains:
                    first_host[label] = host
                    labels.append(label)
                    break
        for index, first in enumerate(labels):
            for second in labels[index + 1 :]:
                key = f"{first}~{second}"
                if second in layout.switches and layout.switches[second].from_label == first:
                    key = f"{second}~{first}"
                elif first in layout.switches and layout.switches[first].from_label == second:
                    key = f"{first}~{second}"
                distances[key] = facts.distance(first_host[first], first_host[second])
    return {"groups": achieved_groups, "distances": distances}
