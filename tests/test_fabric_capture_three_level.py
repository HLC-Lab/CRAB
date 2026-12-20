"""The real three-level topology capture (tests/fixtures/fabric/README.md) through the parsers.

The capture is a production GPU system whose Slurm hides node details (`PrivateData=nodes`):
161 leaves, 10 level-1 switches and one top switch, `core`. The 12-host leaf (login and data
hosts) hangs directly under `core` and skips level 1, so `core` sits at two chain positions.
The counts below are the ones `crab fabric --json` answered on that system, except where a test
says otherwise.
"""

from collections import Counter
from pathlib import Path

from crab.core.allocation.fabric import (
    Fabric,
    fabric_from_facts,
    fabric_from_json,
    fabric_to_json,
    group_counts,
)
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.topology import TopologyFacts, parse_slurm_topology

CAPTURE = Path(__file__).parent / "fixtures" / "fabric" / "three_level_161_leaves_topology.txt"
HOSTS = 7612
LOGIN_LEAF = "sw161"


def facts() -> TopologyFacts:
    return parse_slurm_topology(CAPTURE.read_text())


def fabric() -> Fabric:
    return fabric_from_facts(facts())


def test_the_capture_parses_to_161_leaves_and_7612_hosts():
    f = facts()
    assert len(f.chains) == HOSTS
    assert len({chain[0] for chain in f.chains.values()}) == 161
    assert Counter(len(chain) for chain in f.chains.values()) == {3: 7600, 2: 12}
    assert {chain[-1] for chain in f.chains.values()} == {"core"}


def test_the_capture_has_three_named_levels():
    assert [level.name for level in fabric().levels] == ["leaf", "level1", "level2"]


def test_leaves_have_the_captured_sizes():
    leaves = [g for g in fabric().groups if g.level == 0]
    assert Counter(g.count for g in leaves) == {72: 90, 16: 70, 12: 1}
    assert sum(g.count for g in leaves) == HOSTS


def test_the_top_switch_is_the_single_level_two_group_over_every_host():
    f = fabric()
    tops = [g for g in f.groups if g.level == 2]
    assert [(g.id, g.parent, g.count) for g in tops] == [("core", None, HOSTS)]
    assert len(expand_hostlist(f.hosts)) == HOSTS
    assert f.unplaced == ""


def test_level_one_holds_ten_switches_all_under_the_top():
    middle = [g for g in fabric().groups if g.level == 1]
    assert len(middle) == 10
    assert Counter(g.count for g in middle) == {2160: 3, 160: 7}
    assert {g.parent for g in middle} == {"core"}


def test_the_group_counts_per_level():
    assert group_counts(fabric()) == {0: 161, 1: 10, 2: 1}


def test_the_login_leaf_hangs_directly_under_the_top_switch():
    by_id = {g.id: g for g in fabric().groups}
    login = by_id[LOGIN_LEAF]
    assert (login.level, login.parent, login.count) == (0, "core", 12)


def test_a_group_never_has_a_parent_on_its_own_level_or_below():
    by_id = {g.id: g for g in fabric().groups}
    for g in by_id.values():
        if g.parent is not None:
            assert by_id[g.parent].level > g.level, g.id


def test_the_uneven_depth_is_normal_and_adds_no_note():
    assert not any("appears at levels" in note for note in fabric().notes)


def test_the_capture_fabric_round_trips_through_json():
    f = fabric()
    assert fabric_from_json(fabric_to_json(f)) == f
