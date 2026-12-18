import pytest

from crab.core.allocation.layout import (
    Group,
    Layout,
    SwitchRule,
    check,
    group_counts,
    parse_layout,
    resolve,
    uses_switch_facts,
)
from crab.core.allocation.topology import (
    TopologyFacts,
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

CANDIDATES = [f"node{index:03d}" for index in range(1, 25)]
PRESET = facts_from_switch_map({"n1": "p1", "n2": "p2", "n3": "p2"})


def _lab_layout(distance: str = "near") -> Layout:
    return parse_layout(
        {
            "groups": {
                "A": {"nodes": 1, "switch": "switch1"},
                "B": {"nodes": 1, "switch": "switch2"},
                "C": {"nodes": 1, "switch": "switch2"},
            },
            "switches": {"switch2": {"from": "switch1", "distance": distance}},
        },
        "test",
    )


def test_parse_layout_defaults_and_shapes():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 2, "hosts": ["n1", "n2"], "switch": "switch1"},
                "B": {"share": 50.0, "switch": "switch2"},
            },
            "switches": {"switch2": {"from": "switch1", "distance": "near"}},
        },
        "test",
    )
    assert layout.groups["A"] == Group(
        "A", nodes=2, share=None, switch="switch1", hosts=("n1", "n2")
    )
    assert layout.groups["B"].share == 50.0
    assert layout.switches["switch2"] == SwitchRule(from_label="switch1", distance="near")
    assert layout.order == "linear"
    assert layout.seed is None
    assert layout.strict is True


def test_parse_layout_reads_order_seed_and_strict():
    layout = parse_layout(
        {
            "groups": {"A": {"nodes": 1}},
            "order": "random",
            "seed": 42,
            "strict": False,
        },
        "test",
    )
    assert layout.order == "random"
    assert layout.seed == 42
    assert layout.strict is False


@pytest.mark.parametrize(
    ("raw", "path"),
    [
        ({"groups": {"A": {"nodes": 1}}, "bogus": 1}, "layout.bogus"),
        ({"groups": {"A": {"nodes": 1, "share": 50}}}, "layout.groups.A"),
        ({"groups": {"A": {}}}, "layout.groups.A"),
        ({"groups": {"A": {"nodes": 0}}}, "layout.groups.A.nodes"),
        ({"groups": {"A": {"nodes": True}}}, "layout.groups.A.nodes"),
        ({"groups": {"A": {"share": 0}}}, "layout.groups.A.share"),
        ({"groups": {"A": {"share": 100.1}}}, "layout.groups.A.share"),
        ({"groups": {"A": {"nodes": 2, "hosts": ["n1"]}}}, "layout.groups.A.hosts"),
        ({"groups": {"A": {"share": 50, "hosts": ["n1"]}}}, "layout.groups.A.hosts"),
        ({"groups": {"A": {"nodes": 1, "hosts": ["n1", "n1"]}}}, "layout.groups.A.hosts"),
        ({"groups": {"A": {"nodes": 1, "hosts": [""]}}}, "layout.groups.A.hosts"),
        ({"groups": {"A": {"nodes": 1, "bogus": 2}}}, "layout.groups.A.bogus"),
        ({"groups": {"A": {"nodes": 1, "switch": ""}}}, "layout.groups.A.switch"),
        ({"groups": {}, "order": "linear"}, "layout.groups"),
        ({"order": "linear"}, "layout.groups"),
        ({"groups": {"A": {"nodes": 1}}, "order": "zigzag"}, "layout.order"),
        ({"groups": {"A": {"nodes": 1}}, "seed": 3}, "layout.seed"),
        (
            {"groups": {"A": {"nodes": 1}}, "order": "random", "seed": "abc"},
            "layout.seed",
        ),
        (
            {"groups": {"A": {"nodes": 1}}, "order": "random", "seed": True},
            "layout.seed",
        ),
        ({"groups": {"A": {"nodes": 1}}, "strict": "yes"}, "layout.strict"),
        (
            {
                "groups": {"A": {"nodes": 1, "switch": "s1"}},
                "switches": {"s2": {"from": "s1", "distance": "near"}},
            },
            "layout.switches.s2",
        ),
        (
            {
                "groups": {"A": {"nodes": 1, "switch": "s1"}},
                "switches": {"s1": {"from": "s2", "distance": "near"}},
            },
            "layout.switches.s1.from",
        ),
        (
            {
                "groups": {"A": {"nodes": 1, "switch": "s1"}},
                "switches": {"s1": {"from": "s1", "distance": "near"}},
            },
            "layout.switches.s1.from",
        ),
        (
            {
                "groups": {"A": {"nodes": 1, "switch": "s1"}},
                "switches": {"s1": {"from": "s2", "distance": "mid"}},
            },
            "layout.switches.s1.distance",
        ),
        (
            {
                "groups": {"A": {"nodes": 1, "switch": "s1"}},
                "switches": {"s1": {"from": "s2", "distance": "near", "extra": 1}},
            },
            "layout.switches.s1.extra",
        ),
        ({"groups": {"A": {"nodes": 1}}, "switches": {"s1": 3}}, "layout.switches.s1"),
    ],
)
def test_parse_layout_errors_name_where_and_key(raw, path):
    with pytest.raises(ValueError) as excinfo:
        parse_layout(raw, "test.json")
    message = str(excinfo.value)
    assert "test.json" in message
    assert path in message


