"""`NodeAllocator.allocate_experiment` with a layout placement (ADR-050)."""

from __future__ import annotations

import pytest

from crab.core.allocation.allocator import NodeAllocator


class _App:
    """The app attributes the allocator reads: its groups, chain start."""

    def __init__(self, on: list[str] | None = None, start: str = "0"):
        self.on = on
        self.start_string = start
        self.nodes: list[str] = []

    def set_nodes(self, nodes: list[str]) -> None:
        self.nodes = list(nodes)


def _allocate(apps: list[_App], placement: dict[str, list[str]]) -> dict:
    return NodeAllocator.allocate_experiment(apps, ["unused"], None, placement=placement)


def test_apps_on_overlapping_groups_get_each_groups_hosts_in_their_order() -> None:
    placement = {"A": ["node001"], "B": ["node002"], "C": ["node003"]}
    apps = [_App(on=["A", "B"]), _App(on=["A", "C"])]

    record = _allocate(apps, placement)

    assert apps[0].nodes == ["node001", "node002"]
    assert apps[1].nodes == ["node001", "node003"]
    assert record == {
        "mode": "layout",
        "apps": {"0": ["node001", "node002"], "1": ["node001", "node003"]},
    }


def test_an_app_without_on_gets_every_group_in_layout_order() -> None:
    placement = {"A": ["node001", "node002"], "B": ["node003"]}
    apps = [_App()]

    NodeAllocator.allocate_experiment(apps, ["unused"], None, placement=placement)

    assert apps[0].nodes == ["node001", "node002", "node003"]


def test_the_apps_group_order_wins_over_the_layout_order() -> None:
    placement = {"A": ["node001"], "B": ["node002"]}
    apps = [_App(on=["B", "A"])]

    NodeAllocator.allocate_experiment(apps, ["unused"], None, placement=placement)

    assert apps[0].nodes == ["node002", "node001"]


def test_duplicate_hosts_across_groups_are_kept_once() -> None:
    placement = {"A": ["node001"], "B": ["node001", "node002"]}
    apps = [_App(on=["A", "B"])]

    NodeAllocator.allocate_experiment(apps, ["unused"], None, placement=placement)

    assert apps[0].nodes == ["node001", "node002"]


def test_a_chained_app_inherits_its_heads_layout_nodes() -> None:
    placement = {"A": ["node001"], "B": ["node002"]}
    apps = [_App(on=["A"]), _App(start="s0")]

    record = NodeAllocator.allocate_experiment(apps, ["unused"], None, placement=placement)

    assert apps[0].nodes == ["node001"]
    assert apps[1].nodes == ["node001"]
    assert record["apps"] == {"0": ["node001"], "1": ["node001"]}


def test_a_group_missing_from_the_placement_is_named() -> None:
    apps = [_App(on=["A", "D"])]
    with pytest.raises(ValueError, match="no group 'D'"):
        NodeAllocator.allocate_experiment(apps, ["unused"], None, placement={"A": ["node001"]})
