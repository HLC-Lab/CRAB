"""`fabric_physical` in `crab fabric --json` and `crab fabric --node HOST --json`.

The preset describes the real network behind the switch tree of the anonymised three-level
capture (`tests/fixtures/fabric/README.md`); the description is
`tests/fixtures/fabric/three_level_161_leaves_physical.json`. The fabric answer carries the
description and each group's kind. A node with no probe, live or cached, is answered from the
description's `topology`, marked "documented"; a probe always wins. The web fixtures
`physical7k.json` and `node-documented.json` under `src/crab/webui/tests/fixtures/fabric/` are
compared with fresh output; `CRAB_UPDATE_FIXTURES=1` rewrites them.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from crab.cli import contract
from crab.core.allocation import node_detail
from crab.core.allocation.fabric import (
    NodeProfile,
    fabric_from_facts,
    fabric_from_json,
    fabric_to_json,
    flat_fabric,
    with_physical,
)
from crab.core.allocation.node_detail import save_probe
from crab.core.allocation.topology import parse_slurm_topology
from crab.core.execution import fabric_physical
from crab.core.execution.settings import ExecutionSettings, from_preset
from crab.web.models.fabric import FabricAnswer, NodeDetailAnswer
from fabric_synth import SHAPES, HiddenRunner, OwnJob
from test_cli_fabric_node import SQUEUE_ME_CMD, Recorder, Srun
from test_node_detail import EARLIER, LIVE_ARGV, four_gpu_probe, probe_text

LOADER = "crab.cli.orchestrator.load_environment_config"
FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "fabric"
CAPTURE = FIXTURE_DIR / "three_level_161_leaves_topology.txt"
DESCRIPTION = FIXTURE_DIR / "three_level_161_leaves_physical.json"
WEB_FIXTURES = Path(__file__).resolve().parent.parent / "src/crab/webui/tests/fixtures/fabric"
FIXED_NOW = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
NOTE = (
    "This comes from the site's documentation. Nobody has measured a node of this kind yet: "
    "`crab probe --submit` on the cluster measures one."
)
GPU_HOST = "node6481"  # under leaf sw091, a GPU leaf with a documented topology
CPU_HOST = "node0001"  # under leaf sw001, a CPU leaf with no topology
SINFO_GPU_LINE = f"{GPU_HOST}|gpu,h100|gpu:h100:4|160|512000|gpu_part|idle\n"


class CaptureRunner(HiddenRunner):
    """Slurm commands of the capture's cluster: the real tree, node facts denied to users."""

    def __init__(self, own_jobs: tuple[OwnJob, ...] = ()) -> None:
        super().__init__(SHAPES["hidden7k"], own_jobs)

    def __call__(self, cmd: list[str]) -> str:
        if cmd[:3] == ["scontrol", "show", "topology"]:
            self.calls.append(list(cmd))
            return CAPTURE.read_text()
        return super().__call__(cmd)


def description() -> dict[str, Any]:
    body: dict[str, Any] = json.loads(DESCRIPTION.read_text())
    return body


def without_physical() -> dict[str, Any]:
    body = description()
    del body["fabric_physical"]
    return body


def _loaded(preset: dict[str, Any], name: str = "lab") -> dict[str, ExecutionSettings]:
    return {"settings": from_preset(preset, name)}


def fabric_answer(preset: dict[str, Any] | None) -> dict[str, Any]:
    if preset is None:
        return contract.gather_fabric(runner=CaptureRunner())
    with patch(LOADER, return_value=_loaded(preset)):
        return contract.gather_fabric(runner=CaptureRunner(), preset="lab")


