import pytest

from crab.core.allocation.topology import (
    facts_from_switch_map,
    parse_slurm_topology,
)

# Two cells, three leaves each, four hosts per leaf, and one top switch.
TOPOLOGY = """\
SwitchName=top Level=2 LinkSpeed=1 Nodes= Switches=cell-a,cell-b
SwitchName=cell-a Level=1 LinkSpeed=1 Nodes= Switches=leaf-a1,leaf-a2,leaf-a3
SwitchName=cell-b Level=1 LinkSpeed=1 Nodes= Switches=leaf-b1,leaf-b2,leaf-b3
SwitchName=leaf-a1 Level=0 LinkSpeed=1 Nodes=node[001-004]
SwitchName=leaf-a2 Level=0 LinkSpeed=1 Nodes=node[005-008]
SwitchName=leaf-a3 Level=0 LinkSpeed=1 Nodes=node[009-012]
SwitchName=leaf-b1 Level=0 LinkSpeed=1 Nodes=node[013-016]
SwitchName=leaf-b2 Level=0 LinkSpeed=1 Nodes=node[017-020]
SwitchName=leaf-b3 Level=0 LinkSpeed=1 Nodes=node[021-024]
"""


def test_parse_builds_leaf_first_chains():
    facts = parse_slurm_topology(TOPOLOGY)
    assert facts.chains["node001"] == ("leaf-a1", "cell-a", "top")
    assert facts.chains["node013"] == ("leaf-b1", "cell-b", "top")
    assert len(facts.chains) == 24


def test_leaf_returns_the_leaf_or_none():
    facts = parse_slurm_topology(TOPOLOGY)
    assert facts.leaf("node005") == "leaf-a2"
    assert facts.leaf("node999") is None


def test_distance_counts_switches_from_the_leaf():
    facts = parse_slurm_topology(TOPOLOGY)
    assert facts.distance("node001", "node002") == 0
    assert facts.distance("node001", "node005") == 1
    assert facts.distance("node001", "node013") == 2
    assert facts.distance("node001", "node001") == 0


def test_distance_rejects_unknown_hosts():
    facts = parse_slurm_topology(TOPOLOGY)
    with pytest.raises(KeyError):
        facts.distance("node001", "node999")
    with pytest.raises(KeyError):
        parse_slurm_topology(TOPOLOGY).distance("node999", "node001")


def test_max_distance_is_the_fabric_widest_gap():
    facts = parse_slurm_topology(TOPOLOGY)
    assert facts.max_distance() == 2


def test_hosts_on_non_leaf_switches_are_ignored():
    text = """\
SwitchName=top Level=1 LinkSpeed=1 Nodes=node999 Switches=leaf-x
SwitchName=leaf-x Level=0 LinkSpeed=1 Nodes=node001,node002
"""
    facts = parse_slurm_topology(text)
    assert "node999" not in facts.chains
    assert facts.chains["node001"] == ("leaf-x", "top")


def test_empty_topology_has_no_hosts():
    facts = parse_slurm_topology("")
    assert facts.chains == {}
    assert facts.max_distance() == 0


@pytest.mark.parametrize(
    "text",
    [
        "SwitchName=top Level=one\n",
        "SwitchName=top\n",
        "Level=0 Nodes=node001\n",
        "SwitchName=top Level=0 broken-token\n",
        "SwitchName=top Level=0\nSwitchName=top Level=0\n",
    ],
)
def test_parse_rejects_bad_lines(text):
    with pytest.raises(ValueError):
        parse_slurm_topology(text)


def test_switch_map_puts_each_host_on_its_label():
    facts = facts_from_switch_map({"n1": "p1", "n2": "p2", "n3": "p2"})
    assert facts.chains == {"n1": ("p1",), "n2": ("p2",), "n3": ("p2",)}
    assert facts.leaf("n3") == "p2"
    assert facts.distance("n2", "n3") == 0
    assert facts.distance("n1", "n2") == 1
    assert facts.max_distance() == 1


def test_empty_switch_map():
    facts = facts_from_switch_map({})
    assert facts.chains == {}
    assert facts.leaf("n1") is None


def test_parse_scales_to_four_hundred_leaves():
    leaves = [f"leaf-{index:03d}" for index in range(400)]
    lines = ["SwitchName=top Level=1 LinkSpeed=1 Nodes= Switches=" + ",".join(leaves)]
    for index, leaf in enumerate(leaves):
        first = index * 10 + 1
        nodes = f"node[{first:04d}-{first + 9:04d}]"
        lines.append(f"SwitchName={leaf} Level=0 LinkSpeed=1 Nodes={nodes}")
    facts = parse_slurm_topology("\n".join(lines))
    assert len(facts.chains) == 4000
    assert facts.leaf("node0001") == "leaf-000"
    assert facts.leaf("node4000") == "leaf-399"
    assert facts.max_distance() == 1
