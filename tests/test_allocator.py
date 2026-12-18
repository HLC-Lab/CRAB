import random as _random

import pytest

from crab.core.allocation.allocator import NodeAllocator
from crab.core.allocation.layout import parse_layout


class MockApp:
    def __init__(self, on=None):
        self.on = on
        self.nodes = []

    def set_nodes(self, nodes):
        self.nodes = list(nodes)


class ChainApp(MockApp):
    def __init__(self, start="0", on=None):
        super().__init__(on)
        self.start_string = start


def test_get_abs_split_even_two_apps():
    assert NodeAllocator.get_abs_split("even", 2, 8) == [4, 4]


def test_get_abs_split_even_three_apps_remainder():
    # 10 nodes, 3 apps: 3.33 each -> [4, 3, 3] by largest-remainder
    assert NodeAllocator.get_abs_split("even", 3, 10) == [4, 3, 3]


def test_get_abs_split_list():
    assert NodeAllocator.get_abs_split([50, 25, 25], 3, 8) == [4, 2, 2]


def test_get_abs_split_list_unequal():
    assert NodeAllocator.get_abs_split([75, 25], 2, 8) == [6, 2]


def test_get_abs_split_e_alias():
    # 'e' still works as a backward-compat alias
    assert NodeAllocator.get_abs_split("e", 2, 8) == [4, 4]


def test_get_abs_split_none():
    assert NodeAllocator.get_abs_split(None, 2, 8) == [4, 4]


def test_get_abs_split_unknown_string_raises():
    with pytest.raises(TypeError):
        NodeAllocator.get_abs_split("50:50", 2, 8)


def test_allocate_interleaved_stride_1():
    apps = [MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(8)]
    NodeAllocator.allocate_interleaved(apps, nodes, [4, 4], stride=1)
    assert apps[0].nodes == ["n0", "n2", "n4", "n6"]
    assert apps[1].nodes == ["n1", "n3", "n5", "n7"]


def test_allocate_interleaved_stride_2():
    apps = [MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(8)]
    NodeAllocator.allocate_interleaved(apps, nodes, [4, 4], stride=2)
    assert apps[0].nodes == ["n0", "n1", "n4", "n5"]
    assert apps[1].nodes == ["n2", "n3", "n6", "n7"]


def test_allocate_interleaved_stride_default_unchanged():
    # stride=1 default must produce the same result as before
    apps = [MockApp(), MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(6)]
    NodeAllocator.allocate_interleaved(apps, nodes, [2, 2, 2])
    assert apps[0].nodes == ["n0", "n3"]
    assert apps[1].nodes == ["n1", "n4"]
    assert apps[2].nodes == ["n2", "n5"]


def test_allocate_interleaved_stride_zero_raises():
    apps = [MockApp(), MockApp()]
    with pytest.raises(ValueError, match="stride must be"):
        NodeAllocator.allocate_interleaved(apps, ["n0", "n1"], [1, 1], stride=0)


def test_allocate_random_deterministic_with_seed():
    apps = [MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(8)]
    NodeAllocator.allocate_random(apps, nodes, [4, 4], seed=42)
    expected = list(nodes)
    _random.Random(42).shuffle(expected)
    assert apps[0].nodes == expected[:4]
    assert apps[1].nodes == expected[4:]


def test_allocate_random_does_not_mutate_node_list():
    apps = [MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(8)]
    original = list(nodes)
    NodeAllocator.allocate_random(apps, nodes, [4, 4], seed=42)
    assert nodes == original


def test_allocate_random_covers_all_nodes():
    apps = [MockApp(), MockApp(), MockApp()]
    nodes = [f"n{i}" for i in range(9)]
    NodeAllocator.allocate_random(apps, nodes, [3, 3, 3], seed=7)
    all_assigned = apps[0].nodes + apps[1].nodes + apps[2].nodes
    assert sorted(all_assigned) == sorted(nodes)


def test_layout_group_counts_linear_equal_share():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(8)]
    layout = {"groups": {"victim": {"share": 50}, "aggressor": {"share": 50}}}
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert victim.nodes == ["n0", "n1", "n2", "n3"]
    assert aggressor.nodes == ["n4", "n5", "n6", "n7"]


def test_layout_group_counts_linear_explicit_share():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(8)]
    layout = {"groups": {"victim": {"share": 75}, "aggressor": {"share": 25}}}
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert len(victim.nodes) == 6
    assert len(aggressor.nodes) == 2


def test_layout_interleaved_order():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(8)]
    layout = {
        "groups": {"victim": {"share": 50}, "aggressor": {"share": 50}},
        "order": "interleaved",
    }
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert victim.nodes == ["n0", "n2", "n4", "n6"]
    assert aggressor.nodes == ["n1", "n3", "n5", "n7"]


def test_layout_interleaved_stride():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(8)]
    layout = {
        "groups": {"victim": {"share": 50}, "aggressor": {"share": 50}},
        "order": "interleaved",
        "stride": 2,
    }
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert victim.nodes == ["n0", "n1", "n4", "n5"]
    assert aggressor.nodes == ["n2", "n3", "n6", "n7"]


