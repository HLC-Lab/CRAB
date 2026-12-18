import json
import time

import pytest

from crab.core.allocation.fabric import (
    Fabric,
    NodeProfile,
    fabric_from_facts,
    fabric_from_json,
    fabric_hash,
    fabric_to_json,
    flat_fabric,
    group_counts,
)
from crab.core.allocation.topology import TopologyFacts, parse_slurm_topology


def profile(hosts: str, **overrides: object) -> NodeProfile:
    fields: dict[str, object] = {
        "id": "p1",
        "hosts": hosts,
        "cpus": 64,
        "memory_mb": 256000,
        "gpus": 0,
        "gpu_type": None,
        "features": (),
        "partitions": ("batch",),
        "source": "slurm",
    }
    fields.update(overrides)
    return NodeProfile(**fields)  # type: ignore[arg-type]


def test_one_switch_four_hosts():
    facts = TopologyFacts({f"node00{i}": ("leaf1",) for i in range(1, 5)})
    f = fabric_from_facts(facts)
    assert [level.name for level in f.levels] == ["leaf"]
    assert len(f.groups) == 1
    g = f.groups[0]
    assert (g.id, g.level, g.parent, g.count) == ("leaf1", 0, None, 4)
    assert g.hosts == "node[001-004]"
    assert f.hosts == "node[001-004]"


def test_two_levels_two_leaves_under_one_top():
    facts = TopologyFacts(
        {
            "h1": ("leaf-a", "top"),
            "h2": ("leaf-a", "top"),
            "h3": ("leaf-b", "top"),
        }
    )
    f = fabric_from_facts(facts)
    assert [level.name for level in f.levels] == ["leaf", "level1"]
    assert group_counts(f) == {0: 2, 1: 1}
    by_id = {g.id: g for g in f.groups}
    assert by_id["leaf-a"].parent == "top"
    assert by_id["leaf-b"].parent == "top"
    assert by_id["top"].parent is None
    assert by_id["top"].count == 3
    assert [g.id for g in f.groups] == ["leaf-a", "leaf-b", "top"]


def test_three_levels_uneven_tree():
    facts = TopologyFacts(
        {
            "h1": ("leaf-a", "cell-a", "top"),
            "h2": ("leaf-b", "cell-a", "top"),
            "h3": ("leaf-c", "cell-b"),
            "h4": ("leaf-d",),
        }
    )
    f = fabric_from_facts(facts)
    assert [level.name for level in f.levels] == ["leaf", "level1", "level2"]
    by_id = {g.id: g for g in f.groups}
    assert by_id["leaf-a"].parent == "cell-a"
    assert by_id["cell-a"].parent == "top"
    assert by_id["top"].parent is None
    assert by_id["cell-b"].parent is None
    assert by_id["leaf-d"].parent is None
    assert by_id["top"].level == 2
    assert group_counts(f) == {0: 4, 1: 2, 2: 1}


def test_host_on_no_leaf_goes_to_unplaced():
    facts = TopologyFacts({"h1": ("leaf-a",)})
    f = fabric_from_facts(facts, [profile("h1,h9")])
    assert f.unplaced == "h9"
    assert f.hosts == "h[1,9]"
    assert [g.id for g in f.groups] == ["leaf-a"]


def test_switch_at_two_positions_keeps_lowest_with_note():
    facts = TopologyFacts(
        {
            "h1": ("shared", "upper"),
            "h2": ("leaf", "shared", "upper"),
        }
    )
    f = fabric_from_facts(facts)
    by_id = {g.id: g for g in f.groups}
    assert by_id["shared"].level == 0
    assert any("shared" in note for note in f.notes)


def test_level_names_given_too_few_and_too_many():
    facts = TopologyFacts({"h1": ("leaf", "cell", "top")})
    given = fabric_from_facts(facts, level_names=["spine", "core", "root"])
    assert [level.name for level in given.levels] == ["spine", "core", "root"]
    too_few = fabric_from_facts(facts, level_names=["spine"])
    assert [level.name for level in too_few.levels] == ["spine", "level1", "level2"]
    too_many = fabric_from_facts(facts, level_names=["a", "b", "c", "extra"])
    assert [level.name for level in too_many.levels] == ["a", "b", "c"]


def test_flat_fallback_for_none_and_empty_chains():
    for facts in (None, TopologyFacts({})):
        f = fabric_from_facts(facts, [profile("node[01-02]")])
        assert f.source == "flat"
        assert [level.name for level in f.levels] == ["all"]
        assert len(f.groups) == 1
        g = f.groups[0]
        assert (g.id, g.level, g.parent, g.hosts, g.count) == ("all", 0, None, "node[01-02]", 2)
        assert f.hosts == "node[01-02]"
        assert f.unplaced == ""


