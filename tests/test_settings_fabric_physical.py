"""A preset's optional `fabric_physical`: the documented network behind Slurm's switch tree."""

from __future__ import annotations

import copy
from typing import Any

import pytest

from crab.core.execution import fabric_physical
from crab.core.execution.fabric_physical import parse_fabric_physical
from crab.core.execution.settings import ALLOWED_PRESET_KEYS, from_preset

TOPOLOGY: dict[str, Any] = {
    "gpu_vendor": "nvidia",
    "numa": {"0": "0-7", "1": "8-15"},
    "gpus": [{"numa": 0}, {"numa": 1}],
    "nics": [{"dev": "mlx5_0", "numa": 0}, {"dev": "mlx5_1", "numa": 1}],
}


def physical() -> dict[str, Any]:
    return {
        "source": "Vendor user guide, read 2026-12-20",
        "kinds": [
            {
                "name": "GPU leaf",
                "level": 0,
                "groups": "leaf[081-150]",
                "hosts": "node[6481-7600]",
                "switches": 1,
                "model": "Quantum-2",
                "node_links": {"count": 4, "gbps": 200, "note": "one per GPU"},
                "up_links": {"count": 32, "gbps": 400},
                "topology": TOPOLOGY,
            },
            {
                "name": "GPU island",
                "level": 1,
                "groups": "island[04-10]",
                "switches": 8,
                "up_links": {"count": 160, "gbps": 400},
                "contention": "2:1",
            },
            {"name": "core", "level": 2, "switches": 45, "switch_groups": 5},
        ],
    }


def load(value: Any) -> Any:
    return from_preset({"scheduler": "slurm", "fabric_physical": value}, "p").fabric_physical


def refusal(value: Any) -> str:
    with pytest.raises(ValueError) as error:
        load(value)
    return str(error.value)


def test_the_key_is_allowed_and_absent_means_none() -> None:
    assert "fabric_physical" in ALLOWED_PRESET_KEYS
    assert from_preset({"scheduler": "slurm"}, "p").fabric_physical is None
    assert from_preset({"scheduler": "local"}, "p").fabric_physical is None


def test_a_valid_description_is_read_into_kinds() -> None:
    block = load(physical())

    assert block.source == "Vendor user guide, read 2026-12-20"
    assert [kind.name for kind in block.kinds] == ["GPU leaf", "GPU island", "core"]
    leaf, island, core = block.kinds
    assert (leaf.level, leaf.switches, leaf.model) == (0, 1, "Quantum-2")
    assert leaf.node_links is not None and leaf.node_links.count == 4
    assert leaf.node_links.gbps == 200 and leaf.node_links.note == "one per GPU"
    assert leaf.node_links.shared_by is None
    assert leaf.up_links is not None and (leaf.up_links.count, leaf.up_links.gbps) == (32, 400)
    assert leaf.topology is not None and len(leaf.topology.gpus) == 2
    assert island.contention == "2:1" and island.switch_groups is None
    assert (core.switches, core.switch_groups) == (45, 5)
    assert core.groups is None and core.hosts is None


def test_shared_by_and_a_fractional_rate_are_allowed() -> None:
    value = physical()
    value["kinds"][0]["node_links"] = {"count": 1, "gbps": 12.5, "shared_by": 2}
    links = load(value).kinds[0].node_links
    assert (links.count, links.gbps, links.shared_by) == (1, 12.5, 2)


def test_a_description_round_trips_through_json() -> None:
    block = load(physical())
    again = parse_fabric_physical(fabric_physical.to_json(block), "p")
    assert again == block
    leaf = fabric_physical.to_json(block)["kinds"][0]
    assert leaf["groups"] == "leaf[081-150]" and leaf["hosts"] == "node[6481-7600]"
    assert leaf["topology"]["gpu_vendor"] == "nvidia"


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda v: v.pop("source"), "fabric_physical.source: required"),
        (lambda v: v.update(source=""), "fabric_physical.source: must be a non-empty string"),
        (lambda v: v.update(source=3), "fabric_physical.source: must be a non-empty string"),
        (lambda v: v.pop("kinds"), "fabric_physical.kinds: must be a non-empty list"),
        (lambda v: v.update(kinds=[]), "fabric_physical.kinds: must be a non-empty list"),
        (lambda v: v.update(kinds={"a": 1}), "fabric_physical.kinds: must be a non-empty list"),
        (lambda v: v.update(extra=1), "unknown key 'extra'"),
    ],
)
def test_a_bad_top_level_is_refused(mutate: Any, message: str) -> None:
    value = physical()
    mutate(value)
    text = refusal(value)
    assert text.startswith("preset 'p': fabric_physical")
    assert message in text


