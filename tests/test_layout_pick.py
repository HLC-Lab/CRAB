"""The pre-submit node pick for a `layout` with switch labels (ADR-050).

`SlurmScheduler.usable_nodes` reads `sinfo`; `pick_layout_nodes` places the groups and the
engine names them in the submitted header. Every Slurm command goes through a fake runner:
nothing here talks to a real cluster.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from crab.cli.main import cli_router
from crab.core.allocation.pick import (
    LayoutPick,
    directive_texts,
    partition_from,
    pick_layout_nodes,
    sets_nodelist,
)
from crab.core.engine import Engine
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.core.execution.settings import ExecutionSettings
from crab.log import CrabLogger
from settings_fixtures import slurm_settings

LOADER = "crab.cli.orchestrator.load_environment_config"

# Two leaves under one top switch: leaf-a1 holds node001-002, leaf-a2 holds node003-004.
TOPOLOGY = """\
SwitchName=cell-a Level=1 Nodes= Switches=leaf-a1,leaf-a2
SwitchName=leaf-a1 Level=0 Nodes=node[001-002]
SwitchName=leaf-a2 Level=0 Nodes=node[003-004]
"""

NEAR_LAYOUT: dict[str, Any] = {
    "groups": {
        "A": {"nodes": 1, "switch": "s1"},
        "B": {"nodes": 1, "switch": "s2"},
    },
    "switches": {"s2": {"from": "s1", "distance": "near"}},
}


class _FakeSlurm:
    """A scheduler command runner: answers scontrol and sinfo, records every argv."""

    def __init__(
        self,
        topology: str | BaseException | None = TOPOLOGY,
        nodes: str | BaseException = "",
    ) -> None:
        self.topology = topology
        self.nodes = nodes
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(list(cmd))
        if cmd[:3] == ["scontrol", "show", "topology"]:
            if isinstance(self.topology, BaseException):
                raise self.topology
            return self.topology or ""
        if cmd[:3] == ["sinfo", "-h", "-N"]:
            if isinstance(self.nodes, BaseException):
                raise self.nodes
            return self.nodes
        raise FileNotFoundError(cmd[0])


def _scheduler(runner: _FakeSlurm | None = None) -> SlurmScheduler:
    return SlurmScheduler(CrabLogger(), "/", runner=runner or _FakeSlurm())


def _engine() -> Engine:
    log = MagicMock()
    log.info = MagicMock()
    log.warning = MagicMock()
    log.error = MagicMock()
    return Engine(logger=log)


def _config(tmp_path: Path, layout: dict[str, Any], **options: Any) -> dict[str, Any]:
    return {
        "global_options": {
            "numnodes": 2,
            "datapath": str(tmp_path),
            "layout": layout,
            **options,
        },
        "experiments": {},
    }


def _run_submit(
    tmp_path: Path,
    config: dict[str, Any],
    settings: ExecutionSettings,
    runner: _FakeSlurm,
) -> tuple[Engine, dict[str, Any], list[list[str]]]:
    """Run the orchestrator with a fake-scheduler scheduler and a spied `sbatch`."""
    engine = _engine()
    scheduler = SlurmScheduler(engine.log, "/", runner=runner)
    submitted: list[list[str]] = []

    def fake_check_output(cmd: list[str], **kwargs: Any) -> str:
        submitted.append(list(cmd))
        return "Submitted batch job 7"

    with (
        patch("crab.core.engine.scheduler_for", return_value=scheduler),
        patch("subprocess.check_output", fake_check_output),
    ):
        result = engine._run_orchestrator(config, {"CRAB_SYSTEM": "sys"}, settings=settings)
    return engine, result, submitted


def _job_script(result: dict[str, Any]) -> str:
    return (Path(result["data_dir"]) / "crab_job.sh").read_text()


# -- sinfo: expansion, state flags, filtering and order ---------------------------------------


def test_usable_nodes_expands_dedupes_filters_and_orders() -> None:
    runner = _FakeSlurm(
        nodes="\n".join(
            [
                "node[005-006]|idle",
                "node004|mix",
                "node003|alloc",
                "node005|idle",
                "node002|down*",
                "node001|drain~",
                "node007|pow_dn$",
                "node008|fail@",
                "node009|maint#",
                "node010|resv!",
                "node011|unk%",
                "node012|boot^",
                "node013|powered-down-",
            ]
        )
    )

    assert _scheduler(runner).usable_nodes() == [
        ("node005", "idle"),
        ("node006", "idle"),
        ("node004", "mix"),
        ("node003", "alloc"),
    ]
    assert runner.calls == [["sinfo", "-h", "-N", "-o", "%N|%t"]]


def test_usable_nodes_asks_for_one_partition() -> None:
    runner = _FakeSlurm(nodes="node001|idle\n")

    assert _scheduler(runner).usable_nodes("gpu") == [("node001", "idle")]
    assert runner.calls == [["sinfo", "-h", "-N", "-o", "%N|%t", "-p", "gpu"]]


def test_usable_nodes_reports_a_missing_sinfo() -> None:
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    with pytest.raises(FileNotFoundError):
        _scheduler(runner).usable_nodes()


# -- the pick itself --------------------------------------------------------------------------


def test_the_pick_puts_idle_nodes_first_and_names_the_leaf() -> None:
    runner = _FakeSlurm(nodes="node003|idle\nnode002|idle\nnode001|alloc\nnode004|mix\n")
    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
    )

    assert pick.met is True
    assert pick.groups == {"A": ["node003"], "B": ["node002"]}
    assert pick.nodelist() == "node003,node002"
    assert pick.facts == "slurm"
    assert pick.all_idle() is True
    assert pick.group_lines() == [
        "layout: group A -> node003 (leaf leaf-a2, above cell-a)",
        "layout: group B -> node002 (leaf leaf-a1, above cell-a)",
    ]
    assert pick.to_json() == {
        "groups": {"A": ["node003"], "B": ["node002"]},
        "met": True,
        "reasons": [],
        "states": {"node003": "idle", "node002": "idle"},
        "facts": "slurm",
    }


def test_the_pick_prefers_idle_nodes_over_a_more_compact_busy_placement() -> None:
    topology = TOPOLOGY + (
        "SwitchName=cell-b Level=1 Nodes= Switches=leaf-b1,leaf-b2\n"
        "SwitchName=leaf-b1 Level=0 Nodes=node[005-006]\n"
        "SwitchName=leaf-b2 Level=0 Nodes=node[007-008]\n"
        "SwitchName=top Level=2 Nodes= Switches=cell-a,cell-b\n"
    )
    # cell-a comes first but only its busy nodes fit; cell-b fits with idle nodes alone.
    runner = _FakeSlurm(
        topology=topology,
        nodes="node005|idle\nnode007|idle\nnode001|alloc\nnode003|mix\n",
    )
    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
    )

    assert pick.met is True
    assert sorted(pick.hosts()) == ["node005", "node007"]
    assert pick.all_idle() is True


def test_the_pick_reports_busy_nodes() -> None:
    runner = _FakeSlurm(nodes="node001|alloc\nnode003|mix\n")  # leaf-a1 and leaf-a2
    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
    )

    assert pick.met is True
    assert pick.all_idle() is False
    assert "node003 (mix)" in pick.node_note()
    assert "node001 (alloc)" in pick.node_note()


def test_the_pick_falls_back_to_the_preset_switch_map() -> None:
    settings = slurm_settings(switches={"node001": "leaf-a1", "node002": "leaf-a2"})
    runner = _FakeSlurm(
        topology=FileNotFoundError("scontrol"), nodes="node001|idle\nnode002|idle\n"
    )

    pick = pick_layout_nodes(_scheduler(runner), settings, {"numnodes": 2, "layout": NEAR_LAYOUT})

    assert pick.met is True
    assert pick.facts == "preset"
    assert pick.nodelist() == "node001,node002"
    assert pick.group_lines() == [
        "layout: group A -> node001 (leaf leaf-a1)",
        "layout: group B -> node002 (leaf leaf-a2)",
    ]


def test_a_pick_without_facts_refuses_the_labels() -> None:
    runner = _FakeSlurm(topology=None, nodes="node001|idle\nnode002|idle\n")

    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
    )

    assert pick.met is False
    assert pick.facts is None
    assert pick.reasons == [
        "switch labels need switch facts (the scheduler's topology or the preset's switches map)"
    ]
    assert runner.calls == [["scontrol", "show", "topology"]]  # no facts: sinfo is not asked


def test_a_pick_without_sinfo_is_a_note_not_a_crash() -> None:
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
    )

    assert pick.met is False
    assert pick.unavailable is not None
    assert "sinfo" in pick.reasons[0]


# -- sbatch directive parsing -----------------------------------------------------------------


def test_partition_is_the_users_then_the_presets() -> None:
    preset = {"system_sbatch": ["--partition=preset-part"]}
    assert partition_from(preset) == "preset-part"
    assert partition_from({**preset, "sbatch_directives": ["-p user-part"]}) == "user-part"
    assert partition_from({"sbatch_directives": ["--account=x"]}) is None


def test_a_user_nodelist_or_w_is_recognized() -> None:
    assert sets_nodelist({"sbatch_directives": ["--nodelist=node001"]}) is True
    assert sets_nodelist({"sbatch_directives": ["-w node001"]}) is True
    assert sets_nodelist({"sbatch_directives": {"nodelist": "node001"}}) is True
    assert sets_nodelist({"sbatch_directives": ["--partition=x"]}) is False
    assert directive_texts({"exclusive": True, "account": "x", "nice": False}) == [
        "--exclusive",
        "--account=x",
    ]


# -- the submit path --------------------------------------------------------------------------


def test_a_met_pick_is_named_in_the_submitted_header(tmp_path: Path) -> None:
    runner = _FakeSlurm(nodes="node003|idle\nnode002|idle\nnode001|alloc\nnode004|mix\n")
    config = _config(tmp_path, NEAR_LAYOUT)

    engine, result, submitted = _run_submit(tmp_path, config, slurm_settings(), runner)

    script = _job_script(result)
    assert "#SBATCH --nodelist=node003,node002" in script
    assert len(submitted) == 1  # one sbatch call
    assert "sbatch_directives" not in config["global_options"]  # the config is not changed
    pick = json.loads((Path(result["data_dir"]) / "layout_pick.json").read_text())
    assert pick == {
        "groups": {"A": ["node003"], "B": ["node002"]},
        "met": True,
        "reasons": [],
        "states": {"node003": "idle", "node002": "idle"},
        "facts": "slurm",
    }
    infos = [call.args[0] for call in engine.log.info.call_args_list]
    assert "layout: group A -> node003 (leaf leaf-a2, above cell-a)" in infos
    assert "layout: every picked node is idle" in infos


def test_a_user_nodelist_skips_the_pick(tmp_path: Path) -> None:
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")
    config = _config(tmp_path, NEAR_LAYOUT, sbatch_directives=["-w node009"])

    _, result, _ = _run_submit(tmp_path, config, slurm_settings(), runner)

    assert "#SBATCH -w node009" in _job_script(result)
    assert "#SBATCH --nodelist=" not in _job_script(result)
    assert runner.calls == []  # neither scontrol nor sinfo was asked
    assert not (Path(result["data_dir"]) / "layout_pick.json").exists()


def test_a_strict_unmet_pick_submits_nothing(tmp_path: Path) -> None:
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")  # one leaf only
    config = _config(tmp_path, NEAR_LAYOUT)
    engine = _engine()
    scheduler = SlurmScheduler(engine.log, "/", runner=runner)
    submitted: list[list[str]] = []

    def fake_check_output(cmd: list[str], **kwargs: Any) -> str:
        submitted.append(list(cmd))
        return "Submitted batch job 7"

    with (
        patch("crab.core.engine.scheduler_for", return_value=scheduler),
        patch("subprocess.check_output", fake_check_output),
        pytest.raises(RuntimeError, match="nothing was submitted") as error,
    ):
        engine._run_orchestrator(config, {"CRAB_SYSTEM": "sys"}, settings=slurm_settings())

    assert "no two leaf switches" in str(error.value)
    assert submitted == []  # sbatch was never called
    data = list(tmp_path.rglob("layout_pick.json"))
    assert len(data) == 1
    pick = json.loads(data[0].read_text())
    assert pick["met"] is False
    assert pick["reasons"]


def test_a_non_strict_unmet_pick_submits_without_a_nodelist(tmp_path: Path) -> None:
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")
    config = _config(tmp_path, {**NEAR_LAYOUT, "strict": False})

    engine, result, submitted = _run_submit(tmp_path, config, slurm_settings(), runner)

    script = _job_script(result)
    assert "#SBATCH --nodelist" not in script
    assert len(submitted) == 1
    pick = json.loads((Path(result["data_dir"]) / "layout_pick.json").read_text())
    assert pick["met"] is False
    assert pick["reasons"]
    warnings = [call.args[0] for call in engine.log.warning.call_args_list]
    assert any("Layout not met" in message for message in warnings)


def test_the_submit_path_makes_no_pick_without_labels(tmp_path: Path) -> None:
    runner = _FakeSlurm(nodes="node001|idle\n")
    config = _config(tmp_path, {"groups": {"A": {"nodes": 2}}})

    _, result, _ = _run_submit(tmp_path, config, slurm_settings(), runner)

    assert runner.calls == []
    assert not (Path(result["data_dir"]) / "layout_pick.json").exists()
    assert "#SBATCH --nodelist" not in _job_script(result)


# -- the job start records a strict failure ---------------------------------------------------


def test_a_strict_job_start_failure_still_writes_crab_run_json(tmp_path: Path) -> None:
    layout = {
        "groups": {
            "A": {"nodes": 1, "switch": "s1"},
            "B": {"nodes": 1, "switch": "s2"},
        },
        "switches": {"s2": {"from": "s1", "distance": "far"}},  # the fabric is one switch deep
    }
    config = {
        "global_options": {"numnodes": 2, "layout": layout},
        "experiments": {"e": {"apps": {}}},
    }
    engine = _engine()

    with (
        patch.object(SlurmScheduler, "node_list", return_value=["node001", "node002"]),
        patch.object(SlurmScheduler, "topology_text", return_value=TOPOLOGY),
        pytest.raises(RuntimeError, match="node layout could not be met"),
    ):
        engine._run_worker(config, {}, str(tmp_path), settings=slurm_settings())

    data = json.loads((tmp_path / "crab_run.json").read_text())
    assert data["layout"]["met"] is False
    assert data["layout"]["reasons"]
    assert data["layout"]["facts"] == "slurm"


# -- validate reports the pick ----------------------------------------------------------------


def _validate_config(tmp_path: Path) -> str:
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {"numnodes": 2, "layout": NEAR_LAYOUT},
                "experiments": {"e": {"apps": {}}},
            }
        )
    )
    return str(path)


def _run_validate(monkeypatch: pytest.MonkeyPatch, path: str, runner: _FakeSlurm) -> None:
    loaded = {"env": {}, "sbatch": [], "header": [], "settings": slurm_settings()}
    scheduler = SlurmScheduler(CrabLogger(), "/", runner=runner)
    monkeypatch.setattr(sys, "argv", ["crab", "validate", "-p", "lab", path])
    with (
        patch(LOADER, return_value=loaded),
        patch("crab.cli.validate._slurm_scheduler", return_value=scheduler),
    ):
        cli_router()


def test_validate_prints_the_picked_hosts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(nodes="node003|idle\nnode001|idle\n")

    _run_validate(monkeypatch, path, runner)

    captured = capsys.readouterr()
    assert captured.out.startswith(f"ok: {path}\n")
    assert "layout: group A -> node003 (leaf leaf-a2, above cell-a)" in captured.out
    assert "layout: group B -> node001 (leaf leaf-a1, above cell-a)" in captured.out
    assert runner.calls == [
        ["scontrol", "show", "topology"],
        ["sinfo", "-h", "-N", "-o", "%N|%t"],
    ]


def test_validate_without_sinfo_is_still_ok(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    _run_validate(monkeypatch, path, runner)

    captured = capsys.readouterr()
    assert f"ok: {path}" in captured.out
    assert "layout: could not read the cluster's nodes" in captured.out


def test_a_pick_record_keeps_the_layout_order() -> None:
    """The record lists every group in the layout's order, even one with no host."""
    from crab.core.allocation.layout import parse_layout

    layout_pick = LayoutPick(
        layout=parse_layout(NEAR_LAYOUT, "global_options"),
        groups={"B": ["node002"], "A": ["node001"]},
        met=True,
        reasons=[],
        states={"node001": "idle", "node002": "idle"},
        facts="slurm",
        group_switches={"A": ("leaf-a1", "cell-a"), "B": ("leaf-a2", "cell-a")},
    )
    assert layout_pick.to_json()["groups"] == {"A": ["node001"], "B": ["node002"]}