def test_flat_fabric_builds_one_group():
    f = flat_fabric(["b1", "a1", "a1"], [profile("a1")], notes=("preset",))
    assert f.source == "flat"
    assert f.groups[0].hosts == "a1,b1"
    assert f.groups[0].count == 2
    assert f.notes == ("preset",)


def test_json_round_trip_is_exact():
    facts = TopologyFacts({"node001": ("leaf-a", "top"), "node002": ("leaf-b", "top")})
    f = fabric_from_facts(
        facts,
        profiles=(
            profile(
                "node001",
                gpus=8,
                gpu_type="a100",
                features=("nvlink",),
                partitions=("gpu", "batch"),
            ),
        ),
        level_names=["leaf", "spine"],
        notes=("n1",),
    )
    data = fabric_to_json(f)
    assert set(data) == {
        "fabric_version",
        "hash",
        "source",
        "levels",
        "groups",
        "profiles",
        "hosts",
        "unplaced",
        "notes",
    }
    assert len(data["hash"]) == 16
    assert fabric_from_json(data) == f
    assert fabric_from_json(json.loads(json.dumps(data))) == f


def test_hash_is_stable_and_sensitive():
    f = flat_fabric(["node001", "node002"])
    same = flat_fabric(["node001", "node002"])
    other = flat_fabric(["node001", "node003"])
    assert fabric_hash(f) == fabric_hash(same) == fabric_to_json(f)["hash"]
    assert fabric_hash(f) != fabric_hash(other)


def test_bad_version_and_missing_key_raise():
    data = fabric_to_json(flat_fabric(["node001"]))
    bad = dict(data)
    bad["fabric_version"] = 2
    with pytest.raises(ValueError):
        fabric_from_json(bad)
    for key in (
        "fabric_version",
        "levels",
        "groups",
        "profiles",
        "source",
        "hosts",
        "unplaced",
        "notes",
    ):
        missing = dict(data)
        del missing[key]
        with pytest.raises(ValueError):
            fabric_from_json(missing)


def cells_topology() -> str:
    lines = [
        "SwitchName=top-a Level=1 LinkSpeed=1 Nodes= Switches=leaf-a1,leaf-a2,leaf-a3",
        "SwitchName=top-b Level=1 LinkSpeed=1 Nodes= Switches=leaf-b1,leaf-b2,leaf-b3",
    ]
    next_host = 1
    for cell in ("a", "b"):
        for k in range(1, 4):
            start = next_host
            end = next_host + 9
            lines.append(
                f"SwitchName=leaf-{cell}{k} Level=0 LinkSpeed=1 Nodes=node[{start:04d}-{end:04d}]"
            )
            next_host = end + 1
    return "\n".join(lines) + "\n"


def test_cells_like_shape_two_tops_by_three_leaves():
    facts = parse_slurm_topology(cells_topology())
    f = fabric_from_facts(facts)
    assert group_counts(f) == {0: 6, 1: 2}
    leaves = [g for g in f.groups if g.level == 0]
    assert len(leaves) == 6
    assert all(g.count == 10 for g in leaves)
    assert leaves[0].hosts == "node[0001-0010]"
    tops = [g for g in f.groups if g.level == 1]
    assert {g.id for g in tops} == {"top-a", "top-b"}
    assert all(g.count == 30 for g in tops)
    assert all(g.parent is None for g in tops)
    by_id = {g.id: g for g in f.groups}
    assert by_id["leaf-a1"].parent == "top-a"
    assert by_id["leaf-b3"].parent == "top-b"


def test_twenty_thousand_hosts_build_fast_and_small():
    chains: dict[str, tuple[str, ...]] = {}
    for top in range(100):
        top_name = f"top{top:03d}"
        for leaf in range(20):
            leaf_name = f"leaf-{top:03d}-{leaf:02d}"
            for host_index in range(10):
                number = top * 200 + leaf * 10 + host_index + 1
                chains[f"node{number:05d}"] = (leaf_name, top_name)
    facts = TopologyFacts(chains)
    start = time.perf_counter()
    f = fabric_from_facts(facts)
    elapsed = time.perf_counter() - start
    assert elapsed < 2.0
    assert len(f.groups) == 2100
    text = json.dumps(fabric_to_json(f))
    assert len(text.encode("utf-8")) < 300_000
    assert isinstance(f, Fabric)