def test_parse_layout_rejects_a_non_object():
    with pytest.raises(ValueError, match="test.json"):
        parse_layout([], "test.json")


def test_group_counts_all_node_groups():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 3}}},
        "test",
    )
    assert group_counts(layout, None) == {"A": 2, "B": 3}
    assert group_counts(layout, 5) == {"A": 2, "B": 3}
    with pytest.raises(ValueError, match="numnodes"):
        group_counts(layout, 4)


def test_group_counts_mixes_fixed_nodes_and_shares():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"share": 50}, "C": {"share": 50}}},
        "test",
    )
    assert group_counts(layout, 10) == {"A": 2, "B": 4, "C": 4}


def test_group_counts_share_uses_largest_remainder():
    layout = parse_layout(
        {"groups": {"A": {"share": 33.3}, "B": {"share": 33.3}, "C": {"share": 33.4}}},
        "test",
    )
    assert group_counts(layout, 10) == {"A": 3, "B": 3, "C": 4}


def test_group_counts_share_needs_numnodes():
    layout = parse_layout({"groups": {"A": {"share": 50}}}, "test")
    with pytest.raises(ValueError, match="numnodes"):
        group_counts(layout, None)


def test_group_counts_refuses_a_zero_node_share():
    layout = parse_layout(
        {"groups": {"A": {"share": 10}, "B": {"share": 10}}},
        "test",
    )
    with pytest.raises(ValueError, match="gives no node"):
        group_counts(layout, 2)


def test_group_counts_refuses_fixed_groups_that_do_not_fit():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 5}, "B": {"share": 50}}},
        "test",
    )
    with pytest.raises(ValueError, match="leave"):
        group_counts(layout, 5)


def test_lab_case_on_the_preset_map_gives_a_its_own_leaf():
    layout = _lab_layout()
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], PRESET)
    assert result.met is True
    assert result.reasons == []
    assert result.groups["A"] == ["n1"]
    assert result.groups["B"] == ["n2"]
    assert result.groups["C"] == ["n3"]
    assert PRESET.leaf(result.groups["B"][0]) == "p2"
    assert PRESET.leaf(result.groups["C"][0]) == "p2"


def test_near_puts_the_lab_groups_in_one_cell():
    layout = _lab_layout("near")
    facts = parse_slurm_topology(TOPOLOGY)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is True
    assert result.reasons == []
    a, b, c = (result.groups[name][0] for name in "ABC")
    assert facts.distance(b, c) == 0
    assert facts.distance(a, b) == 1
    assert facts.chains[a][1] == facts.chains[b][1] == "cell-a"


def test_far_puts_one_label_in_the_other_cell():
    layout = _lab_layout("far")
    facts = parse_slurm_topology(TOPOLOGY)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is True
    a, b, c = (result.groups[name][0] for name in "ABC")
    assert facts.distance(b, c) == 0
    assert facts.distance(a, b) == facts.max_distance() == 2
    assert facts.chains[a][1] != facts.chains[b][1]


def test_far_is_unmet_on_the_preset_map():
    layout = _lab_layout("far")
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], PRESET)
    assert result.met is False
    assert any("far" in reason for reason in result.reasons)
    assert sum(len(hosts) for hosts in result.groups.values()) == 3


def test_not_enough_hosts_on_any_leaf():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 1, "switch": "switch1"},
                "B": {"nodes": 3, "switch": "switch2"},
            },
            "switches": {"switch2": {"from": "switch1", "distance": "near"}},
        },
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], PRESET)
    assert result.met is False
    assert "no leaf switch has 3 free hosts for label switch2" in result.reasons