def test_layout_subgroups():
    v1 = MockApp(["v1"])
    v2 = MockApp(["v2"])
    ag = MockApp(["ag"])
    nodes = [f"n{i}" for i in range(8)]
    layout = {
        "groups": {
            "v1": {"share": 25},
            "v2": {"share": 25},
            "ag": {"share": 50},
        }
    }
    NodeAllocator.allocate_experiment([v1, v2, ag], nodes, layout)
    assert v1.nodes == ["n0", "n1"]
    assert v2.nodes == ["n2", "n3"]
    assert ag.nodes == ["n4", "n5", "n6", "n7"]


def test_layout_shares_over_100_raise():
    with pytest.raises(ValueError, match=r"shares sum to 120"):
        parse_layout(
            {"groups": {"a": {"share": 60}, "b": {"share": 60}}},
            "test",
        )


def test_layout_shares_exactly_100_accepted():
    apps = [MockApp(["a"]), MockApp(["b"])]
    nodes = [f"n{i}" for i in range(8)]
    layout = {"groups": {"a": {"share": 60}, "b": {"share": 40}}}
    NodeAllocator.allocate_experiment(apps, nodes, layout)
    assert len(apps[0].nodes) + len(apps[1].nodes) == 8


@pytest.mark.parametrize("split", [[100], [50, 25, 25]])
def test_get_abs_split_wrong_length_raises(split):
    with pytest.raises(ValueError, match=r"entries for 2 apps"):
        NodeAllocator.get_abs_split(split, 2, 8)


def test_chained_app_runs_on_its_heads_nodes():
    apps = [ChainApp("0"), ChainApp("s0"), ChainApp("s1")]
    NodeAllocator.allocate_experiment(apps, ["n0", "n1", "n2"], None)
    assert [a.nodes for a in apps] == [["n0", "n1", "n2"]] * 3


def test_groups_divide_nodes_between_chain_heads_only():
    apps = [ChainApp("0", ["A"]), ChainApp("s0"), ChainApp("0", ["B"])]
    layout = {"groups": {"A": {"share": 75}, "B": {"share": 25}}}
    NodeAllocator.allocate_experiment(apps, ["n0", "n1", "n2", "n3"], layout)
    assert [a.nodes for a in apps] == [["n0", "n1", "n2"], ["n0", "n1", "n2"], ["n3"]]


def test_a_chained_app_keeps_its_heads_group_nodes_in_every_case():
    apps = [ChainApp("0", ["victim"]), ChainApp("s0", ["aggressor"])]
    layout = {"groups": {"victim": {"share": 50}, "aggressor": {"share": 50}}}
    NodeAllocator.allocate_experiment(apps, ["n0", "n1", "n2", "n3"], layout)
    assert [a.nodes for a in apps] == [["n0", "n1"], ["n0", "n1"]]


def test_layout_linear_shares_under_100_leave_nodes_idle():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(16)]
    layout = {"groups": {"victim": {"share": 25}, "aggressor": {"share": 25}}}
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert victim.nodes == ["n0", "n1", "n2", "n3"]
    assert aggressor.nodes == ["n4", "n5", "n6", "n7"]


def test_layout_interleaved_shares_under_100_leave_nodes_idle():
    victim = MockApp(["victim"])
    aggressor = MockApp(["aggressor"])
    nodes = [f"n{i}" for i in range(16)]
    layout = {
        "groups": {"victim": {"share": 25}, "aggressor": {"share": 25}},
        "order": "interleaved",
    }
    NodeAllocator.allocate_experiment([victim, aggressor], nodes, layout)
    assert len(victim.nodes) == 4
    assert len(aggressor.nodes) == 4


def test_get_abs_split_under_100_leaves_nodes_idle():
    assert NodeAllocator.get_abs_split([50], 1, 8) == [4]


def test_largest_remainder_under_100_exact_shares():
    assert NodeAllocator._apply_largest_remainder(16, [12.5, 12.5]) == [2, 2]


def test_largest_remainder_under_100_with_remainders_assigns_rounded_total():
    result = NodeAllocator._apply_largest_remainder(10, [33, 33])
    assert sum(result) == round(10 * 0.66)
    assert sorted(result) == [3, 4]


def test_largest_remainder_sum_100_assigns_every_node():
    assert sum(NodeAllocator._apply_largest_remainder(16, [33.3, 33.3, 33.4])) == 16
    assert NodeAllocator._apply_largest_remainder(10, [50, 50]) == [5, 5]
    assert sorted(NodeAllocator._apply_largest_remainder(7, [50, 50])) == [3, 4]


def test_largest_remainder_sum_within_tolerance_assigns_every_node():
    result = NodeAllocator._apply_largest_remainder(16, [50, 50.05])
    assert sum(result) == 16


# ---------------------------------------------------------------------------
# allocate_experiment returns an allocation record; random layouts without a seed draw one
# ---------------------------------------------------------------------------

