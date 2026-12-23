"""What is linked to what (`with_joins`), on the shapes a cluster can have."""

from __future__ import annotations

import copy
import json
from typing import Any

import pytest

from crab.core.allocation.fabric import (
    Fabric,
    NodeProfile,
    fabric_from_facts,
    fabric_from_json,
    fabric_to_json,
    flat_fabric,
    with_layout_hint,
    with_physical,
)
from crab.core.allocation.topology import TopologyFacts, facts_from_switch_map
from crab.core.allocation.wiring import with_joins
from crab.core.execution.fabric_physical import parse_fabric_physical, to_json


def tree(*chains: tuple[str, tuple[str, ...]]) -> TopologyFacts:
    return TopologyFacts(dict(chains))


def cells(sizes: dict[str, int], per_leaf: int = 2) -> TopologyFacts:
    """Leaves of `per_leaf` nodes, `sizes[cell]` of them under each cell, under one root."""
    chains: dict[str, tuple[str, ...]] = {}
    number = 0
    for cell, leaves in sizes.items():
        for leaf in range(leaves):
            for _ in range(per_leaf):
                number += 1
                chains[f"node{number:04d}"] = (f"{cell}-leaf{leaf}", cell, "root")
    return TopologyFacts(chains)


def wired(
    facts: TopologyFacts | None,
    physical: dict[str, Any] | None = None,
    hint: str | None = None,
    hosts: tuple[str, ...] = (),
    source: str = "slurm-topology",
    dims: tuple[int, ...] | None = None,
) -> Fabric:
    f = fabric_from_facts(facts, source=source) if facts is not None else flat_fabric(hosts)
    f = with_layout_hint(f, hint, dims)
    if physical is not None:
        f = with_physical(f, parse_fabric_physical(physical, "preset 'lab'"))
    f = with_joins(f)
    data = fabric_to_json(f)
    assert fabric_from_json(json.loads(json.dumps(data))) == f  # joins and switch round trip
    return f


def said(f: Fabric) -> list[tuple[Any, ...]]:
    """Each join as (from, to, scope, level, pattern, links, total, source, kind)."""

    def end(e: Any) -> str:
        return e.set if e.level is None else f"{e.set}{e.level}"

    return [
        (end(j.start), end(j.end), j.scope, j.level, j.pattern, j.links, j.total, j.source, j.kind)
        for j in f.joins
    ]


def switches(f: Fabric, level: int) -> set[bool | None]:
    return {group.switch for group in f.groups if group.level == level}


TWO_TIER = tree(("node0001", ("sw001", "sw003")), ("node0002", ("sw002", "sw003")))


def test_a_two_tier_tree_without_a_preset_joins_along_the_tree_with_no_counts() -> None:
    f = wired(TWO_TIER)

    assert said(f) == [
        ("nodes", "switches0", "in", 0, "every", None, None, "scheduler", None),
        ("switches0", "switches1", "in", 1, "every", None, None, "scheduler", None),
    ]
    assert switches(f, 0) == {True} and switches(f, 1) == {None}
    assert fabric_to_json(f)["links"] == []


def test_a_leaf_straight_under_the_top_of_a_three_level_tree_is_joined_to_it() -> None:
    facts = tree(("a1", ("leaf-a", "isle", "top")), ("b1", ("leaf-b", "top")))
    f = wired(facts)

    assert [(j.start.level, j.end.level) for j in f.joins[1:]] == [(0, 1), (0, 2), (1, 2)]


def test_a_flat_cluster_has_no_switch_and_no_join() -> None:
    f = wired(None, hosts=("box1", "box2"))

    assert f.joins == () and switches(f, 0) == {None}


def test_a_one_switch_lab_is_documented_by_its_kind() -> None:
    lab = {
        "source": "lab notes",
        "kinds": [
            {"name": "switch", "level": 0, "switches": 1, "node_links": {"count": 2, "gbps": 100}}
        ],
    }
    f = wired(None, lab, hosts=("box1", "box2"))

    assert said(f) == [("nodes", "switches0", "in", 0, "every", 2, 2, "derived", 0)]
    assert f.joins[0].gbps == 100 and switches(f, 0) == {True}


def test_a_switch_count_alone_gives_a_join_without_numbers() -> None:
    lab = {"source": "lab notes", "kinds": [{"name": "switch", "level": 0, "switches": 1}]}
    f = wired(None, lab, hosts=("box1", "box2"))

    assert said(f) == [("nodes", "switches0", "in", 0, "every", None, None, "derived", 0)]


