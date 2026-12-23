"""The synthetic cluster fabrics round-trip through the topology, sinfo and fabric code."""

from __future__ import annotations

import json
import time
from collections import Counter
from dataclasses import dataclass

import pytest

from crab.core.allocation.fabric import (
    Fabric,
    fabric_from_facts,
    fabric_to_json,
    group_counts,
    with_layout_hint,
)
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_facts import NodeFacts, parse_sinfo_facts
from crab.core.allocation.topology import parse_slurm_topology
from fabric_synth import SHAPES, sinfo_text, topology_text


@dataclass(frozen=True)
class Expected:
    """Numbers a shape must produce, written out as literals."""

    levels: int
    groups: dict[int, int]
    sizes: dict[int, dict[int, int]]  # level -> {hosts in a group: how many groups}
    total: int
    profiles: list[tuple[int, int, tuple[str, ...]]]  # (hosts, gpus, partitions)


EXPECTED = {
    "fat1k": Expected(
        levels=2,
        groups={0: 50, 1: 1},
        sizes={0: {20: 50}, 1: {1000: 1}},
        total=1000,
        profiles=[(1000, 0, ("cpu",))],
    ),
    "cells23": Expected(
        levels=3,
        groups={0: 396, 1: 23, 2: 1},
        sizes={0: {10: 360, 18: 36}, 1: {180: 20, 216: 3}, 2: {4248: 1}},
        total=4248,
        profiles=[(3600, 4, ("gpu",)), (648, 0, ("cpu",))],
    ),
    "dfly": Expected(
        levels=3,
        groups={0: 128, 1: 16, 2: 1},
        sizes={0: {16: 128}, 1: {128: 16}, 2: {2048: 1}},
        total=2048,
        profiles=[(2048, 4, ("gpu",))],
    ),
    "huge50k": Expected(
        levels=3,
        groups={0: 5000, 1: 250, 2: 1},
        sizes={0: {10: 5000}, 1: {200: 250}, 2: {50000: 1}},
        total=50000,
        profiles=[(50000, 4, ("gpu",))],
    ),
}


def build(name: str, seed: int = 0) -> tuple[Fabric, NodeFacts]:
    facts = parse_sinfo_facts(sinfo_text(SHAPES[name], seed))
    topology = parse_slurm_topology(topology_text(SHAPES[name]))
    return fabric_from_facts(topology, profiles=facts.profiles), facts


def state_hosts(facts: NodeFacts) -> dict[str, list[str]]:
    return {bucket: expand_hostlist(text) for bucket, text in facts.states.items()}


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_shape_builds_the_expected_tree_profiles_and_states(name):
    expected = EXPECTED[name]
    fabric, facts = build(name)

    assert len(fabric.levels) == expected.levels
    assert group_counts(fabric) == expected.groups
    for level, sizes in expected.sizes.items():
        counted = Counter(group.count for group in fabric.groups if group.level == level)
        assert dict(counted) == sizes
    assert len(expand_hostlist(fabric.hosts)) == expected.total
    assert fabric.unplaced == ""

    got = [
        (len(expand_hostlist(profile.hosts)), profile.gpus, profile.partitions)
        for profile in fabric.profiles
    ]
    assert got == expected.profiles
    for profile in fabric.profiles:
        assert profile.cpus == 32
        assert profile.memory_mb == 512000
        assert profile.source == "sinfo"
        assert (profile.gpu_type, profile.features) == (
            ("a100", ("a100", "gpu")) if profile.gpus else (None, ())
        )

    hosts_by_state = state_hosts(facts)
    assert sum(len(hosts) for hosts in hosts_by_state.values()) == expected.total


def test_lab4_has_no_topology_and_builds_a_flat_fabric():
    shape = SHAPES["lab4"]
    assert topology_text(shape) == ""
    topology = parse_slurm_topology(topology_text(shape))
    assert topology.chains == {}

    facts = parse_sinfo_facts(sinfo_text(shape))
    fabric = fabric_from_facts(None, profiles=facts.profiles)
    assert fabric.source == "flat"
    assert len(fabric.levels) == 1
    assert fabric.hosts == "lab[01-04]"
    assert [(p.gpus, p.partitions) for p in fabric.profiles] == [(0, ("debug",))]
    assert sum(len(hosts) for hosts in state_hosts(facts).values()) == 4


