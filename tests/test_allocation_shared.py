"""Layout groups that share nodes: apps naming the same group run on all its nodes."""

import pytest

from crab.core.allocation.allocator import NodeAllocator

NODES = ["n0", "n1", "n2", "n3"]
ALL = {"groups": {"all": {"share": 100}}}


class StubApp:
    def __init__(self, on=None, start="0"):
        self.on = on
        self.start_string = start
        self.nodes: list[str] = []

    def set_nodes(self, nodes):
        self.nodes = list(nodes)


def test_one_group_gives_every_head_all_nodes():
    apps = [StubApp(), StubApp(), StubApp()]
    NodeAllocator.allocate_experiment(apps, NODES, ALL)
    assert [a.nodes for a in apps] == [NODES, NODES, NODES]


def test_shared_group_keeps_the_node_list_order():
    apps = [StubApp(), StubApp()]
    nodes = ["n3", "n1", "n2"]
    NodeAllocator.allocate_experiment(apps, nodes, ALL)
    assert apps[0].nodes == nodes and apps[1].nodes == nodes


def test_shared_apps_do_not_alias_one_list():
    apps = [StubApp(), StubApp()]
    NodeAllocator.allocate_experiment(apps, NODES, ALL)
    apps[0].nodes.append("x")
    assert apps[1].nodes == NODES


def test_chained_app_gets_its_heads_nodes_under_shared():
    apps = [StubApp(), StubApp(start="s0"), StubApp()]
    NodeAllocator.allocate_experiment(apps, NODES, ALL)
    assert apps[1].nodes == apps[0].nodes == NODES
    assert apps[2].nodes == NODES


def test_a_group_shared_by_many_apps_gives_them_all_its_nodes():
    layout = {
        "groups": {
            "victim": {"share": 50},
            "ag1": {"share": 25},
            "ag2": {"share": 25},
        }
    }
    apps = [
        StubApp(["victim"]),
        StubApp(["victim"]),
        StubApp(["ag1"]),
        StubApp(["ag2"]),
    ]
    NodeAllocator.allocate_experiment(apps, NODES, layout)
    assert apps[0].nodes == ["n0", "n1"]
    assert apps[1].nodes == ["n0", "n1"]
    assert apps[2].nodes == ["n2"]
    assert apps[3].nodes == ["n3"]


def test_chained_app_in_a_shared_group_keeps_adr_032():
    layout = {"groups": {"victim": {"share": 50}, "aggressor": {"share": 50}}}
    apps = [
        StubApp(["victim"]),
        StubApp(["victim"], start="s0"),
        StubApp(["victim"]),
        StubApp(["aggressor"]),
    ]
    NodeAllocator.allocate_experiment(apps, NODES, layout)
    assert apps[0].nodes == apps[1].nodes == apps[2].nodes == ["n0", "n1"]
    assert apps[3].nodes == ["n2", "n3"]


@pytest.mark.parametrize("cores", ["disjoint", "shared"])
def test_cores_does_not_change_the_nodes(cores):
    layout = {**ALL, "cores": cores}
    apps = [StubApp(), StubApp()]
    NodeAllocator.allocate_experiment(apps, NODES, layout)
    assert [a.nodes for a in apps] == [NODES, NODES]


def test_a_group_cannot_take_nodes_from_another_group():
    layout = {"groups": {"victim": {"share": 50}, "aggressor": {"share": 50}}}
    apps = [StubApp(["victim"]), StubApp(["aggressor"])]
    NodeAllocator.allocate_experiment(apps, NODES, layout)
    assert set(apps[0].nodes).isdisjoint(apps[1].nodes)