def test_a_switches_map_is_the_presets_word_for_who_is_on_which_switch() -> None:
    f = wired(facts_from_switch_map({"b1": "s1", "b2": "s2"}), source="preset-switches")

    assert said(f) == [("nodes", "switches0", "in", 0, "every", None, None, "preset", None)]
    assert switches(f, 0) == {True}


# Islands of 8 spines behind one Slurm switch, under 45 core switches: 2:1 and 3:2 between.
ISLANDS = {
    "source": "vendor guide",
    "kinds": [
        {
            "name": "GPU leaf",
            "level": 0,
            "hosts": "node0001",
            "switches": 1,
            "node_links": {"count": 4, "gbps": 200},
            "up_links": {"count": 32, "gbps": 400},
        },
        {
            "name": "leaf",
            "level": 0,
            "switches": 1,
            "node_links": {"count": 1, "gbps": 200},
            "up_links": {"count": 18, "gbps": 400},
        },
        {"name": "island", "level": 1, "switches": 8, "up_links": {"count": 160, "gbps": 400}},
        {"name": "core", "level": 2, "switches": 45},
    ],
}


def test_counts_give_the_joins_of_each_kind_and_say_when_not_every_pair_is_met() -> None:
    facts = tree(("node0001", ("l1", "isle", "top")), ("node0002", ("l2", "isle", "top")))
    f = wired(facts, ISLANDS)

    assert said(f) == [
        ("nodes", "switches0", "in", 0, "every", 4, 4, "derived", 0),
        ("switches0", "switches1", "in", 1, "every", None, 32, "derived", 0),
        ("nodes", "switches0", "in", 0, "every", 1, 1, "derived", 1),
        ("switches0", "switches1", "in", 1, "every", None, 18, "derived", 1),
        # 160 uplinks over 8 spines is 20 each: no spine reaches all 45 core switches
        ("switches1", "switches2", "in", 2, "unknown", None, 160, "derived", 2),
    ]
    assert switches(f, 1) == {True} and switches(f, 2) == {True}


def test_a_kind_the_documented_counts_do_not_cover_keeps_the_trees_join() -> None:
    one_kind = {"source": "x", "kinds": [ISLANDS["kinds"][0]]}
    facts = tree(("node0001", ("l1", "isle")), ("node0002", ("l2", "isle")))
    f = wired(facts, one_kind)

    assert [(j.source, j.kind) for j in f.joins] == [
        ("derived", 0),
        ("derived", 0),
        ("scheduler", None),
        ("scheduler", None),
    ]


# Cells of leaves and spines, wired to each other directly: Slurm's one root is not a switch.
DRAGONFLY_PLUS = {
    "source": "vendor guide",
    "kinds": [
        {"name": "leaf", "level": 0, "node_links": {"count": 4, "gbps": 100}},
        {"name": "cell", "level": 1, "switches": 18, "up_links": {"count": 396, "gbps": 200}},
    ],
    "joins": [
        {
            "from": {"set": "switches", "level": 0},
            "to": {"set": "switches", "level": 1},
            "scope": "in",
            "level": 1,
            "pattern": "every",
            "links": 1,
            "total": 18,
            "gbps": 200,
        },
        {
            "from": {"set": "groups", "level": 1},
            "to": {"set": "groups", "level": 1},
            "scope": "across",
            "level": 1,
            "pattern": "every",
            "links": 18,
            "total": 396,
            "gbps": 200,
        },
    ],
}


def test_cells_wired_directly_leave_no_switch_and_no_join_above_them() -> None:
    f = wired(cells({"c1": 3, "c2": 2}), DRAGONFLY_PLUS, hint="dragonfly")

    assert said(f) == [
        ("switches0", "switches1", "in", 1, "every", 1, 18, "preset", None),
        # the preset's own join across the cells replaces the bare one of the hint
        ("groups1", "groups1", "across", 1, "every", 18, 396, "preset", None),
        ("nodes", "switches0", "in", 0, "every", 4, 4, "derived", 0),
    ]
    assert switches(f, 0) == {True}
    assert switches(f, 1) == {True}
    assert switches(f, 2) == {False}