def groups_by_id(answer: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {group["id"]: group for group in answer["fabric"]["groups"]}


# The fabric answer -------------------------------------------------------------------------


def test_the_description_is_valid_and_has_five_kinds() -> None:
    settings = from_preset(description(), "lab")
    assert settings.fabric_physical is not None
    assert [kind.name for kind in settings.fabric_physical.kinds] == [
        "CPU leaf",
        "GPU leaf",
        "CPU island",
        "GPU island",
        "core",
    ]


def test_the_fabric_carries_the_description_as_written() -> None:
    fabric = fabric_answer(description())["fabric"]

    physical = fabric["physical"]
    written = description()["fabric_physical"]
    assert physical["source"] == written["source"]
    assert [kind["name"] for kind in physical["kinds"]] == [k["name"] for k in written["kinds"]]
    gpu_leaf = physical["kinds"][1]
    assert gpu_leaf["groups"] == "sw[091-160]" and gpu_leaf["hosts"] == "node[6481-7600]"
    assert gpu_leaf["node_links"] == {"count": 4, "gbps": 200, "note": "one per GPU"}
    assert gpu_leaf["up_links"] == {"count": 32, "gbps": 400}
    assert gpu_leaf["topology"]["gpu_vendor"] == "nvidia"
    assert len(gpu_leaf["topology"]["gpus"]) == 4
    cpu_leaf = physical["kinds"][0]
    assert cpu_leaf["node_links"]["shared_by"] == 2
    assert physical["kinds"][3]["contention"] == "2:1"
    assert physical["kinds"][4]["switch_groups"] == 5


def test_each_group_points_at_its_kind_by_index() -> None:
    groups = groups_by_id(fabric_answer(description()))

    assert groups["sw001"]["physical"] == 0
    assert groups["sw090"]["physical"] == 0
    assert groups["sw091"]["physical"] == 1
    assert groups["sw160"]["physical"] == 1
    assert groups["spine01"]["physical"] == 2
    assert groups["spine03"]["physical"] == 2
    assert groups["spine04"]["physical"] == 3
    assert groups["spine10"]["physical"] == 3
    assert groups["core"]["physical"] == 4


def test_a_group_no_kind_describes_has_no_physical_key() -> None:
    groups = groups_by_id(fabric_answer(description()))

    assert "physical" not in groups["sw161"]  # the login leaf: no kind selects it
    described = [g for g in groups.values() if "physical" in g]
    assert len(described) == len(groups) - 1


def test_without_the_field_the_answer_is_unchanged() -> None:
    plain = fabric_answer(without_physical())
    expected = fabric_to_json(fabric_from_facts(parse_slurm_topology(CAPTURE.read_text())))

    assert "physical" not in plain["fabric"]
    groups = [{k: v for k, v in g.items() if k != "switch"} for g in plain["fabric"]["groups"]]
    assert all("physical" not in group for group in plain["fabric"]["groups"])
    assert not any("physical" in group for group in expected["groups"])
    for key in ("levels", "hosts", "unplaced", "layout_hint"):
        assert plain["fabric"][key] == expected[key]
    assert groups == [{k: v for k, v in g.items() if k != "switch"} for g in expected["groups"]]


def test_adding_the_field_only_adds_keys() -> None:
    plain = fabric_answer(without_physical())["fabric"]
    rich = fabric_answer(description())["fabric"]

    assert rich["physical"] and rich["hash"] != plain["hash"]
    # a documented group is known to be a switch, and the counts give more joins
    added = ("physical", "switch")
    rich_groups = [{k: v for k, v in g.items() if k not in added} for g in rich["groups"]]
    assert rich_groups == [{k: v for k, v in g.items() if k != "switch"} for g in plain["groups"]]
    differs = ("physical", "groups", "joins", "hash", "facts")
    stripped = {k: v for k, v in rich.items() if k not in differs}
    base = {k: v for k, v in plain.items() if k not in differs}
    assert stripped == base


def test_the_fabric_with_physical_round_trips_through_json() -> None:
    settings = from_preset(description(), "lab")

    fabric = fabric_from_facts(parse_slurm_topology(CAPTURE.read_text()))
    described = with_physical(fabric, settings.fabric_physical)

    again = fabric_from_json(fabric_to_json(described))
    assert again == described
    assert fabric_to_json(again) == fabric_to_json(described)


def test_a_local_preset_can_describe_its_flat_group() -> None:
    preset = {
        "scheduler": "local",
        "hosts": ["a:4", "b:4"],
        "fabric_physical": {
            "source": "Lab notes",
            "kinds": [{"name": "box", "level": 0, "switches": 1, "model": "Switch"}],
        },
    }
    with patch(LOADER, return_value=_loaded(preset)):
        fabric = contract.gather_fabric(preset="lab")["fabric"]
    assert fabric["physical"]["kinds"][0]["name"] == "box"
    assert [g["physical"] for g in fabric["groups"]] == [0]


def test_a_slurm_flat_cluster_can_describe_one_switch_over_its_group() -> None:
    profile = NodeProfile("p0", "node[001-031]", 64, 257566, 0, None, (), ("batch",), "sinfo")
    flat = flat_fabric([], [profile], ["The scheduler printed no switch tree."])
    parsed = fabric_physical.parse_fabric_physical(
        {
            "source": "Cluster documentation; one switch is inferred from the port count",
            "kinds": [
                {
                    "name": "node switch",
                    "level": 0,
                    "switches": 1,
                    "model": "36-port EDR switch (inferred)",
                    "node_links": {"count": 1, "gbps": 100},
                }
            ],
        },
        "preset 'lab'",
    )

    answer = fabric_to_json(with_physical(flat, parsed))

    assert answer["layout_hint"] == "flat"
    assert [group["physical"] for group in answer["groups"]] == [0]
    kind = answer["physical"]["kinds"][0]
    assert (kind["switches"], kind["node_links"]) == (1, {"count": 1, "gbps": 100})
    assert "physical" not in fabric_to_json(flat)


# Node detail -------------------------------------------------------------------------------


def node_answer(
    host: str,
    root: Path,
    preset: dict[str, Any] | None = None,
    runner: Any = None,
    srun: Srun | None = None,
) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "runner": runner if runner is not None else CaptureRunner(),
        "user": "alice",
        "data_dir": root,
        "timed_runner": srun,
        "now": lambda: FIXED_NOW,
    }
    if preset is None:
        return contract.gather_node_detail(host, **kwargs)
    with patch(LOADER, return_value=_loaded(preset)):
        return contract.gather_node_detail(host, preset="lab", **kwargs)


