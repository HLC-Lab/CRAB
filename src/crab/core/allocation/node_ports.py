"""The network ports `crab probe` found on the nodes of each profile, beside what a preset says.

Pure. A port counts when it is active and on the high speed network: InfiniBand, or on a node with
no InfiniBand port at all, the Ethernet ports the probe lists (it lists RDMA devices only). So an
Ethernet card next to InfiniBand, such as the management one, never counts. A measurement of the
node's own cables wins over the preset; where the two differ, a note says what the preset wrote.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from crab.core.allocation.fabric import Fabric, NodeProfile
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_detail import CachedProbe


def _gbps(rate_mbps: object) -> float | None:
    if not isinstance(rate_mbps, int) or rate_mbps <= 0:
        return None
    return rate_mbps // 1000 if rate_mbps % 1000 == 0 else rate_mbps / 1000


def network_rates(node: Mapping[str, Any]) -> list[float | None]:
    """The Gb/s of each active port on the high speed network, in the probe's order (None when
    the port gives no rate); empty when the node shows no such port."""
    ports = [nic for nic in node.get("nics") or [] if isinstance(nic, Mapping)]
    infiniband = any(nic.get("link_layer") == "InfiniBand" for nic in ports)
    layer = "InfiniBand" if infiniband else "Ethernet"
    return [
        _gbps(nic.get("rate_mbps"))
        for nic in ports
        if nic.get("link_layer") == layer and "ACTIVE" in str(nic.get("state") or "")
    ]


def _cables(count: int, gbps: float) -> str:
    return f"{count} × {gbps:g} Gb/s" if count > 1 else f"{gbps:g} Gb/s"


def _disagreement(fabric: Fabric, profile: NodeProfile, rates: list[float | None]) -> str | None:
    """What the preset writes for the cables of these nodes when the measurement differs."""
    if fabric.physical is None:
        return None
    hosts = set(expand_hostlist(profile.hosts))
    said: dict[str, None] = {}
    for group in fabric.groups:
        if group.level != 0 or group.physical is None:
            continue
        links = fabric.physical.kinds[group.physical].node_links
        if links is None or hosts.isdisjoint(expand_hostlist(group.hosts)):
            continue
        if links.count != len(rates) or any(r is not None and r != links.gbps for r in rates):
            said[_cables(links.count, links.gbps)] = None
    return f"the preset says {', '.join(said)}" if said else None


def profile_ports(fabric: Fabric, probes: Mapping[str, CachedProbe]) -> dict[str, dict[str, Any]]:
    """`network_ports` of each profile (by id) that has a probe (`probes`) showing fast ports."""
    found: dict[str, dict[str, Any]] = {}
    for profile in fabric.profiles:
        probe = probes.get(profile.id)
        rates = network_rates(probe.probe["node"]) if probe is not None else []
        if probe is None or not rates:
            continue
        entry: dict[str, Any] = {
            "count": len(rates),
            "gbps": rates,
            "host": probe.host,
            "probed_at": probe.probed_at,
        }
        note = _disagreement(fabric, profile, rates)
        if note is not None:
            entry["note"] = note
        found[profile.id] = entry
    return found
