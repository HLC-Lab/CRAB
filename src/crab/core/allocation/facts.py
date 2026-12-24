"""Where each thing a fabric shows comes from, so no reader has to guess (ADR-054).

Each fact has a `source`: "scheduler" (a Slurm command said it), "measured" (`crab probe` read it
on a node), "preset" (the site's documentation, written into the preset) or "none" (nobody said),
and a plain `detail`: the command read, or the document the preset names.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

from crab.core.allocation.fabric import Fabric
from crab.core.allocation.node_detail import CachedProbe

SCHEDULER, MEASURED, PRESET, NONE = "scheduler", "measured", "preset", "none"


@dataclass(frozen=True)
class NodeMeasurements:
    """The node kinds of a cluster and one saved probe for each measured kind.

    `total` is None when the kinds are not known (a cluster that hides node details).
    `by_profile` is the probe that describes the nodes of each profile (by id), when one does.
    """

    total: int | None
    probes: tuple[CachedProbe, ...] = ()
    by_profile: Mapping[str, CachedProbe] = field(default_factory=dict)


def _fact(source: str, detail: str) -> dict[str, object]:
    return {"source": source, "detail": detail}


def _tree(fabric: Fabric) -> dict[str, object]:
    if fabric.source == "slurm-topology":
        return _fact(SCHEDULER, "`scontrol show topology`")
    if fabric.source == "preset-switches":
        return _fact(PRESET, "the preset's `switches` map")
    return _fact(NONE, "the scheduler gave no switch tree")


def _shape(fabric: Fabric, hint_source: str | None) -> dict[str, object]:
    if fabric.layout_hint == "torus":
        return _fact(PRESET, "the preset's `fabric_hint` and `fabric_torus_dims`")
    if fabric.layout_hint == "flat":
        return _fact(NONE, "one group: no switch tree to take a shape from")
    if hint_source == SCHEDULER:
        return _fact(SCHEDULER, "`TopologyParam` in `scontrol show config`")
    if hint_source == PRESET:
        return _fact(PRESET, "the preset's `fabric_hint`")
    tree = _tree(fabric)
    return _fact(str(tree["source"]), "drawn as the switch tree reads")


def _internals(fabric: Fabric, nodes: NodeMeasurements, how: str) -> dict[str, object]:
    documented = fabric.physical is not None and any(k.topology for k in fabric.physical.kinds)
    measured = len(nodes.probes)
    total = nodes.total
    if measured:
        of = f" of {total}" if total is not None else ""
        fact = _fact(MEASURED, f"`crab probe` measured {measured}{of} node kinds")
        if documented and total is not None and measured < total:
            assert fabric.physical is not None
            fact["detail"] = f"{fact['detail']}; others are described by {fabric.physical.source}"
    elif documented:
        assert fabric.physical is not None
        fact = _fact(PRESET, f"{fabric.physical.source}; no node has been measured")
    else:
        fact = _fact(NONE, f"no node has been measured: {how}")
    return {**fact, "measured": measured, "total": total}


def _switch_counts(fabric: Fabric) -> dict[str, object]:
    physical = fabric.physical
    if physical is not None and any(kind.switches for kind in physical.kinds):
        return _fact(PRESET, physical.source)
    if fabric.source == "slurm-topology":
        return _fact(
            SCHEDULER, "switches as `scontrol show topology` names them; one may stand for several"
        )
    return _fact(NONE, "nobody says how many switches there are")


def _link_fact(fabric: Fabric, field: str, none: str, nodes: bool = True) -> dict[str, object]:
    """Who gave this number of the links; without `nodes`, of the links between switches only."""
    joins = [join for join in fabric.joins if nodes or join.start.set != "nodes"]
    sources = {join.source for join in joins if getattr(join, field) is not None}
    if field == "links":
        sources |= {join.source for join in joins if join.total is not None}
    if "probe" in sources:
        return _fact(MEASURED, "`crab probe`")
    if sources and fabric.physical is not None:
        return _fact(PRESET, fabric.physical.source)
    return _fact(NONE, none)


def _cable_fact(fabric: Fabric, field: str, none: str, measured: bool) -> dict[str, object]:
    """`_link_fact`, saying apart that the nodes' own cables were measured (`measured`)."""
    if not measured:
        return _link_fact(fabric, field, none)
    switches = _link_fact(fabric, field, none, nodes=False)
    if switches["source"] == NONE:
        return _fact(
            MEASURED,
            "node cables measured by `crab probe`, switch to switch cables not known",
        )
    detail = f"{switches['detail']}; node cables measured by `crab probe`"
    return _fact(str(switches["source"]), detail)


def fabric_facts(
    fabric: Fabric,
    hint_source: str | None,
    nodes: NodeMeasurements,
    hidden: bool,
    local: bool,
    node_cables: bool = False,
) -> dict[str, dict[str, object]]:
    """The `facts` block of the fabric payload.

    `hint_source` is who declared the layout ("scheduler", "preset" or None for the tree's own);
    `node_cables` says that some profile carries measured `network_ports`.
    """
    if local:
        kinds = _fact(PRESET, "the preset's hosts")
    elif hidden:
        kinds = _fact(NONE, "this cluster hides node details from users")
    else:
        kinds = _fact(SCHEDULER, "CPUs, memory, GPUs and features from `sinfo`")
    how = "run `crab probe --save` on a node" if local or hidden else "`crab probe --submit`"
    return {
        "tree": _tree(fabric),
        "shape": _shape(fabric, hint_source),
        "node_kinds": kinds,
        "node_internals": _internals(fabric, nodes, how),
        "switch_counts": _switch_counts(fabric),
        "link_counts": _cable_fact(
            fabric, "links", "the scheduler does not count cables", node_cables
        ),
        "link_speeds": _cable_fact(
            fabric, "gbps", "nobody gave the speed of any cable", node_cables
        ),
    }
