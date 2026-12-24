"""The measured network ports of each node profile in the fabric payload (`network_ports`)."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from unittest.mock import patch

from crab.cli import contract
from crab.core.allocation.node_detail import save_probe
from crab.core.execution.settings import from_preset
from crab.web.models.fabric import FabricAnswer

SINFO = "n[1-2]|cpu|(null)|64|256000|batch*|idle\nn[3-4]|gpu|gpu:4|128|512000|batch*|idle\n"
TREE = "SwitchName=top Level=1 Switches=a,b\nSwitchName=a Level=0 Nodes=n[1-2]\nSwitchName=b Level=0 Nodes=n[3-4]\n"
GPU_KEY = "128|512000|gpu:4|gpu"
WHEN = "2026-03-01T10:00:00Z"
LOADER = "crab.cli.orchestrator.load_environment_config"


def runner(cmd: list[str]) -> str:
    if cmd[:2] == ["scontrol", "show"]:
        return TREE if cmd[2] == "topology" else "TopologyParam = (null)\n"
    return "n[1-4]\n" if cmd[-1] == "%N" else SINFO


def nic(gbps: int, layer: str = "InfiniBand", state: str = "4: ACTIVE") -> dict[str, Any]:
    return {"dev": "x:1", "state": state, "rate_mbps": gbps * 1000, "link_layer": layer}


def saved(tmp_path: Path, nics: list[dict[str, Any]], key: str = GPU_KEY, host: str = "n3") -> None:
    save_probe(tmp_path, host, {"node": {"nics": nics}}, WHEN, key)


def profiles(tmp_path: Path, **options: Any) -> dict[str, dict[str, Any]]:
    """The payload's profiles by their hosts."""
    answer = contract.gather_fabric(runner, data_dir=tmp_path, **options)
    return {p["hosts"]: p for p in answer["fabric"]["profiles"]}


def test_a_measured_kind_carries_its_ports(tmp_path: Path) -> None:
    saved(tmp_path, [nic(100)] * 4)
    found = profiles(tmp_path)
    assert found["n[3-4]"]["network_ports"] == {
        "count": 4,
        "gbps": [100, 100, 100, 100],
        "host": "n3",
        "probed_at": WHEN,
    }
    assert "network_ports" not in found["n[1-2]"]


def test_only_active_ports_of_the_fast_network_are_counted(tmp_path: Path) -> None:
    saved(
        tmp_path,
        [nic(200), nic(200), nic(25, "Ethernet"), nic(200, state="1: DOWN"), nic(100)],
    )
    ports = profiles(tmp_path)["n[3-4]"]["network_ports"]
    assert (ports["count"], ports["gbps"]) == (3, [200, 200, 100])


def test_without_infiniband_the_rdma_ethernet_ports_are_the_network(tmp_path: Path) -> None:
    saved(tmp_path, [nic(200, "Ethernet"), nic(200, "Ethernet")])
    assert profiles(tmp_path)["n[3-4]"]["network_ports"]["gbps"] == [200, 200]


def test_an_infiniband_node_with_its_ports_down_shows_no_management_port(tmp_path: Path) -> None:
    saved(tmp_path, [nic(200, state="1: DOWN"), nic(25, "Ethernet")])
    assert "network_ports" not in profiles(tmp_path)["n[3-4]"]


def test_a_probe_of_the_same_hardware_under_other_features_counts(tmp_path: Path) -> None:
    saved(tmp_path, [nic(100)] * 2, key="128|512000|gpu:4|other", host="elsewhere")
    ports = profiles(tmp_path)["n[3-4]"]["network_ports"]
    assert (ports["count"], ports["host"]) == (2, "elsewhere")


def preset(count: int, gbps: int, **more: Any) -> dict[str, Any]:
    leaf = {"name": "leaf", "level": 0, "node_links": {"count": count, "gbps": gbps}, **more}
    return {
        "scheduler": "slurm",
        "fabric_physical": {
            "source": "site guide",
            "kinds": [leaf],
        },
    }


def documented(tmp_path: Path, count: int, gbps: int, **more: Any) -> dict[str, Any]:
    body = preset(count, gbps, **more)
    with patch(LOADER, return_value={"settings": from_preset(body, "lab")}):
        return contract.gather_fabric(runner, data_dir=tmp_path, preset="lab")


def test_a_preset_that_says_otherwise_is_a_note(tmp_path: Path) -> None:
    saved(tmp_path, [nic(100)] * 4)
    ports = {p["hosts"]: p for p in documented(tmp_path, 2, 200)["fabric"]["profiles"]}
    assert ports["n[3-4]"]["network_ports"]["note"] == "the preset says 2 × 200 Gb/s"


def test_a_preset_that_agrees_says_nothing(tmp_path: Path) -> None:
    saved(tmp_path, [nic(100)] * 4)
    found = documented(tmp_path, 4, 100)["fabric"]["profiles"]
    assert all("note" not in p.get("network_ports", {}) for p in found)


def test_the_facts_say_which_cables_were_measured(tmp_path: Path) -> None:
    saved(tmp_path, [nic(100)] * 4)
    facts = contract.gather_fabric(runner, data_dir=tmp_path)["fabric"]["facts"]
    detail = "node cables measured by `crab probe`, switch to switch cables not known"
    for name in ("link_counts", "link_speeds"):
        assert facts[name] == {"source": "measured", "detail": detail}


def test_documented_switch_cables_stay_documented_beside_measured_node_cables(
    tmp_path: Path,
) -> None:
    saved(tmp_path, [nic(100)] * 4)
    uplinks = {"up_links": {"count": 8, "gbps": 200}}
    facts = documented(tmp_path, 4, 100, **uplinks)["fabric"]["facts"]
    for name in ("link_counts", "link_speeds"):
        assert facts[name] == {
            "source": "preset",
            "detail": "site guide; node cables measured by `crab probe`",
        }
    # Node cables documented alone say nothing of the switches' cables.
    facts = documented(tmp_path, 4, 100)["fabric"]["facts"]
    assert facts["link_counts"]["source"] == "measured"


def test_the_ports_are_outside_the_hash_and_reach_the_web_answer(tmp_path: Path) -> None:
    before = contract.gather_fabric(runner, data_dir=tmp_path)["fabric"]["hash"]
    saved(tmp_path, [nic(100)] * 4)
    answer = contract.gather_fabric(runner, data_dir=tmp_path)
    assert answer["fabric"]["hash"] == before
    model = FabricAnswer(**answer, cached_at=WHEN, from_cache=False)
    dumped = model.model_dump(by_alias=True)["fabric"]["profiles"]
    assert [p.get("network_ports") for p in dumped] == [
        None,
        answer["fabric"]["profiles"][1]["network_ports"],
    ]
    assert "network_ports" not in dumped[0]
