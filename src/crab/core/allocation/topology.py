"""Switch facts: where every host sits in a cluster's switch tree.

A host's chain starts at its leaf switch and walks up through the switches that list it (or
its ancestors) in ``Switches=``, ending at the top. Two hosts are as far apart as the first
switch their chains share, counted from the leaf.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from crab.core.allocation.hostlist import expand_hostlist

_TOPOLOGY_PARAM = re.compile(r"^\s*TopologyParam\s*=\s*(.*?)\s*$", re.MULTILINE)


@dataclass(frozen=True)
class TopologyFacts:
    """The switch chain of every known host, leaf first.

    ``chains[host][0]`` is the host's leaf switch and ``chains[host][-1]`` its top switch.
    Hosts not in ``chains`` are unknown to the fabric.
    """

    chains: dict[str, tuple[str, ...]]

    def leaf(self, host: str) -> str | None:
        """Return the host's leaf switch, or None when the host is unknown."""
        chain = self.chains.get(host)
        return chain[0] if chain else None

    def distance(self, h1: str, h2: str) -> int:
        """Return how many switches up traffic climbs between two hosts.

        0 means both are on the same leaf. Hosts that share no switch get the longer
        chain's length, which is as far apart as the fabric can make them.

        Raises:
            KeyError: if either host is unknown.
        """
        return _chain_distance(self.chains[h1], self.chains[h2])

    def max_distance(self) -> int:
        """Return the largest distance any two known hosts can have."""
        distinct = list(dict.fromkeys(self.chains.values()))
        best = 0
        for i, first in enumerate(distinct):
            for second in distinct[i + 1 :]:
                best = max(best, _chain_distance(first, second))
        return best


def parse_slurm_topology(text: str) -> TopologyFacts:
    """Build facts from ``scontrol show topology`` output.

    Every non-empty line describes one switch: ``SwitchName=... Level=... Nodes=...
    Switches=...``. A Level=0 switch's ``Nodes=`` are its hosts; a higher switch's
    ``Switches=`` lists the switches directly below it. Hosts named only on a higher switch
    are ignored, since they have no leaf.

    Args:
        text: the command's output, one switch per line.

    Raises:
        ValueError: if a line has no SwitchName or Level, a Level is not an integer, or a
            hostlist is malformed.
    """
    order: list[str] = []
    levels: dict[str, int] = {}
    nodes: dict[str, list[str]] = {}
    children: dict[str, list[str]] = {}
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        fields = _parse_fields(line, number)
        name = fields.get("SwitchName")
        if not name:
            raise ValueError(f"topology line {number}: missing SwitchName")
        level_text = fields.get("Level")
        if level_text is None:
            raise ValueError(f"topology line {number}: switch {name!r} has no Level")
        try:
            level = int(level_text)
        except ValueError as exc:
            raise ValueError(
                f"topology line {number}: switch {name!r} has a non-integer Level {level_text!r}"
            ) from exc
        if name in levels:
            raise ValueError(f"topology line {number}: switch {name!r} is listed twice")
        order.append(name)
        levels[name] = level
        nodes[name] = expand_hostlist(fields.get("Nodes", ""))
        children[name] = expand_hostlist(fields.get("Switches", ""))

    # A switch's parent is the first switch above it that lists it under Switches=.
    parent: dict[str, str] = {}
    for name in order:
        for child in children[name]:
            parent.setdefault(child, name)

    # Only Level=0 switches own hosts; the same host twice keeps its first leaf.
    chains: dict[str, tuple[str, ...]] = {}
    for name in order:
        if levels[name] != 0:
            continue
        chain: list[str] = []
        seen: set[str] = set()
        current: str | None = name
        while current is not None and current not in seen:
            seen.add(current)
            chain.append(current)
            current = parent.get(current)
        for host in nodes[name]:
            chains.setdefault(host, tuple(chain))
    return TopologyFacts(chains)


def says_dragonfly(config_text: str) -> bool:
    """Whether ``TopologyParam`` in ``scontrol show config`` lists ``dragonfly``.

    Slurm tells dragonfly sites to describe the machine as a tree and to set this, so the tree
    alone cannot tell the two apart.
    """
    match = _TOPOLOGY_PARAM.search(config_text)
    if match is None:
        return False
    return "dragonfly" in {value.strip().lower() for value in match.group(1).split(",")}


def facts_from_switch_map(m: dict[str, str]) -> TopologyFacts:
    """Build facts from a preset map of host -> switch label.

    Each chain holds its one label, so hosts with the same label share a leaf and two
    different labels are one switch apart (a common top is implied).
    """
    return TopologyFacts({host: (label,) for host, label in m.items()})


def _chain_distance(a: tuple[str, ...], b: tuple[str, ...]) -> int:
    """Return the first index where two chains agree, or the longer length if none does."""
    for index in range(min(len(a), len(b))):
        if a[index] == b[index]:
            return index
    return max(len(a), len(b))


def _parse_fields(line: str, number: int) -> dict[str, str]:
    """Split one topology line into its ``key=value`` fields."""
    fields: dict[str, str] = {}
    for token in line.split():
        if "=" not in token:
            raise ValueError(f"topology line {number}: expected key=value, got {token!r}")
        key, value = token.split("=", 1)
        fields[key] = value
    return fields