def test_labels_without_facts_are_refused():
    layout = _lab_layout()
    with pytest.raises(ValueError, match="switch labels and within need switch facts"):
        resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], None)


def test_no_labels_linear_order():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 2}}},
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3", "n4"], None)
    assert result.groups == {"A": ["n1", "n2"], "B": ["n3", "n4"]}
    assert result.met is True
    assert result.seed is None


def test_no_labels_interleaved_order():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 2}}, "order": "interleaved"},
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3", "n4"], None)
    assert result.groups == {"A": ["n1", "n3"], "B": ["n2", "n4"]}
    assert result.met is True


def test_no_labels_random_order_is_reproducible():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 2}}, "order": "random", "seed": 42},
        "test",
    )
    candidates = ["n1", "n2", "n3", "n4"]
    first = resolve(layout, group_counts(layout, None), candidates, None)
    second = resolve(layout, group_counts(layout, None), candidates, None)
    assert first.groups == second.groups
    assert first.seed == 42
    assert sorted(first.groups["A"] + first.groups["B"]) == candidates
    assert candidates == ["n1", "n2", "n3", "n4"]


def test_random_order_without_a_seed_draws_one():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 2}}, "order": "random"},
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3", "n4"], None)
    assert isinstance(result.seed, int)
    assert sorted(result.groups["A"] + result.groups["B"]) == ["n1", "n2", "n3", "n4"]


def test_literal_hosts_keep_their_order_and_reserve_the_host():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 2, "hosts": ["n3", "n1"]},
                "B": {"nodes": 1},
            }
        },
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], None)
    assert result.met is True
    assert result.groups["A"] == ["n3", "n1"]
    assert result.groups["B"] == ["n2"]


def test_literal_host_missing_from_the_job_is_reported():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2, "hosts": ["n3", "n1"]}}},
        "test",
    )
    result = resolve(layout, group_counts(layout, None), ["n1", "n2"], None)
    assert result.met is False
    assert any("n3" in reason for reason in result.reasons)
    assert result.groups["A"] == ["n1"]


def test_unlabelled_groups_take_the_hosts_nearest_the_labels():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 1, "switch": "switch1"},
                "B": {"nodes": 2},
            }
        },
        "test",
    )
    facts = parse_slurm_topology(TOPOLOGY)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is True
    assert result.groups["A"] == ["node001"]
    assert result.groups["B"] == ["node002", "node003"]


def test_check_accepts_a_good_placement():
    layout = _lab_layout("near")
    facts = parse_slurm_topology(TOPOLOGY)
    result = check(
        layout,
        {"A": ["node005"], "B": ["node001"], "C": ["node002"]},
        facts,
    )
    assert result.met is True
    assert result.reasons == []
    assert result.achieved["groups"]["A"] == [
        {"host": "node005", "switch": "leaf-a2", "above": "cell-a"}
    ]
    assert result.achieved["distances"] == {"switch2~switch1": 1}


def test_check_flags_a_wrong_distance():
    layout = _lab_layout("far")
    facts = parse_slurm_topology(TOPOLOGY)
    result = check(
        layout,
        {"A": ["node005"], "B": ["node001"], "C": ["node002"]},
        facts,
    )
    assert result.met is False
    assert any("expected far" in reason for reason in result.reasons)
    assert result.achieved["distances"]["switch2~switch1"] == 1


def test_check_flags_a_label_split_over_two_leaves():
    layout = _lab_layout("near")
    facts = parse_slurm_topology(TOPOLOGY)
    result = check(
        layout,
        {"A": ["node009"], "B": ["node001"], "C": ["node005"]},
        facts,
    )
    assert result.met is False
    assert any("label switch2 is on 2 leaf switches" in reason for reason in result.reasons)


def test_check_flags_wrong_node_counts():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2}, "B": {"nodes": 3}}, "strict": True},
        "test",
    )
    result = check(layout, {"A": ["n1"], "B": ["n2", "n3"]}, None)
    assert result.met is False
    assert result.achieved["groups"]["A"] == [{"host": "n1", "switch": None, "above": None}]


def test_check_compares_literal_hosts_regardless_of_order():
    layout = parse_layout(
        {"groups": {"A": {"nodes": 2, "hosts": ["n2", "n1"]}}},
        "test",
    )
    assert check(layout, {"A": ["n1", "n2"]}, None).met is True
    assert check(layout, {"A": ["n1"]}, None).met is False


