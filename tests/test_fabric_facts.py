"""The `facts` block of the fabric payload: where each thing shown comes from (ADR-054)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from crab.cli import contract
from crab.core.allocation.node_detail import save_probe

SINFO = "n[1-2]|cpu|(null)|64|256000|batch*|idle\nn[3-4]|gpu|gpu:4|128|512000|batch*|idle\n"
TREE = "SwitchName=top Level=1 Switches=a,b\nSwitchName=a Level=0 Nodes=n[1-2]\nSwitchName=b Level=0 Nodes=n[3-4]\n"
CONFIG = "TopologyParam = (null)\n"


def runner(cmd: list[str]) -> str:
    if cmd[:2] == ["scontrol", "show"]:
        return TREE if cmd[2] == "topology" else CONFIG
    return "n[1-4]\n" if cmd[-1] == "%N" else SINFO


def facts(tmp_path: Path) -> dict[str, Any]:
    answer = contract.gather_fabric(runner, data_dir=tmp_path)
    return answer["fabric"]["facts"]


def test_without_a_measurement_only_the_scheduler_has_spoken(tmp_path: Path) -> None:
    found = facts(tmp_path)
    assert {name: fact["source"] for name, fact in found.items()} == {
        "tree": "scheduler",
        "shape": "scheduler",
        "node_kinds": "scheduler",
        "node_internals": "none",
        "switch_counts": "scheduler",
        "link_counts": "none",
        "link_speeds": "none",
    }
    assert (found["node_internals"]["measured"], found["node_internals"]["total"]) == (0, 2)
    assert "crab probe --submit" in found["node_internals"]["detail"]


def test_a_saved_probe_makes_its_kind_measured_and_gives_port_speeds(tmp_path: Path) -> None:
    port = {"state": "4: ACTIVE", "rate_mbps": 200000, "link_layer": "InfiniBand"}
    probe = {"node": {"nics": [port]}}
    save_probe(tmp_path, "n3", probe, "2026-03-01T10:00:00Z", "128|512000|gpu:4|gpu")
    found = facts(tmp_path)
    assert found["node_internals"] == {
        "source": "measured",
        "detail": "`crab probe` measured 1 of 2 node kinds",
        "measured": 1,
        "total": 2,
    }
    assert found["link_speeds"]["source"] == "measured"


def test_the_block_is_not_part_of_the_hash(tmp_path: Path) -> None:
    before = contract.gather_fabric(runner, data_dir=tmp_path)["fabric"]["hash"]
    save_probe(tmp_path, "n1", {"node": {}}, "2026-03-01T10:00:00Z", "64|256000|(null)|cpu")
    assert contract.gather_fabric(runner, data_dir=tmp_path)["fabric"]["hash"] == before