def test_a_hidden_node_with_no_probe_is_answered_from_the_description(tmp_path: Path) -> None:
    data = node_answer(GPU_HOST, tmp_path, description())

    assert data["available"] is True
    assert data["node_facts"] == "hidden"
    assert data["probe"] is None and data["job"] is None
    assert data["sources"] == {"profile": "documented", "probe": "documented"}
    assert NOTE in data["notes"]
    assert data["topology"]["gpu_vendor"] == "nvidia"
    assert len(data["topology"]["gpus"]) == 4
    assert data["profile"]["gpus"] == 4


def test_a_documented_gpu_node_carries_the_whole_description(tmp_path: Path) -> None:
    topology = node_answer(GPU_HOST, tmp_path, description())["topology"]

    assert topology["cpu"]["model"] == "Intel(R) Xeon(R) Platinum 8460Y+"
    assert (topology["cpu"]["sockets"], topology["cpu"]["threads_per_core"]) == (2, 2)
    assert topology["memory"]["total_kb"] == 536870912
    assert [g["memory_mib"] for g in topology["gpu_info"]] == [65536] * 4
    matrix = topology["gpu_links"]["matrix"]
    assert matrix["GPU0"]["GPU3"] == "NV6" and matrix["GPU2"]["NIC3"] == "PXB"
    assert topology["disks"] == [{"name": "nvme0n1", "size_gb": 480, "numa": 3}]


def test_a_documented_cpu_node_is_described_without_gpus(tmp_path: Path) -> None:
    data = node_answer(CPU_HOST, tmp_path, description())

    assert data["available"] is True and data["sources"]["probe"] == "documented"
    topology = data["topology"]
    assert topology["gpus"] == [] and topology["gpu_vendor"] == "none"
    assert topology["cpu"]["model"] == "Intel(R) Xeon(R) Platinum 8480+"
    assert topology["nics"][0]["dev"] == "mlx5_0:1"
    assert topology["disks"] == [{"name": "nvme0n1", "size_gb": 960, "numa": 1}]


def test_the_profile_of_a_documented_node_comes_from_its_description(tmp_path: Path) -> None:
    gpu = node_answer(GPU_HOST, tmp_path, description())["profile"]
    cpu = node_answer(CPU_HOST, tmp_path, description())["profile"]

    assert (gpu["cpus"], gpu["memory_mb"], gpu["gpus"], gpu["gpu_type"]) == (160, 524288, 4, "h100")
    assert (cpu["cpus"], cpu["memory_mb"], cpu["gpus"], cpu["gpu_type"]) == (224, 262144, 0, None)


def without_cpu_leaf_topology() -> dict[str, Any]:
    body = description()
    del body["fabric_physical"]["kinds"][0]["topology"]
    return body


def test_a_node_whose_leaf_has_no_documented_topology_is_not_invented(tmp_path: Path) -> None:
    data = node_answer(CPU_HOST, tmp_path, without_cpu_leaf_topology())

    assert data["available"] is False
    assert data["sources"] == {"profile": None, "probe": None}
    assert NOTE not in data["notes"]


def test_without_the_field_the_hidden_node_answer_is_unchanged(tmp_path: Path) -> None:
    runner = CaptureRunner()
    data = node_answer(GPU_HOST, tmp_path, without_physical(), runner)

    assert data["available"] is False
    assert not any(call[:3] == ["scontrol", "show", "topology"] for call in runner.calls)


def test_a_cached_probe_wins_over_the_description(tmp_path: Path) -> None:
    save_probe(tmp_path, GPU_HOST, four_gpu_probe(), EARLIER, None)

    data = node_answer(GPU_HOST, tmp_path, description())

    assert data["sources"]["probe"] == "probe-cache-host"
    assert data["probe"] is not None
    assert NOTE not in data["notes"]
    assert data["topology"] is None


