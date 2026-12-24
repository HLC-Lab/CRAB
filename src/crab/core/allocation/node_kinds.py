"""The hardware kinds of a cluster (by probe profile key), and which of them were measured.

Pure but for reading the probe cache: the `sinfo` texts are passed in. A kind is every node with
the same CPUs, memory, GRES and features (`node_detail.profile_key`); a saved probe of one node
of a kind stands for all of them.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass

from crab.core.allocation.hostlist import expand_hostlist, natural_key
from crab.core.allocation.node_detail import CachedProbe, hardware_part, profile_key
from crab.core.allocation.node_facts import SINFO_FIELDS, parse_sinfo_facts, state_bucket


@dataclass(frozen=True)
class NodeKind:
    """Every node with one profile key; `hosts` in natural order, `states` per host."""

    key: str
    cpus: int | None
    memory_mb: int | None
    gres: str
    gpus: int
    gpu_type: str | None
    features: tuple[str, ...]
    hosts: tuple[str, ...]
    states: dict[str, str]
    partitions: dict[str, frozenset[str]]

    @property
    def id(self) -> str:
        """A short name for the kind, the same for the same key (for `--kind`)."""
        return hashlib.sha256(self.key.encode("utf-8")).hexdigest()[:8]


def kinds_from_sinfo(text: str) -> list[NodeKind]:
    """The kinds of the nodes in `sinfo -o %N|%f|%G|%c|%m|%P|%T` output, grouped (`-e`) or per
    node (`-N`), in the natural order of their first node. A node on several lines keeps the
    hardware and state of its first one; unreadable lines are skipped.
    """
    keys: dict[str, str] = {}
    states: dict[str, str] = {}
    partitions: dict[str, set[str]] = {}
    hardware: dict[str, tuple[int | None, int | None, str, int, str | None, tuple[str, ...]]] = {}
    for line in text.splitlines():
        fields = line.split("|")
        if len(fields) < SINFO_FIELDS:
            continue
        try:
            hosts = expand_hostlist(fields[0].strip())
        except ValueError:
            continue
        profiles = parse_sinfo_facts(line).profiles
        if not profiles:
            continue
        facts, gres = profiles[0], fields[2].strip()
        key = profile_key(facts.cpus, facts.memory_mb, gres, facts.features)
        hardware.setdefault(
            key,
            (facts.cpus, facts.memory_mb, gres, facts.gpus, facts.gpu_type, facts.features),
        )
        for host in hosts:
            if host not in keys:
                keys[host] = key
                states[host] = state_bucket(fields[6])
            for name in facts.partitions:
                partitions.setdefault(name, set()).add(host)
    members: dict[str, list[str]] = {}
    for host in sorted(keys, key=natural_key):
        members.setdefault(keys[host], []).append(host)
    kinds: list[NodeKind] = []
    for key, hosts_of in members.items():
        cpus, memory_mb, gres, gpus, gpu_type, features = hardware[key]
        here = set(hosts_of)
        kinds.append(
            NodeKind(
                key,
                cpus,
                memory_mb,
                gres,
                gpus,
                gpu_type,
                features,
                tuple(hosts_of),
                {host: states[host] for host in hosts_of},
                {
                    name: frozenset(names & here)
                    for name, names in sorted(partitions.items())
                    if names & here
                },
            )
        )
    return kinds


@dataclass(frozen=True)
class Measurement:
    """The saved probe that describes a kind; `other_features` when it is of the same CPUs,
    memory and GRES but other features."""

    probe: CachedProbe
    other_features: bool


def measurement_for(kind: NodeKind, probes: Sequence[CachedProbe]) -> Measurement | None:
    """The newest probe (`probes` is newest first) of the kind: of the same key, else of one of
    its nodes saved without a key, else of the same CPUs, memory and GRES."""
    for entry in probes:
        if entry.profile_key == kind.key:
            return Measurement(entry, False)
    for entry in probes:
        if entry.profile_key is None and entry.host in kind.hosts:
            return Measurement(entry, False)
    hardware = hardware_part(kind.key)
    for entry in probes:
        if hardware is not None and entry.profile_key is not None:
            if hardware_part(entry.profile_key) == hardware:
                return Measurement(entry, True)
    return None