def test_check_accepts_a_far_placement():
    layout = _lab_layout("far")
    facts = parse_slurm_topology(TOPOLOGY)
    result = check(
        layout,
        {"A": ["node013"], "B": ["node001"], "C": ["node002"]},
        facts,
    )
    assert result.met is True
    assert result.achieved["groups"]["A"][0]["above"] == "cell-b"
    assert result.achieved["distances"] == {"switch2~switch1": 2}


def test_different_labels_cannot_share_the_only_populated_leaf():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 1, "switch": "switch1"},
                "B": {"nodes": 1, "switch": "switch2"},
            }
        },
        "test",
    )
    facts = facts_from_switch_map({"n1": "p1", "n2": "p1"})
    result = resolve(layout, group_counts(layout, None), ["n1", "n2"], facts)
    assert result.met is False
    assert any("need different leaf switches" in reason for reason in result.reasons)


def test_conflicting_distance_rules_are_unmet():
    layout = parse_layout(
        {
            "groups": {
                "A": {"nodes": 1, "switch": "switch1"},
                "B": {"nodes": 1, "switch": "switch2"},
            },
            "switches": {
                "switch2": {"from": "switch1", "distance": "near"},
                "switch1": {"from": "switch2", "distance": "far"},
            },
        },
        "test",
    )
    facts = parse_slurm_topology(TOPOLOGY)
    result = resolve(layout, group_counts(layout, None), CANDIDATES[:8], facts)
    assert result.met is False
    assert result.reasons


# -- within: a group that stays under one switch one level above the leaves ----------------------


def _within_layout(*sizes: int, **extra) -> Layout:
    groups = {f"W{index}": {"nodes": size, "within": "near"} for index, size in enumerate(sizes)}
    return parse_layout({"groups": groups, **extra}, "test")


def _cells(facts: TopologyFacts, hosts: list[str]) -> set[str]:
    return {facts.chains[host][1] for host in hosts}


def _leaves(facts: TopologyFacts, hosts: list[str]) -> list[str]:
    return list(dict.fromkeys(facts.chains[host][0] for host in hosts))


def test_parse_layout_reads_within_near():
    layout = parse_layout({"groups": {"A": {"nodes": 6, "within": "near"}, "B": {"nodes": 1}}}, "t")
    assert layout.groups["A"].within == "near"
    assert layout.groups["B"].within is None


@pytest.mark.parametrize("value", ["far", "", "NEAR", 1, True, None])
def test_parse_layout_refuses_any_within_value_but_near(value):
    with pytest.raises(ValueError, match=r"layout\.groups\.A\.within: must be near"):
        parse_layout({"groups": {"A": {"nodes": 2, "within": value}}}, "test.json")


def test_parse_layout_refuses_within_with_switch():
    with pytest.raises(ValueError, match=r"groups\.A\.within: cannot be combined with switch"):
        parse_layout({"groups": {"A": {"nodes": 2, "within": "near", "switch": "s1"}}}, "t")


def test_parse_layout_refuses_within_with_hosts():
    with pytest.raises(ValueError, match=r"groups\.A\.within: cannot be combined with hosts"):
        parse_layout({"groups": {"A": {"nodes": 2, "within": "near", "hosts": ["n1", "n2"]}}}, "t")


def test_parse_layout_refuses_within_in_an_experiment_layout():
    raw = {"groups": {"A": {"nodes": 2, "within": "near"}}}
    with pytest.raises(ValueError, match="only allowed in global_options"):
        parse_layout(raw, "test", experiment=True)
    assert parse_layout(raw, "test").groups["A"].within == "near"


def test_uses_switch_facts_is_true_for_labels_and_within():
    assert uses_switch_facts(_within_layout(4)) is True
    assert uses_switch_facts(_lab_layout()) is True
    assert uses_switch_facts(parse_layout({"groups": {"A": {"nodes": 1}}}, "t")) is False


def test_within_group_lands_in_one_cell_across_whole_leaves():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(6)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    hosts = result.groups["W0"]
    assert result.met is True
    assert result.reasons == []
    assert hosts == [f"node{number:03d}" for number in range(1, 7)]
    assert _cells(facts, hosts) == {"cell-a"}
    assert _leaves(facts, hosts) == ["leaf-a1", "leaf-a2"]


def test_within_group_takes_a_whole_cell():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(12)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is True
    assert result.groups["W0"] == CANDIDATES[:12]