def test_a_live_probe_wins_over_the_description(tmp_path: Path) -> None:
    runner = CaptureRunner((OwnJob("7001", "crab_osu", GPU_HOST),))
    srun = Srun(probe_text(four_gpu_probe()))

    data = node_answer(GPU_HOST, tmp_path, description(), runner, srun)

    assert data["sources"]["probe"] == "probe-live"
    assert data["probe"] is not None
    assert NOTE not in data["notes"]
    assert srun.calls and LIVE_ARGV[-1] in srun.calls[0][0]


def test_a_visible_slurm_node_with_no_probe_falls_back_to_the_description(tmp_path: Path) -> None:
    runner = Recorder(
        {
            (
                "sinfo",
                "-a",
                "-N",
                "-n",
                GPU_HOST,
                "-h",
                "-o",
                "%N|%f|%G|%c|%m|%P|%T",
            ): SINFO_GPU_LINE,
            tuple(SQUEUE_ME_CMD): "",
            ("scontrol", "show", "topology"): CAPTURE.read_text(),
        }
    )

    data = node_answer(GPU_HOST, tmp_path, description(), runner)

    assert data["state"] == "idle"
    assert data["sources"] == {"profile": "slurm", "probe": "documented"}
    assert data["probe"] is None
    assert data["topology"]["gpu_vendor"] == "nvidia"
    assert NOTE in data["notes"]


def test_a_visible_node_without_the_field_asks_for_no_topology(tmp_path: Path) -> None:
    runner = Recorder(
        {
            (
                "sinfo",
                "-a",
                "-N",
                "-n",
                GPU_HOST,
                "-h",
                "-o",
                "%N|%f|%G|%c|%m|%P|%T",
            ): SINFO_GPU_LINE,
            tuple(SQUEUE_ME_CMD): "",
        }
    )

    data = node_answer(GPU_HOST, tmp_path, without_physical(), runner)

    assert data["sources"] == {"profile": "slurm", "probe": None}
    assert data["topology"] is None
    assert [call[:2] for call in runner.calls] == [["sinfo", "-a"], ["squeue", "-u"]]


def test_a_local_node_with_no_probe_falls_back_to_the_description(tmp_path: Path) -> None:
    topology = description()["fabric_physical"]["kinds"][1]["topology"]
    preset = {
        "scheduler": "local",
        "hosts": ["boxa:8", "boxb:8"],
        "fabric_physical": {
            "source": "Lab notes",
            "kinds": [{"name": "box", "level": 0, "topology": topology}],
        },
    }
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_node_detail(
            "boxb",
            preset="lab",
            data_dir=tmp_path,
            this_host="elsewhere",
            now=lambda: FIXED_NOW,
        )

    assert data["sources"] == {"profile": "preset", "probe": "documented"}
    assert data["topology"]["gpu_vendor"] == "nvidia"
    assert NOTE in data["notes"]


def test_the_documented_source_is_a_known_value() -> None:

    assert node_detail.SOURCE_DOCUMENTED == "documented"
    assert node_detail.DOCUMENTED_NOTE == NOTE


# The web fixtures --------------------------------------------------------------------------


def fixture_payloads(root: Path) -> dict[str, dict[str, Any]]:
    return {
        "physical7k": fabric_answer(description()),
        "node-documented": node_answer(GPU_HOST, root, description()),
        "node-documented-cpu": node_answer(CPU_HOST, root, description()),
    }


@pytest.mark.parametrize("name", ["physical7k", "node-documented", "node-documented-cpu"])
def test_the_committed_fixtures_match_fresh_output(name: str, tmp_path: Path) -> None:
    fresh = fixture_payloads(tmp_path)[name]
    path = WEB_FIXTURES / f"{name}.json"
    if os.environ.get("CRAB_UPDATE_FIXTURES") == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == fresh


def test_the_description_module_writes_what_the_loader_read() -> None:
    settings = from_preset(description(), "lab")
    written = fabric_physical.to_json(settings.fabric_physical)  # type: ignore[arg-type]
    assert written["source"] == description()["fabric_physical"]["source"]


def test_the_backend_models_keep_the_physical_fields(tmp_path: Path) -> None:
    fabric = FabricAnswer.model_validate(
        {**fabric_answer(description()), "cached_at": "2026-03-01T12:00:00Z", "from_cache": False}
    ).model_dump(by_alias=True)["fabric"]
    node = NodeDetailAnswer.model_validate(node_answer(GPU_HOST, tmp_path, description()))

    groups = {group["id"]: group for group in fabric["groups"]}
    assert groups["sw091"]["physical"] == 1 and "physical" not in groups["sw161"]
    assert fabric["physical"]["kinds"][1]["node_links"]["count"] == 4
    assert fabric["physical"]["kinds"][1]["topology"]["gpu_vendor"] == "nvidia"
    assert fabric["physical"]["kinds"][3]["contention"] == "2:1"
    assert node.sources.probe == "documented" and node.sources.profile == "documented"