def test_a_block_that_is_not_an_object_is_refused() -> None:
    assert "preset 'p': fabric_physical: must be an object." in refusal(["x"])


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"name": None}, "name: must be a non-empty string"),
        ({"name": "  "}, "name: must be a non-empty string"),
        ({"level": "0"}, "level: must be a whole number of at least 0"),
        ({"level": -1}, "level: must be a whole number of at least 0"),
        ({"level": True}, "level: must be a whole number of at least 0"),
        ({"level": 1.0}, "level: must be a whole number of at least 0"),
        ({"switches": 0}, "switches: must be a whole number of at least 1"),
        ({"switches": "8"}, "switches: must be a whole number of at least 1"),
        ({"switch_groups": 0}, "switch_groups: must be a whole number of at least 1"),
        ({"model": ""}, "model: must be a non-empty string"),
        ({"contention": 2}, "contention: must be a non-empty string"),
        ({"groups": ""}, "groups: must be a non-empty string"),
        ({"groups": "leaf[3-1]"}, "groups:"),
        ({"hosts": "node[1-"}, "hosts:"),
        ({"up_links": {"count": 0, "gbps": 400}}, "up_links.count: must be a whole number"),
        ({"up_links": {"count": 2}}, "up_links.gbps: required"),
        ({"up_links": {"gbps": 400}}, "up_links.count: required"),
        ({"up_links": {"count": 2, "gbps": 0}}, "up_links.gbps: must be a number above 0"),
        ({"up_links": {"count": 2, "gbps": True}}, "up_links.gbps: must be a number above 0"),
        ({"up_links": {"count": 2, "gbps": "400"}}, "up_links.gbps: must be a number above 0"),
        ({"up_links": {"count": 2, "gbps": 400, "x": 1}}, "up_links: unknown key 'x'"),
        ({"up_links": 7}, "up_links: must be an object"),
        ({"node_links": {"count": 1, "gbps": 200, "shared_by": 1}}, "shared_by: must be a whole"),
        ({"node_links": {"count": 1, "gbps": -1}}, "node_links.gbps: must be a number above 0"),
        ({"node_links": {"gbps": 200}}, "node_links.count: required"),
        ({"node_links": {"count": 1, "gbps": 200, "note": ""}}, "node_links.note: must be"),
        ({"node_links": {"count": 1, "gbps": 200, "y": 1}}, "node_links: unknown key 'y'"),
        ({"topology": {"gpu_vendor": "acme"}}, "topology.gpu_vendor"),
        ({"topology": 3}, "topology: must be an object"),
        ({"colour": "red"}, "unknown key 'colour'"),
    ],
)
def test_a_bad_kind_is_refused_naming_the_kind(patch: dict[str, Any], message: str) -> None:
    value = physical()
    value["kinds"][0].update(patch)
    text = refusal(value)
    assert text.startswith("preset 'p': fabric_physical: kind")
    assert message in text


def test_a_refusal_names_the_kind_by_its_name() -> None:
    value = physical()
    value["kinds"][0]["switches"] = 0
    assert "kind 'GPU leaf': switches:" in refusal(value)


def test_a_kind_without_a_name_is_refused_by_position() -> None:
    value = physical()
    del value["kinds"][1]["name"]
    assert "kinds[1]: name: required" in refusal(value)


def test_a_kind_that_is_not_an_object_is_refused() -> None:
    value = physical()
    value["kinds"][1] = "island"
    assert "kinds[1]: must be an object" in refusal(value)


def test_a_kind_without_a_level_is_refused() -> None:
    value = physical()
    del value["kinds"][2]["level"]
    assert "kind 'core': level: required" in refusal(value)


def test_duplicate_names_are_refused() -> None:
    value = physical()
    value["kinds"][2]["name"] = "GPU leaf"
    assert "duplicate kind name 'GPU leaf'" in refusal(value)


@pytest.mark.parametrize("key", ["node_links", "topology"])
def test_node_links_and_topology_are_leaf_only(key: str) -> None:
    value = physical()
    value["kinds"][1][key] = copy.deepcopy(physical()["kinds"][0][key])
    assert f"kind 'GPU island': {key}: only valid at level 0" in refusal(value)


# Matching -----------------------------------------------------------------------------------


def kinds_of(*kinds: dict[str, Any]) -> Any:
    return load({"source": "doc", "kinds": list(kinds)})


def test_the_first_matching_kind_wins() -> None:
    block = kinds_of(
        {"name": "special", "level": 0, "groups": "sw[1-2]"},
        {"name": "any leaf", "level": 0},
    )
    assert block.kind_index(0, "sw1", "n[1-4]") == 0
    assert block.kind_index(0, "sw2", "n[1-4]") == 0
    assert block.kind_index(0, "sw3", "n[1-4]") == 1


def test_a_kind_without_selectors_matches_every_group_of_its_level() -> None:
    block = kinds_of({"name": "top", "level": 2})
    assert block.kind_index(2, "anything", "n[1-9]") == 0
    assert block.kind_index(1, "anything", "n[1-9]") is None


def test_groups_selects_by_switch_name() -> None:
    block = kinds_of({"name": "a", "level": 1, "groups": "island[04-10]"})
    assert block.kind_index(1, "island04", "n1") == 0
    assert block.kind_index(1, "island10", "n1") == 0
    assert block.kind_index(1, "island03", "n1") is None
    assert block.kind_index(0, "island04", "n1") is None


def test_hosts_matches_when_every_host_under_the_group_is_listed() -> None:
    block = kinds_of({"name": "a", "level": 0, "hosts": "node[10-19]"})
    assert block.kind_index(0, "s1", "node[10-19]") == 0
    assert block.kind_index(0, "s1", "node[12-14]") == 0
    assert block.kind_index(0, "s1", "node[18-21]") is None
    assert block.kind_index(0, "s1", "node[1-3]") is None


def test_groups_and_hosts_must_both_match() -> None:
    block = kinds_of({"name": "a", "level": 0, "groups": "sw[1-2]", "hosts": "node[1-9]"})
    assert block.kind_index(0, "sw1", "node[1-9]") == 0
    assert block.kind_index(0, "sw3", "node[1-9]") is None
    assert block.kind_index(0, "sw1", "node[5-12]") is None


def test_no_kind_matching_means_no_facts() -> None:
    block = kinds_of({"name": "a", "level": 0, "groups": "sw1"})
    assert block.kind_index(0, "sw9", "n1") is None