def test_within_group_skips_a_cell_that_is_too_small():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(8)
    candidates = CANDIDATES[6:]  # node007-node024: cell-a keeps 6 hosts, cell-b all 12
    result = resolve(layout, group_counts(layout, None), candidates, facts)
    assert result.met is True
    assert _cells(facts, result.groups["W0"]) == {"cell-b"}
    assert _leaves(facts, result.groups["W0"]) == ["leaf-b1", "leaf-b2"]


def test_within_group_larger_than_any_cell_is_unmet_but_still_filled():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(13)
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is False
    assert (
        "group W0: no switch one level above the leaves has 13 free hosts (within near)"
        in result.reasons
    )
    assert any("group W0 spans 2 switches" in reason for reason in result.reasons)
    assert len(result.groups["W0"]) == 13
    assert result.groups["W0"][:12] == CANDIDATES[:12]  # the largest cell first, then the nearest


def test_two_within_groups_may_share_a_cell_or_not():
    facts = parse_slurm_topology(TOPOLOGY)
    small = _within_layout(6, 6)
    shared = resolve(small, group_counts(small, None), CANDIDATES, facts)
    assert shared.met is True
    assert _cells(facts, shared.groups["W0"]) == _cells(facts, shared.groups["W1"]) == {"cell-a"}
    assert not set(shared.groups["W0"]) & set(shared.groups["W1"])

    big = _within_layout(12, 12)
    apart = resolve(big, group_counts(big, None), CANDIDATES, facts)
    assert apart.met is True
    assert _cells(facts, apart.groups["W0"]) == {"cell-a"}
    assert _cells(facts, apart.groups["W1"]) == {"cell-b"}


def test_within_group_prefers_the_cell_of_a_labelled_group():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = parse_layout(
        {
            "groups": {
                "L": {"nodes": 4, "switch": "s1"},
                "W": {"nodes": 2, "within": "near"},
            }
        },
        "test",
    )
    candidates = CANDIDATES[10:]  # cell-a keeps node011-012 on one leaf, cell-b is whole
    result = resolve(layout, group_counts(layout, None), candidates, facts)
    assert result.groups["L"] == ["node013", "node014", "node015", "node016"]
    assert result.groups["W"] == ["node017", "node018"]
    assert result.met is True


def test_plain_groups_take_what_the_within_groups_leave():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = parse_layout({"groups": {"P": {"nodes": 2}, "W": {"nodes": 4, "within": "near"}}}, "t")
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.groups["W"] == ["node001", "node002", "node003", "node004"]
    assert result.groups["P"] == ["node005", "node006"]
    assert result.met is True


def test_within_groups_join_the_fallback_when_labels_cannot_be_placed():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = parse_layout(
        {
            "groups": {
                "L": {"nodes": 5, "switch": "s1"},
                "W": {"nodes": 2, "within": "near"},
            }
        },
        "test",
    )
    result = resolve(layout, group_counts(layout, None), CANDIDATES, facts)
    assert result.met is False
    assert "no leaf switch has 5 free hosts for label s1" in result.reasons
    assert len(result.groups["L"]) == 5
    assert len(result.groups["W"]) == 2


def test_within_without_facts_is_refused():
    layout = _within_layout(2)
    with pytest.raises(ValueError, match="switch labels and within need switch facts"):
        resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], None)


def test_within_is_met_on_a_two_level_fabric():
    facts = TopologyFacts(
        {f"node{number:03d}": (f"leaf-{(number - 1) // 4}", "top") for number in range(1, 13)}
    )
    layout = _within_layout(10)
    candidates = list(facts.chains)
    result = resolve(layout, group_counts(layout, None), candidates, facts)
    assert result.met is True
    assert result.groups["W0"] == candidates[:10]
    assert check(layout, result.groups, facts).met is True


def test_within_is_met_on_the_preset_map():
    layout = _within_layout(3)
    result = resolve(layout, group_counts(layout, None), ["n1", "n2", "n3"], PRESET)
    assert result.met is True
    assert result.groups["W0"] == ["n1", "n2", "n3"]
    assert check(layout, result.groups, PRESET).met is True


def test_check_flags_a_within_group_spanning_two_cells():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(2)
    result = check(layout, {"W0": ["node001", "node013"]}, facts)
    assert result.met is False
    assert result.reasons == [
        "group W0 spans 2 switches one level above the leaves (cell-a, cell-b), "
        "expected one (within near)"
    ]


def test_check_accepts_a_within_group_in_one_cell():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(3)
    result = check(layout, {"W0": ["node001", "node005", "node009"]}, facts)
    assert result.met is True
    assert result.reasons == []