_NODES = [f"n{i}" for i in range(8)]
_TWO = {"groups": {"A": {"share": 50}, "B": {"share": 50}}}


def _apps():
    return [ChainApp("0", ["A"]), ChainApp("0", ["B"])]


def _nodes_of(apps):
    return [a.nodes for a in apps]


def test_random_without_seed_draws_and_records_a_seed():
    apps = _apps()
    record = NodeAllocator.allocate_experiment(apps, _NODES, {**_TWO, "order": "random"})
    assert record["mode"] == "random"
    assert isinstance(record["seed"], int)
    assert 0 <= record["seed"] < 2**32
    replay = _apps()
    NodeAllocator.allocate_experiment(
        replay, _NODES, {**_TWO, "order": "random", "seed": record["seed"]}
    )
    assert _nodes_of(replay) == _nodes_of(apps)


def test_random_given_seed_is_recorded_unchanged_and_keeps_its_layout():
    apps = _apps()
    record = NodeAllocator.allocate_experiment(
        apps, _NODES, {**_TWO, "order": "random", "seed": 42}
    )
    assert record["seed"] == 42
    direct = [MockApp(), MockApp()]
    NodeAllocator.allocate_random(direct, _NODES, [4, 4], seed=42)
    assert _nodes_of(apps) == _nodes_of(direct)


def test_random_string_seed_is_refused_by_layout():
    with pytest.raises(ValueError, match=r"layout\.seed"):
        parse_layout({**_TWO, "order": "random", "seed": "7"}, "test")


def test_random_seed_zero_is_a_given_seed():
    record = NodeAllocator.allocate_experiment(
        _apps(), _NODES, {**_TWO, "order": "random", "seed": 0}
    )
    assert record["seed"] == 0


@pytest.mark.parametrize("order", ["linear", "interleaved"])
def test_deterministic_orders_record_no_seed(order):
    apps = _apps()
    record = NodeAllocator.allocate_experiment(apps, _NODES, {**_TWO, "order": order})
    assert record["mode"] == order
    assert "seed" not in record
    assert "partition_seeds" not in record
    assert record["apps"] == {"0": apps[0].nodes, "1": apps[1].nodes}


def test_default_without_layout_is_an_even_linear_split_and_records_linear():
    apps = [ChainApp("0"), ChainApp("s0"), ChainApp("0")]
    record = NodeAllocator.allocate_experiment(apps, _NODES, None)
    assert record["mode"] == "linear"
    assert "seed" not in record
    assert record["apps"] == {
        "0": ["n0", "n1", "n2", "n3"],
        "1": ["n0", "n1", "n2", "n3"],
        "2": ["n4", "n5", "n6", "n7"],
    }


def test_record_apps_are_keyed_by_index_and_chained_apps_get_their_heads_nodes():
    apps = [ChainApp("0", ["A"]), ChainApp("s0"), ChainApp("0", ["B"])]
    layout = {"groups": {"A": {"share": 50}, "B": {"share": 50}}}
    record = NodeAllocator.allocate_experiment(apps, _NODES, layout)
    assert record["apps"] == {
        "0": ["n0", "n1", "n2", "n3"],
        "1": ["n0", "n1", "n2", "n3"],
        "2": ["n4", "n5", "n6", "n7"],
    }


def test_random_layout_with_three_groups_draws_one_seed_and_replays():
    layout = {
        "groups": {
            "a": {"nodes": 2},
            "b": {"nodes": 3},
            "c": {"nodes": 2},
        },
        "order": "random",
    }
    nodes = [f"n{i}" for i in range(7)]
    apps = [MockApp(["a"]), MockApp(["b"]), MockApp(["c"])]
    record = NodeAllocator.allocate_experiment(apps, nodes, layout)
    assert record["mode"] == "random"
    assert isinstance(record["seed"], int)
    replay = [MockApp(["a"]), MockApp(["b"]), MockApp(["c"])]
    NodeAllocator.allocate_experiment(replay, nodes, {**layout, "seed": record["seed"]})
    assert _nodes_of(replay) == _nodes_of(apps)


def test_linear_layout_records_no_seeds():
    layout = {"groups": {"a": {"share": 50}, "b": {"share": 50}}}
    apps = [MockApp(["a"]), MockApp(["b"])]
    record = NodeAllocator.allocate_experiment(apps, _NODES, layout)
    assert "seed" not in record
    assert "partition_seeds" not in record
    assert record["apps"] == {str(i): app.nodes for i, app in enumerate(apps)}


def test_a_within_layout_records_mode_layout():
    apps = _apps()
    layout = {"groups": {"A": {"nodes": 4, "within": "near"}, "B": {"nodes": 4}}, "order": "random"}
    placement = {"A": _NODES[:4], "B": _NODES[4:]}
    record = NodeAllocator.allocate_experiment(apps, _NODES, layout, placement=placement)
    assert record["mode"] == "layout"
    assert "seed" not in record
    assert _nodes_of(apps) == [_NODES[:4], _NODES[4:]]