def test_a_dragonfly_hint_alone_says_every_cell_meets_every_other_and_no_number() -> None:
    f = wired(cells({"c1": 3, "c2": 1, "c3": 2}), hint="dragonfly")

    assert said(f) == [
        ("groups1", "groups1", "across", 1, "every", None, None, "preset", None),
        ("nodes", "switches0", "in", 0, "every", None, None, "scheduler", None),
        ("switches0", "switches1", "in", 1, "every", None, None, "scheduler", None),
    ]
    assert switches(f, 1) == {None} and switches(f, 2) == {False}


def test_a_torus_joins_the_nodes_to_their_neighbours_and_to_no_switch() -> None:
    f = wired(TWO_TIER, hint="torus", dims=(2, 1))

    assert said(f) == [("nodes", "nodes", "in", 1, "grid", None, None, "preset", None)]
    assert switches(f, 0) == {None}


def test_a_written_join_that_names_a_level_the_tree_lacks_is_noted() -> None:
    f = wired(None, DRAGONFLY_PLUS, hosts=("box1",))

    assert not any(join.source == "preset" for join in f.joins)
    assert any("names level 1" in note for note in f.notes)


def test_a_join_for_one_kind_leaves_the_others_alone() -> None:
    block = copy.deepcopy(DRAGONFLY_PLUS)
    block["joins"] = [dict(block["joins"][0], kind="leaf")]
    f = wired(cells({"c1": 1}), block)

    assert f.joins[0].kind == 0 and f.joins[0].source == "preset"


def test_the_written_joins_are_kept_as_written_in_the_presets_block() -> None:
    parsed = parse_fabric_physical(DRAGONFLY_PLUS, "preset 'lab'")

    assert parse_fabric_physical(to_json(parsed), "preset 'lab'") == parsed
    assert to_json(parsed)["joins"] == DRAGONFLY_PLUS["joins"]


GOOD = DRAGONFLY_PLUS["joins"][0]


@pytest.mark.parametrize(
    "change, message",
    [
        ({"mult": 1}, "joins[0]: unknown key 'mult'"),
        ({"from": {"set": "spines", "level": 0}}, "joins[0].from.set: must be one of"),
        ({"from": {"set": "nodes", "level": 0}}, "joins[0].from.level: nodes have no level"),
        ({"to": {"set": "switches"}}, "joins[0].to.level: required for switches"),
        ({"to": {"set": "switches", "level": 2}}, "above the join's level 1"),
        ({"scope": "over"}, "joins[0].scope: must be one of in, across"),
        ({"pattern": "grid"}, "joins[0].pattern: must be one of every, matched, unknown"),
        ({"links": 0}, "joins[0].links: must be a whole number of at least 1"),
        ({"total": 1.5}, "joins[0].total"),
        ({"gbps": -1}, "joins[0].gbps: must be a number above 0"),
        ({"net": ""}, "joins[0].net: must be a non-empty string"),
        ({"kind": "spine"}, "joins[0].kind: no kind is named 'spine'"),
        ({"level": None}, "joins[0].level"),
    ],
)
def test_a_bad_join_is_refused_with_where_it_is(change: dict[str, Any], message: str) -> None:
    block = dict(DRAGONFLY_PLUS, joins=[dict(GOOD, **change)])

    with pytest.raises(ValueError) as error:
        parse_fabric_physical(block, "preset 'lab'")
    assert str(error.value).startswith("preset 'lab': fabric_physical: ")
    assert message in str(error.value)


@pytest.mark.parametrize(
    "joins, message",
    [
        ([], "joins: must be a non-empty list"),
        ([{k: v for k, v in GOOD.items() if k != "pattern"}], "joins[0].pattern: required"),
        ([GOOD, GOOD], "joins[1]: repeats an earlier join"),
    ],
)
def test_a_bad_join_list_is_refused(joins: list[dict[str, Any]], message: str) -> None:
    with pytest.raises(ValueError, match="preset 'lab'") as error:
        parse_fabric_physical(dict(DRAGONFLY_PLUS, joins=joins), "preset 'lab'")
    assert message in str(error.value)


def test_a_hidden_cluster_profile_does_not_stop_the_wiring() -> None:
    unknown = NodeProfile("p0", "node[0001-0002]", None, None, 0, None, (), (), "unknown")
    f = with_joins(fabric_from_facts(TWO_TIER, (unknown,)))

    assert len(f.joins) == 2