def test_check_flags_a_within_host_outside_the_facts():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(2)
    result = check(layout, {"W0": ["node001", "ghost"]}, facts)
    assert result.met is False
    assert "group W0: host ghost is not in the switch facts" in result.reasons


def test_check_needs_facts_for_a_within_group():
    layout = _within_layout(2)
    result = check(layout, {"W0": ["n1", "n2"]}, None)
    assert result.met is False
    assert any("switch labels and within need switch facts" in r for r in result.reasons)


def test_placement_checks_drop_within_before_resolving():
    from crab.core.execution.placement_checks import _without_labels, layout_placement

    raw = {
        "groups": {"A": {"nodes": 2, "within": "near"}, "B": {"nodes": 2, "switch": "s1"}},
        "switches": {},
    }
    stripped = _without_labels(raw)
    assert stripped["groups"] == {"A": {"nodes": 2}, "B": {"nodes": 2}}
    assert "switches" not in stripped

    placement = layout_placement({"numnodes": 4, "layout": raw}, ["n1", "n2", "n3", "n4"])
    assert placement == {"A": ["n1", "n2"], "B": ["n3", "n4"]}


def _x_y_facts() -> TopologyFacts:
    """Cell X holds x1-x3 (two leaves), cell Y holds y1-y2."""
    return TopologyFacts(
        {
            "x1": ("lx1", "X", "top"),
            "x2": ("lx1", "X", "top"),
            "x3": ("lx2", "X", "top"),
            "y1": ("ly1", "Y", "top"),
            "y2": ("ly1", "Y", "top"),
        }
    )


@pytest.mark.parametrize(
    "candidate_order", [["x1", "x2", "x3", "y1", "y2"], ["y1", "y2", "x1", "x2", "x3"]]
)
@pytest.mark.parametrize("a_first", [True, False])
def test_within_groups_are_met_whatever_the_candidate_and_layout_order(candidate_order, a_first):
    facts = _x_y_facts()
    sizes = {"A": 2, "B": 3}
    names = ["A", "B"] if a_first else ["B", "A"]
    layout = parse_layout(
        {"groups": {name: {"nodes": sizes[name], "within": "near"} for name in names}}, "test"
    )
    result = resolve(layout, group_counts(layout, None), candidate_order, facts)
    assert result.met is True
    assert result.reasons == []
    assert sorted(result.groups["B"]) == ["x1", "x2", "x3"]
    assert sorted(result.groups["A"]) == ["y1", "y2"]


def test_two_within_groups_fit_only_by_sharing_one_cell():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(3, 2)
    candidates = [*CANDIDATES[7:12], "node024"]  # cell-a keeps 5 hosts, cell-b one
    result = resolve(layout, group_counts(layout, None), candidates, facts)
    assert result.met is True
    assert _cells(facts, result.groups["W0"]) == _cells(facts, result.groups["W1"]) == {"cell-a"}
    assert not set(result.groups["W0"]) & set(result.groups["W1"])
    assert result.groups["W0"] == CANDIDATES[7:10]
    assert result.groups["W1"] == CANDIDATES[10:12]


def test_an_infeasible_within_pair_reports_the_group_without_a_cell_and_fills_it():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(3, 3)
    candidates = [*CANDIDATES[7:12], "node024"]
    result = resolve(layout, group_counts(layout, None), candidates, facts)
    assert result.met is False
    assert (
        "group W1: no switch one level above the leaves has 3 free hosts (within near)"
        in result.reasons
    )
    assert not any("group W0: no switch" in reason for reason in result.reasons)
    assert result.groups["W0"] == CANDIDATES[7:10]
    assert result.groups["W1"] == [*CANDIDATES[10:12], "node024"]


def test_a_within_host_missing_from_the_facts_is_reported_by_resolve():
    facts = parse_slurm_topology(TOPOLOGY)
    layout = _within_layout(3)
    result = resolve(layout, group_counts(layout, None), ["node001", "node002", "ghost"], facts)
    assert result.met is False
    assert "group W0: host ghost is not in the switch facts" in result.reasons


def test_check_treats_an_empty_chain_as_missing_from_the_facts():
    facts = TopologyFacts({"h1": (), "h2": ("leaf", "top")})
    layout = _within_layout(2)
    result = check(layout, {"W0": ["h1", "h2"]}, facts)
    assert result.reasons == ["group W0: host h1 is not in the switch facts"]
