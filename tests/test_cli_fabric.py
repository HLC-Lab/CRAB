"""`crab fabric [-p PRESET] [--state] [--json]`: the switch tree and node state as JSON.

`gather_fabric` is tested with a recording runner that answers `scontrol show topology` and the
grouped `sinfo` from the synthetic text in `fabric_synth.py` (a local preset must never call it)
and the patched preset loader; the CLI is run in-process like `tests/test_cli_nodes.py`. The
JSON fixtures under `src/crab/webui/tests/fixtures/fabric/` are compared with fresh output;
`CRAB_UPDATE_FIXTURES=1` rewrites them.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.execution.scheduler import slurm
from crab.core.execution.settings import ExecutionSettings, from_preset
from fabric_synth import (
    SHAPES,
    HiddenRunner,
    OwnJob,
    Segment,
    Shape,
    preset_for,
    sinfo_text,
    topology_text,
)

LOADER = "crab.cli.orchestrator.load_environment_config"
TOPOLOGY_CMD = ["scontrol", "show", "topology"]
SINFO_CMD = ["sinfo", "-a", "-h", "-e", "-o", "%N|%f|%G|%c|%m|%P|%T"]
OPEN_CMD = ["sinfo", "-h", "-o", "%N"]
CONFIG_CMD = ["scontrol", "show", "config"]
FIXTURES = Path(__file__).resolve().parent.parent / "src/crab/webui/tests/fixtures/fabric"
FIXED_NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


class Recorder:
    """A Slurm runner that records its calls; an exception as an answer is raised."""

    def __init__(
        self,
        topology: str | Exception,
        sinfo: str | Exception,
        open_nodes: str | Exception | None = None,
        config: str | Exception = "TopologyParam = (null)\n",
    ) -> None:
        if open_nodes is None:  # every node sinfo -a lists is open to the user
            text = sinfo if isinstance(sinfo, str) else ""
            open_nodes = "".join(
                f"{line.split('|')[0]}\n" for line in text.splitlines() if "|" in line
            )
        self.answers = {
            tuple(TOPOLOGY_CMD): topology,
            tuple(SINFO_CMD): sinfo,
            tuple(OPEN_CMD): open_nodes,
            tuple(CONFIG_CMD): config,
        }
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        answer = self.answers.get(tuple(cmd))
        if answer is None:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(answer, Exception):
            raise answer
        return answer


def synth(name: str) -> Recorder:
    shape = SHAPES[name]
    return Recorder(topology_text(shape), sinfo_text(shape))


def failing(cmd: list[str]) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(1, cmd)


def _loaded(preset: dict[str, Any], name: str = "lab") -> dict[str, ExecutionSettings]:
    return {"settings": from_preset(preset, name)}


def lab_preset(**extra: Any) -> dict[str, Any]:
    hosts = [f"lab0{i}:{16 if i < 3 else 32}" for i in range(1, 5)]
    return {"scheduler": "local", "hosts": hosts, **extra}


def fabric_of(data: dict[str, Any]) -> dict[str, Any]:
    fabric: dict[str, Any] = data["fabric"]
    return fabric


def test_slurm_without_a_preset_builds_the_fabric_from_its_four_calls() -> None:
    runner = synth("cells23")
    data = contract.gather_fabric(runner=runner)

    assert set(data) == {"schema", "scheduler", "fabric"}
    assert data["schema"] == contract.CONTRACT_SCHEMA == 2
    assert data["scheduler"] == "slurm"
    fabric = fabric_of(data)
    assert fabric["fabric_version"] == 1
    assert fabric["source"] == "slurm-topology"
    assert [level["name"] for level in fabric["levels"]] == ["leaf", "level1", "level2"]
    by_level = [sum(1 for g in fabric["groups"] if g["level"] == i) for i in range(3)]
    assert by_level == [396, 23, 1]
    assert sorted(profile["gpus"] for profile in fabric["profiles"]) == [0, 4]
    assert fabric["no_access"] == ""
    assert runner.calls == [TOPOLOGY_CMD, SINFO_CMD, OPEN_CMD, CONFIG_CMD]


# Four nodes, two of them in a partition a plain `sinfo` does not list to this user.
HIDDEN_PART_TOPOLOGY = "SwitchName=sw001 Level=0 Nodes=node[0001-0004]\n"
HIDDEN_PART_FACTS = (
    "node[0001-0002]|(null)|(null)|64|512000|main|idle\n"
    "node[0003-0004]|(null)|gpu:4|32|512000|staff|down\n"
)


def test_the_nodes_of_hidden_partitions_keep_their_facts_and_are_out_of_reach() -> None:
    runner = Recorder(HIDDEN_PART_TOPOLOGY, HIDDEN_PART_FACTS, "node[0001-0002]\n")

    fabric = fabric_of(contract.gather_fabric(runner=runner))

    assert {p["hosts"]: (p["gpus"], p["partitions"]) for p in fabric["profiles"]} == {
        "node[0001-0002]": (0, ["main"]),
        "node[0003-0004]": (4, ["staff"]),
    }
    assert fabric["no_access"] == "node[0003-0004]"


def test_a_node_in_no_partition_is_out_of_reach_too() -> None:
    topology = "SwitchName=sw001 Level=0 Nodes=node[0001-0005]\n"

    fabric = fabric_of(
        contract.gather_fabric(runner=Recorder(topology, HIDDEN_PART_FACTS, "node[0001-0004]\n"))
    )

    assert fabric["no_access"] == "node0005"


def test_without_the_plain_sinfo_who_may_use_a_node_is_not_known() -> None:
    runner = Recorder(HIDDEN_PART_TOPOLOGY, HIDDEN_PART_FACTS, failing(OPEN_CMD))

    fabric = fabric_of(contract.gather_fabric(runner=runner))

    assert fabric["no_access"] is None
    assert any("may use is not known" in note for note in fabric["notes"])


def test_a_preset_names_the_levels() -> None:
    preset = {"scheduler": "slurm", "fabric_levels": ["leaf", "cell", "system"]}
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_fabric(runner=synth("cells23"), preset="lab")

    assert data["scheduler"] == "slurm"
    assert [level["name"] for level in fabric_of(data)["levels"]] == ["leaf", "cell", "system"]


def test_the_default_hint_is_tree_with_no_links_or_coords() -> None:
    fabric = fabric_of(contract.gather_fabric(runner=synth("cells23")))

    assert fabric["layout_hint"] == "tree"
    assert fabric["links"] == []
    assert fabric["coords"] is None


def test_a_fabric_with_no_switch_tree_says_flat() -> None:
    fabric = fabric_of(contract.gather_fabric(runner=synth("lab4")))

    assert fabric["layout_hint"] == "flat"


def test_slurm_configured_as_a_dragonfly_says_so_without_a_preset(tmp_path: Path) -> None:
    config = "PrivateData             = none\nTopologyParam           = Dragonfly\n"
    shape = SHAPES["dfly"]
    runner = Recorder(topology_text(shape), sinfo_text(shape), config=config)

    fabric = fabric_of(contract.gather_fabric(runner=runner, data_dir=tmp_path))

    assert fabric["layout_hint"] == "dragonfly"
    assert [j["source"] for j in fabric["joins"] if j["scope"] == "across"] == ["scheduler"]
    # the answer is kept: the next call asks Slurm for its configuration no more
    again = Recorder(topology_text(shape), sinfo_text(shape), config=AssertionError("asked"))
    assert fabric_of(contract.gather_fabric(runner=again, data_dir=tmp_path)) == fabric
    assert CONFIG_CMD not in again.calls


def test_a_presets_hint_wins_over_slurms_configuration() -> None:
    shape = SHAPES["dfly"]
    runner = Recorder(topology_text(shape), sinfo_text(shape), config="TopologyParam=dragonfly\n")
    preset = {"scheduler": "slurm", "fabric_hint": "tree"}
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_fabric(runner=runner, preset="lab")

    assert fabric_of(data)["layout_hint"] == "tree"
    assert CONFIG_CMD not in runner.calls


def test_a_dragonfly_preset_joins_the_cells_and_draws_no_switch_above_them() -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "dragonfly"}
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_fabric(runner=synth("dfly"), preset="lab")

    fabric = fabric_of(data)
    assert fabric["layout_hint"] == "dragonfly"
    assert fabric["links"] == []
    across = [join for join in fabric["joins"] if join["scope"] == "across"]
    assert [(j["level"], j["pattern"], j["links"], j["source"]) for j in across] == [
        (1, "every", None, "preset")
    ]
    assert {g["switch"] for g in fabric["groups"] if g["level"] == 2} == {False}
    assert not any(j["to"]["level"] == 2 for j in fabric["joins"])


def test_a_tree_preset_hint_is_the_default() -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "tree"}
    with patch(LOADER, return_value=_loaded(preset)):
        fabric = fabric_of(contract.gather_fabric(runner=synth("cells23"), preset="lab"))

    assert fabric["layout_hint"] == "tree"
    assert fabric["links"] == []


def test_a_dragonfly_hint_on_a_flat_fabric_stays_flat_with_a_note() -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "dragonfly"}
    with patch(LOADER, return_value=_loaded(preset)):
        fabric = fabric_of(contract.gather_fabric(runner=synth("lab4"), preset="lab"))

    assert fabric["layout_hint"] == "flat"
    assert fabric["links"] == []
    assert any("dragonfly" in note for note in fabric["notes"])


def test_a_torus_preset_places_every_host_on_the_grid() -> None:
    with patch(LOADER, return_value=_loaded(preset_for(SHAPES["torus"]))):
        data = contract.gather_fabric(runner=synth("torus"), preset="torus")

    fabric = fabric_of(data)
    assert fabric["layout_hint"] == "torus"
    assert fabric["coords"]["dims"] == [8, 8, 4]
    assert fabric["coords"]["wrap"] is True
    assert len(fabric["coords"]["at"]) == 256
    assert fabric["coords"]["at"]["tor001"] == [0, 0, 0]
    assert fabric["coords"]["at"]["tor002"] == [0, 0, 1]
    assert fabric["coords"]["at"]["tor005"] == [0, 1, 0]
    assert fabric["coords"]["at"]["tor256"] == [7, 7, 3]
    assert fabric["links"] == []


def test_a_torus_too_small_for_the_hosts_is_an_error_answer() -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "torus", "fabric_torus_dims": [4, 4]}
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_fabric(runner=synth("torus"), preset="lab")

    assert set(data) == {"schema", "error"}
    assert "16" in data["error"]
    assert "256" in data["error"]


def test_a_local_preset_can_declare_a_torus() -> None:
    preset = lab_preset(fabric_hint="torus", fabric_torus_dims=[2, 3])
    with patch(LOADER, return_value=_loaded(preset)):
        fabric = fabric_of(contract.gather_fabric(preset="lab"))

    assert fabric["layout_hint"] == "torus"
    assert fabric["coords"]["at"] == {
        "lab01": [0, 0],
        "lab02": [0, 1],
        "lab03": [0, 2],
        "lab04": [1, 0],
    }


def test_no_switch_tree_gives_one_flat_group() -> None:
    sinfo = sinfo_text(SHAPES["lab4"])
    for topology in (failing(TOPOLOGY_CMD), ""):
        data = contract.gather_fabric(runner=Recorder(topology, sinfo))

        fabric = fabric_of(data)
        assert fabric["source"] == "flat"
        assert [(g["id"], g["count"], g["hosts"]) for g in fabric["groups"]] == [
            ("all", 4, "lab[01-04]")
        ]
        assert any("no switch tree" in note for note in fabric["notes"])


def test_a_preset_switch_map_stands_in_for_the_missing_switch_tree() -> None:
    switches = {"lab01": "swA", "lab02": "swA", "lab03": "swB", "lab04": "swB"}
    preset = {"scheduler": "slurm", "switches": switches}
    runner = Recorder(failing(TOPOLOGY_CMD), sinfo_text(SHAPES["lab4"]))
    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_fabric(runner=runner, preset="lab")

    fabric = fabric_of(data)
    assert fabric["source"] == "preset-switches"
    assert [(g["id"], g["hosts"]) for g in fabric["groups"]] == [
        ("swA", "lab[01-02]"),
        ("swB", "lab[03-04]"),
    ]
    assert fabric["unplaced"] == ""


def test_a_failing_sinfo_is_an_unavailable_answer() -> None:
    runner = Recorder(failing(TOPOLOGY_CMD), failing(SINFO_CMD))
    data = contract.gather_fabric(runner=runner)

    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert data["available"] is False
    assert "sinfo" in data["note"]
    assert "fabric" not in data


def test_a_local_preset_gives_a_flat_fabric_without_calling_the_runner() -> None:
    runner = Recorder(AssertionError("no scontrol"), AssertionError("no sinfo"))
    with patch(LOADER, return_value=_loaded(lab_preset())):
        data = contract.gather_fabric(runner=runner, preset="lab")

    assert runner.calls == []
    assert data["scheduler"] == "local"
    fabric = fabric_of(data)
    assert fabric["source"] == "flat"
    assert fabric["hosts"] == "lab[01-04]"
    assert [(p["hosts"], p["cpus"], p["gpus"], p["source"]) for p in fabric["profiles"]] == [
        ("lab[01-02]", 16, 0, "preset"),
        ("lab[03-04]", 32, 0, "preset"),
    ]


def test_a_local_preset_counts_the_gpus_of_its_topology() -> None:
    topology = {
        "gpu_vendor": "nvidia",
        "nic_env": "UCX_NET_DEVICES",
        "numa": {"0": "0-7"},
        "gpus": [{"numa": 0}, {"numa": 0}],
    }
    with patch(LOADER, return_value=_loaded(lab_preset(topology=topology))):
        data = contract.gather_fabric(runner=Recorder("", ""), preset="lab")

    assert [p["gpus"] for p in fabric_of(data)["profiles"]] == [2, 2]


def test_a_local_preset_with_a_switch_map_uses_it() -> None:
    switches = {"lab01": "swA", "lab02": "swA", "lab03": "swB", "lab04": "swB"}
    with patch(LOADER, return_value=_loaded(lab_preset(switches=switches))):
        data = contract.gather_fabric(runner=Recorder("", ""), preset="lab")

    fabric = fabric_of(data)
    assert fabric["source"] == "preset-switches"
    assert [g["id"] for g in fabric["groups"]] == ["swA", "swB"]


def test_an_unknown_preset_is_an_error_answer() -> None:
    runner = Recorder("", "")
    data = contract.gather_fabric(runner=runner, preset="no-such-preset")

    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert "no-such-preset" in data["error"]
    assert "fabric" not in data
    assert runner.calls == []


def test_state_is_one_sinfo_call_with_every_host_in_a_bucket() -> None:
    runner = synth("cells23")
    data = contract.gather_fabric(runner=runner, state=True, now=lambda: FIXED_NOW)

    assert runner.calls == [SINFO_CMD]
    assert set(data) == {"schema", "fabric_version", "states", "taken_at"}
    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert data["fabric_version"] == 1
    assert data["taken_at"] == "2026-01-01T00:00:00Z"
    hosts = [host for text in data["states"].values() for host in expand_hostlist(text)]
    assert len(hosts) == len(set(hosts)) == 4248


def test_state_stamps_the_clock_by_default() -> None:
    data = contract.gather_fabric(runner=synth("lab4"), state=True)

    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", data["taken_at"])


def test_state_of_a_local_preset_is_empty_with_a_note() -> None:
    runner = Recorder(AssertionError("no scontrol"), AssertionError("no sinfo"))
    with patch(LOADER, return_value=_loaded(lab_preset())):
        data = contract.gather_fabric(
            runner=runner, preset="lab", state=True, now=lambda: FIXED_NOW
        )

    assert runner.calls == []
    assert data["states"] == {}
    assert data["fabric_version"] == 1
    assert data["taken_at"] == "2026-01-01T00:00:00Z"
    assert "state" in data["note"]


def test_state_with_a_failing_sinfo_is_an_unavailable_answer() -> None:
    data = contract.gather_fabric(runner=Recorder("", failing(SINFO_CMD)), state=True)

    assert data["available"] is False
    assert "sinfo" in data["note"]


def test_state_of_sinfo_text_with_no_host_is_an_unavailable_answer() -> None:
    data = contract.gather_fabric(runner=Recorder("", "garbage line\n"), state=True)

    assert data["available"] is False
    assert "sinfo" in data["note"]
    assert "states" not in data


def test_malformed_scontrol_text_is_noted_and_the_fabric_is_flat() -> None:
    runner = Recorder("SwitchName=x\n", sinfo_text(SHAPES["lab4"]))
    data = contract.gather_fabric(runner=runner)

    fabric = fabric_of(data)
    assert fabric["source"] == "flat"
    assert fabric["notes"] == [
        "The scheduler's switch tree could not be read: topology line 1: switch 'x' has no Level"
    ]


def test_scontrol_text_with_no_leaf_switch_falls_back_to_the_preset_map() -> None:
    switches = {"lab01": "swA", "lab02": "swA", "lab03": "swB", "lab04": "swB"}
    runner = Recorder("SwitchName=s1 Level=1 Switches=s0\n", sinfo_text(SHAPES["lab4"]))
    with patch(LOADER, return_value=_loaded({"scheduler": "slurm", "switches": switches})):
        data = contract.gather_fabric(runner=runner, preset="lab")

    fabric = fabric_of(data)
    assert fabric["source"] == "preset-switches"
    assert fabric["notes"] == [
        "The scheduler printed no switch tree.",
        "The preset's switches map stands in for it.",
    ]


def test_scontrol_text_with_no_leaf_switch_is_flat_without_a_preset_map() -> None:
    runner = Recorder("SwitchName=s1 Level=1 Switches=s0\n", sinfo_text(SHAPES["lab4"]))
    fabric = fabric_of(contract.gather_fabric(runner=runner))

    assert fabric["source"] == "flat"
    assert fabric["notes"] == ["The scheduler printed no switch tree."]


def test_a_switch_map_host_the_scheduler_does_not_list_is_noted() -> None:
    switches = {f"lab0{i}": "swA" for i in range(1, 6)}
    switches["lab06"] = "swB"
    preset = {"scheduler": "slurm", "switches": switches}
    runner = Recorder("", sinfo_text(SHAPES["lab4"]))
    with patch(LOADER, return_value=_loaded(preset)):
        fabric = fabric_of(contract.gather_fabric(runner=runner, preset="lab"))

    assert fabric["source"] == "preset-switches"
    assert fabric["hosts"] == "lab[01-06]"
    assert fabric["notes"][-1] == "The switches map lists 2 hosts that the scheduler does not list."


def test_a_switch_map_host_the_preset_does_not_list_is_noted() -> None:
    switches = {f"lab0{i}": "swA" for i in range(1, 5)}
    switches["lab09"] = "swB"
    with patch(LOADER, return_value=_loaded(lab_preset(switches=switches))):
        fabric = fabric_of(contract.gather_fabric(preset="lab"))

    assert fabric["source"] == "preset-switches"
    assert fabric["notes"] == ["The switches map lists 1 host that the preset does not list."]


def test_a_switch_map_that_matches_the_hosts_adds_no_note() -> None:
    switches = {f"lab0{i}": "swA" for i in range(1, 5)}
    with patch(LOADER, return_value=_loaded(lab_preset(switches=switches))):
        fabric = fabric_of(contract.gather_fabric(preset="lab"))

    assert fabric["notes"] == []


def compact_size(data: dict[str, Any]) -> int:
    return len(json.dumps(data, separators=(",", ":")).encode("utf-8"))


def test_twenty_thousand_hosts_stay_under_300_kb() -> None:
    shape = Shape(
        name="hall20k",
        cells=(Segment(100, 20, 10, 4, "gpu"),),
        top=True,
        topology=True,
    )
    data = contract.gather_fabric(runner=Recorder(topology_text(shape), sinfo_text(shape)))

    assert len(expand_hostlist(fabric_of(data)["hosts"])) == 20000
    assert compact_size(data) < 300_000


def test_fifty_thousand_hosts_stay_under_750_kb() -> None:
    data = contract.gather_fabric(runner=synth("huge50k"))

    assert compact_size(data) < 750_000


def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def _slurm_from(monkeypatch: pytest.MonkeyPatch, name: str) -> Recorder:
    runner = synth(name)
    monkeypatch.setattr(slurm, "_default_runner", runner)
    return runner


def test_the_cli_prints_compact_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, "cells23")
    _crab(monkeypatch, "fabric", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    assert '": ' not in out
    data = json.loads(out)
    assert data["scheduler"] == "slurm"
    assert data["fabric"]["source"] == "slurm-topology"


def test_the_cli_prints_a_human_summary(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, "cells23")
    _crab(monkeypatch, "fabric")

    out = capsys.readouterr().out
    assert "4248" in out
    assert "slurm-topology" in out
    assert "leaf: 396" in out
    assert "level1: 23" in out
    assert "level2: 1" in out
    assert "4 GPUs" in out
    assert not out.lstrip().startswith("{")


def test_the_cli_prints_the_notes_of_a_flat_fabric(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, "lab4")
    _crab(monkeypatch, "fabric")

    out = capsys.readouterr().out
    assert "flat" in out
    assert "no switch tree" in out


def test_the_cli_prints_one_line_per_state_bucket(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, "cells23")
    _crab(monkeypatch, "fabric", "--state")

    lines = capsys.readouterr().out.splitlines()
    counts = {line.split(":")[0].strip(): int(line.split(":")[1].split()[0]) for line in lines}
    assert sum(counts.values()) == 4248
    assert "allocated" in counts
    assert all(count > 0 for count in counts.values())


def test_the_cli_prints_state_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, "lab4")
    _crab(monkeypatch, "fabric", "--state", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    data = json.loads(out)
    assert data["fabric_version"] == 1
    assert "taken_at" in data


def test_the_cli_fabric_of_a_local_preset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with patch(LOADER, return_value=_loaded(lab_preset())):
        _crab(monkeypatch, "fabric", "-p", "lab", "--json")

    data = json.loads(capsys.readouterr().out)
    assert data["scheduler"] == "local"
    assert data["fabric"]["hosts"] == "lab[01-04]"


def test_the_cli_fails_on_an_unknown_preset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "fabric", "-p", "no-such-preset", "--json")

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert "no-such-preset" in json.loads(captured.out)["error"]
    assert "no-such-preset" in captured.err


def fixture_payloads() -> dict[str, dict[str, Any]]:
    """The four committed fixtures as fresh `gather_fabric` output on the synthetic text."""
    lab = from_preset(
        {"scheduler": "local", "hosts": [f"lab{i:02d}:32" for i in range(1, 5)]}, "lab"
    )
    with patch(LOADER, return_value={"settings": lab}):
        lab_static = contract.gather_fabric(preset="lab")
        lab_state = contract.gather_fabric(preset="lab", state=True, now=lambda: FIXED_NOW)
    cells = SHAPES["cells23"]
    payloads = {
        "lab4": lab_static,
        "lab4.state": lab_state,
        "cells23": contract.gather_fabric(runner=synth("cells23")),
        "cells23.state": contract.gather_fabric(
            runner=Recorder(topology_text(cells), sinfo_text(cells)),
            state=True,
            now=lambda: FIXED_NOW,
        ),
    }
    for name in ("dfly", "torus"):
        shape = SHAPES[name]
        with patch(LOADER, return_value=_loaded(preset_for(shape), name)):
            payloads[name] = contract.gather_fabric(runner=synth(name), preset=name)
            payloads[f"{name}.state"] = contract.gather_fabric(
                runner=synth(name), preset=name, state=True, now=lambda: FIXED_NOW
            )
    hidden = SHAPES["hidden7k"]
    payloads["hidden7k"] = contract.gather_fabric(runner=HiddenRunner(hidden))
    payloads["hidden7k.state"] = contract.gather_fabric(
        runner=HiddenRunner(hidden, own_jobs=[OwnJob("1000001", "crab_osu", "node[0001-0002]")]),
        state=True,
        user="alice",
        now=lambda: FIXED_NOW,
    )
    return payloads


@pytest.mark.parametrize(
    "name",
    [
        "lab4",
        "lab4.state",
        "cells23",
        "cells23.state",
        "dfly",
        "dfly.state",
        "torus",
        "torus.state",
        "hidden7k",
        "hidden7k.state",
    ],
)
def test_the_committed_fixtures_match_fresh_output(name: str) -> None:
    fresh = fixture_payloads()[name]
    path = FIXTURES / f"{name}.json"
    if os.environ.get("CRAB_UPDATE_FIXTURES") == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == fresh