@pytest.mark.parametrize("name", ["fat1k", "cells23", "huge50k"])
def test_about_three_percent_of_the_hosts_are_drained(name):
    fabric, facts = build(name)
    total = EXPECTED[name].total
    drained = len(state_hosts(facts)["drained"])
    assert 0.02 * total <= drained <= 0.04 * total


def test_the_first_cell_of_cells23_is_fully_allocated():
    fabric, facts = build("cells23")
    first = next(group for group in fabric.groups if group.level == 1)
    assert first.count == 180
    allocated = set(state_hosts(facts)["allocated"])
    assert set(expand_hostlist(first.hosts)) <= allocated


@pytest.mark.parametrize("name", ["lab4", "fat1k", "cells23"])
def test_every_host_is_in_exactly_one_state_bucket(name):
    _, facts = build(name)
    hosts_by_state = state_hosts(facts)
    flat = [host for hosts in hosts_by_state.values() for host in hosts]
    all_hosts = [host for profile in facts.profiles for host in expand_hostlist(profile.hosts)]
    assert len(flat) == len(set(flat))
    assert set(flat) == set(all_hosts)


def test_the_same_seed_gives_identical_text():
    for name, shape in SHAPES.items():
        assert sinfo_text(shape, seed=3) == sinfo_text(shape, seed=3)
        assert topology_text(shape) == topology_text(shape), name


def test_another_seed_changes_the_states_but_not_the_tree():
    fabric_a, facts_a = build("cells23", seed=1)
    fabric_b, facts_b = build("cells23", seed=2)
    assert sinfo_text(SHAPES["cells23"], 1) != sinfo_text(SHAPES["cells23"], 2)
    assert facts_a.states != facts_b.states
    assert fabric_a == fabric_b


def test_cells23_fabric_json_stays_small():
    fabric, _ = build("cells23")
    assert len(json.dumps(fabric_to_json(fabric))) < 100_000


def test_huge50k_parses_and_builds_fast():
    topology_source = topology_text(SHAPES["huge50k"])
    sinfo_source = sinfo_text(SHAPES["huge50k"])
    started = time.perf_counter()
    facts = parse_sinfo_facts(sinfo_source)
    topology = parse_slurm_topology(topology_source)
    fabric = fabric_from_facts(topology, profiles=facts.profiles)
    elapsed = time.perf_counter() - started
    assert len(topology.chains) == 50000
    assert group_counts(fabric) == {0: 5000, 1: 250, 2: 1}
    assert elapsed < 5.0, f"took {elapsed:.2f}s"


def test_dfly_with_its_hint_joins_the_groups_all_to_all():
    shape = SHAPES["dfly"]
    fabric, _ = build("dfly")
    assert fabric.layout_hint == "tree"
    hinted = with_layout_hint(fabric, shape.hint)
    assert hinted.layout_hint == "dragonfly"
    (join,) = hinted.joins
    assert (join.start.set, join.scope, join.level, join.pattern) == (
        "groups",
        "across",
        1,
        "every",
    )
    assert join.links is None and hinted.links == ()


def test_torus_has_no_switch_tree_and_its_dims_hold_every_host():
    shape = SHAPES["torus"]
    assert topology_text(shape) == ""
    facts = parse_sinfo_facts(sinfo_text(shape))
    fabric = fabric_from_facts(None, profiles=facts.profiles)
    assert fabric.source == "flat"
    assert len(expand_hostlist(fabric.hosts)) == 256 == 8 * 8 * 4
    assert [(p.gpus, p.partitions) for p in fabric.profiles] == [(0, ("cpu",))]

    torus = with_layout_hint(fabric, shape.hint, shape.dims)
    assert torus.layout_hint == "torus"
    assert torus.coords is not None
    assert torus.coords.dims == (8, 8, 4)
    assert len(torus.coords.at) == 256
    assert dict(torus.coords.at)["tor001"] == (0, 0, 0)
    assert dict(torus.coords.at)["tor256"] == (7, 7, 3)
