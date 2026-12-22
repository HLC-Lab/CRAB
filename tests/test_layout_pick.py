"""The pre-submit node pick for a `layout` with switch labels (ADR-050).

`SlurmScheduler.usable_nodes` reads `sinfo`; `pick_layout_nodes` places the groups and the
engine names them in the submitted header. Every Slurm command goes through a fake runner:
nothing here talks to a real cluster.
"""

from __future__ import annotations

import json
import math
import sys
import time
from collections.abc import Iterator
from datetime import datetime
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
from settings_fixtures import LOCAL_DIRECT, slurm_settings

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

# Two cells of two leaves each: cell-a (node001-004) comes first, cell-b (node005-008) next.
CELLS_TOPOLOGY = TOPOLOGY + (
    "SwitchName=cell-b Level=1 Nodes= Switches=leaf-b1,leaf-b2\n"
    "SwitchName=leaf-b1 Level=0 Nodes=node[005-006]\n"
    "SwitchName=leaf-b2 Level=0 Nodes=node[007-008]\n"
    "SwitchName=top Level=2 Nodes= Switches=cell-a,cell-b\n"
)

# A fixed clock and squeue end times derived from it: tests never read the real time.
NOW = 1_700_000_000.0


@pytest.fixture(autouse=True)
def cluster_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The cluster's local time zone is Europe/Rome (UTC+1 in winter), whatever this machine uses."""
    monkeypatch.setenv("TZ", "Europe/Rome")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def _end(offset: float) -> str:
    """A squeue `%e` end time `offset` seconds after NOW, in Slurm's ISO format."""
    return datetime.fromtimestamp(NOW + offset).isoformat()


def _end_with_offset(offset: float) -> str:
    """The same instant as `_end(offset)`, as `expected_start` prints it: with the UTC offset."""
    return datetime.fromtimestamp(NOW + offset).astimezone().isoformat(timespec="seconds")


def _all_busy(first: int = 1, last: int = 8) -> str:
    """Every node in the range allocated, in scheduler order."""
    return "".join(f"node{number:03d}|alloc\n" for number in range(first, last + 1))


class _FakeSlurm:
    """A scheduler command runner: answers scontrol, sinfo and squeue, records every argv."""

    def __init__(
        self,
        topology: str | BaseException | None = TOPOLOGY,
        nodes: str | BaseException = "",
        ends: str | BaseException = "",
    ) -> None:
        self.topology = topology
        self.nodes = nodes
        self.ends = ends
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
        if cmd[:7] == ["squeue", "-a", "-h", "-t", "R,CG", "-o", "%N|%e"]:
            if isinstance(self.ends, BaseException):
                raise self.ends
            return self.ends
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


# -- squeue end times: hostlists, several jobs per node, unknown ends --------------------------


def test_node_free_times_expands_hostlists_and_takes_the_latest_end() -> None:
    runner = _FakeSlurm(
        ends="\n".join(
            [
                f"node[001-002]|{_end(600)}",
                f"node001|{_end(1800)}",
                "node003|N/A",
                "node004|Unknown",
                f"node005,gpu01|{_end(60)}",
            ]
        )
        + "\n"
    )

    times = _scheduler(runner).node_free_times()

    assert times["node001"] == NOW + 1800  # the later of its two jobs
    assert times["node002"] == NOW + 600
    assert times["node003"] == math.inf  # no end time: never free
    assert times["node004"] == math.inf
    assert times["node005"] == NOW + 60
    assert times["gpu01"] == NOW + 60
    assert runner.calls == [["squeue", "-a", "-h", "-t", "R,CG", "-o", "%N|%e"]]


def test_node_free_times_is_empty_when_squeue_fails() -> None:
    runner = _FakeSlurm(ends=FileNotFoundError("squeue"))

    assert _scheduler(runner).node_free_times() == {}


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
        "expected_start": None,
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


def test_the_pick_takes_the_placement_that_starts_earliest() -> None:
    # No idle nodes. cell-a comes first and fits, but its nodes free in 20 h; cell-b frees in 1 h.
    runner = _FakeSlurm(
        topology=CELLS_TOPOLOGY,
        nodes=_all_busy(),
        ends=f"node[001-004]|{_end(20 * 3600)}\nnode[005-008]|{_end(3600)}\n",
    )

    with patch("crab.core.allocation.pick.time.time", return_value=NOW):
        pick = pick_layout_nodes(
            _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
        )
        note = pick.node_note()

    assert pick.met is True
    assert sorted(pick.hosts()) == ["node005", "node007"]  # the cell-b placement
    assert pick.expected_start == pytest.approx(NOW + 3600)
    assert "expected free in about 1 h" in note
    assert "node005 (alloc)" in note
    assert pick.to_json()["expected_start"] == _end_with_offset(3600)
    assert pick.to_json()["expected_start"].endswith("+01:00")  # 2023-11-14, Rome in winter


def test_a_failed_squeue_keeps_the_old_busy_placement() -> None:
    runner = _FakeSlurm(
        nodes="node001|alloc\nnode003|mix\n",
        ends=FileNotFoundError("squeue"),
    )

    with patch("crab.core.allocation.pick.time.time", return_value=NOW):
        pick = pick_layout_nodes(
            _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
        )
        note = pick.node_note()

    assert pick.met is True
    assert sorted(pick.hosts()) == ["node001", "node003"]  # today's first fitting cell
    assert pick.expected_start is None
    assert note == "layout: the job will wait for busy nodes: node003 (mix), node001 (alloc)"


def test_a_node_with_no_end_time_is_never_the_earliest() -> None:
    runner = _FakeSlurm(
        topology=CELLS_TOPOLOGY,
        nodes=_all_busy(),
        ends=f"node[001-004]|N/A\nnode[005-008]|{_end(3600)}\n",
    )

    with patch("crab.core.allocation.pick.time.time", return_value=NOW):
        pick = pick_layout_nodes(
            _scheduler(runner), slurm_settings(), {"numnodes": 2, "layout": NEAR_LAYOUT}
        )

    assert pick.met is True
    assert sorted(pick.hosts()) == ["node005", "node007"]
    assert pick.expected_start == pytest.approx(NOW + 3600)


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
        "switch labels and within need switch facts (the scheduler's topology or the preset's "
        "switches map)"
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
    assert sets_nodelist({"sbatch_directives": ["--switches=2@01:00:00"]}) is True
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
        "expected_start": None,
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


def _run_validate(
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    runner: _FakeSlurm,
    *flags: str,
    settings: ExecutionSettings | None = None,
) -> None:
    loaded = {"env": {}, "sbatch": [], "header": [], "settings": settings or slurm_settings()}
    scheduler = SlurmScheduler(CrabLogger(), "/", runner=runner)
    monkeypatch.setattr(sys, "argv", ["crab", "validate", "-p", "lab", path, *flags])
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


def _validate_config_non_strict(tmp_path: Path) -> str:
    path = tmp_path / "config_non_strict.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {
                    "numnodes": 2,
                    "layout": {**NEAR_LAYOUT, "strict": False},
                },
                "experiments": {"e": {"apps": {}}},
            }
        )
    )
    return str(path)


def test_validate_without_sinfo_is_ok_when_the_layout_is_not_strict(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config_non_strict(tmp_path)
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    _run_validate(monkeypatch, path, runner)

    captured = capsys.readouterr()
    assert f"ok: {path}" in captured.out
    assert "layout: could not read the cluster's nodes" in captured.out


def test_validate_without_sinfo_is_an_error_when_the_layout_is_strict(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # `crab run` refuses a strict layout whose pick is unavailable, so validate says so too.
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    with pytest.raises(SystemExit) as exit_info:
        _run_validate(monkeypatch, path, runner)

    assert exit_info.value.code == 1
    err = capsys.readouterr().err
    assert "crab: the job's node layout cannot be met, so crab run would submit nothing: " in err
    assert "could not read the cluster's nodes" in err


def test_validate_json_says_not_ok_for_a_strict_unmet_pick_with_the_run_sentence(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")  # one leaf only

    with pytest.raises(SystemExit) as exit_info:
        _run_validate(monkeypatch, path, runner, "--json")

    assert exit_info.value.code == 1
    report = json.loads(capsys.readouterr().out)
    pick = report["layout_pick"]
    assert pick["met"] is False and pick["reasons"]
    assert report["ok"] is False
    assert report["errors"] == [
        "the job's node layout cannot be met, so crab run would submit nothing: "
        + "; ".join(pick["reasons"])
    ]
    assert not any(line.startswith("layout:") for line in report["warnings"])


def test_validate_json_keeps_a_non_strict_unmet_pick_a_warning(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config_non_strict(tmp_path)
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")

    _run_validate(monkeypatch, path, runner, "--json")

    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True and report["errors"] == []
    assert report["layout_pick"]["met"] is False
    assert any(line.startswith("layout: ") for line in report["warnings"])


def test_crab_run_refuses_a_strict_unmet_layout_with_one_clean_message(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    from crab.cli.orchestrator import execute_orchestrator

    monkeypatch.chdir(tmp_path)
    config_path = tmp_path / "config.json"
    config_path.write_text(
        json.dumps(
            {
                "global_options": {"numnodes": 2, "datapath": str(tmp_path), "layout": NEAR_LAYOUT},
                "experiments": {},
            }
        )
    )
    preset = {"env": {}, "sbatch": [], "header": [], "settings": slurm_settings()}
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\n")  # one leaf only
    scheduler = SlurmScheduler(CrabLogger(), "/", runner=runner)
    submitted: list[list[str]] = []

    def fake_check_output(cmd: list[str], **kwargs: Any) -> str:
        submitted.append(list(cmd))
        return "Submitted batch job 7"

    with (
        patch(LOADER, return_value=preset),
        patch("crab.setup.memory.get_all_receipts", return_value={}),
        patch("crab.core.engine.scheduler_for", return_value=scheduler),
        patch("subprocess.check_output", fake_check_output),
        pytest.raises(SystemExit) as exit_info,
    ):
        execute_orchestrator(str(config_path), "lab", as_json=True)

    assert exit_info.value.code == 1
    err = capsys.readouterr().err
    assert "the job's node layout could not be met, so nothing was submitted: " in err
    assert "Traceback" not in err
    assert submitted == []
    # One line for one refusal: the FATAL line, not an ERROR line with the same reason first.
    assert "Layout not met" not in err
    assert err.count("no two leaf switches") == 1


def test_validate_prints_the_expected_wait(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(
        nodes="node001|alloc\nnode003|mix\n",
        ends=f"node[001-004]|{_end(3600)}\n",
    )

    with patch("crab.core.allocation.pick.time.time", return_value=NOW):
        _run_validate(monkeypatch, path, runner)

    captured = capsys.readouterr()
    assert "layout: the job will wait for busy nodes (expected free in about 1 h):" in captured.out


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


def test_validate_json_reports_the_pick(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(nodes="node003|idle\nnode001|idle\n")

    _run_validate(monkeypatch, path, runner, "--json")

    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert "layout: group A -> node003 (leaf leaf-a2, above cell-a)" in report["warnings"]
    assert report["layout_pick"] == {
        "met": True,
        "unavailable": None,
        "reasons": [],
        "facts": "slurm",
        "all_idle": True,
        "busy": {},
        "expected_start": None,
        "groups": [
            {
                "name": "A",
                "hosts": "node003",
                "count": 1,
                "leaves": ["leaf-a2"],
                "above": ["cell-a"],
            },
            {
                "name": "B",
                "hosts": "node001",
                "count": 1,
                "leaves": ["leaf-a1"],
                "above": ["cell-a"],
            },
        ],
    }


def test_validate_json_compresses_hosts_and_lists_each_switch_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Group A has no switch label, so its two hosts may sit on different leaves.
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {
                    "numnodes": 3,
                    "layout": {"groups": {"A": {"nodes": 2}, "B": {"nodes": 1, "switch": "s1"}}},
                },
                "experiments": {"e": {"apps": {}}},
            }
        )
    )
    runner = _FakeSlurm(nodes="node001|idle\nnode002|idle\nnode003|idle\nnode004|idle\n")

    _run_validate(monkeypatch, str(path), runner, "--json")

    pick = json.loads(capsys.readouterr().out)["layout_pick"]
    assert pick["met"] is True
    assert pick["groups"] == [
        {
            "name": "A",
            "hosts": "node[002-003]",
            "count": 2,
            "leaves": ["leaf-a1", "leaf-a2"],
            "above": ["cell-a"],
        },
        {
            "name": "B",
            "hosts": "node001",
            "count": 1,
            "leaves": ["leaf-a1"],
            "above": ["cell-a"],
        },
    ]


def test_validate_json_reports_busy_nodes_and_the_expected_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    runner = _FakeSlurm(
        nodes="node001|alloc\nnode003|mix\n",
        ends=f"node[001-004]|{_end(3600)}\n",
    )

    with patch("crab.core.allocation.pick.time.time", return_value=NOW):
        _run_validate(monkeypatch, path, runner, "--json")

    pick = json.loads(capsys.readouterr().out)["layout_pick"]
    assert pick["met"] is True
    assert pick["all_idle"] is False
    assert pick["busy"] == {"node001": "alloc", "node003": "mix"}
    assert pick["expected_start"] == _end_with_offset(3600)
    assert pick["expected_start"].endswith("+01:00")


def test_validate_json_without_sinfo_lists_every_group_empty(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config_non_strict(tmp_path)
    runner = _FakeSlurm(nodes=FileNotFoundError("sinfo"))

    _run_validate(monkeypatch, path, runner, "--json")

    report = json.loads(capsys.readouterr().out)
    pick = report["layout_pick"]
    assert report["ok"] is True
    assert pick["met"] is False
    assert pick["unavailable"].startswith("could not read the cluster's nodes")
    assert pick["all_idle"] is False
    assert pick["groups"] == [
        {"name": name, "hosts": "", "count": 0, "leaves": [], "above": []} for name in ("A", "B")
    ]


def test_validate_json_has_no_pick_when_none_ran(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # A layout without switch labels runs no pick.
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {"numnodes": 2, "layout": {"groups": {"A": {"share": 100}}}},
                "experiments": {"e": {"apps": {}}},
            }
        )
    )

    _run_validate(monkeypatch, str(path), _FakeSlurm(), "--json")

    assert json.loads(capsys.readouterr().out)["layout_pick"] is None


def test_validate_json_names_the_preset_map_as_the_fact_source(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config(tmp_path)
    settings = slurm_settings(switches={"node001": "leaf-a1", "node002": "leaf-a2"})
    runner = _FakeSlurm(
        topology=FileNotFoundError("scontrol"), nodes="node001|idle\nnode002|idle\n"
    )

    _run_validate(monkeypatch, path, runner, "--json", settings=settings)

    pick = json.loads(capsys.readouterr().out)["layout_pick"]
    assert pick["met"] is True
    assert pick["facts"] == "preset"
    assert pick["groups"] == [
        {"name": "A", "hosts": "node001", "count": 1, "leaves": ["leaf-a1"], "above": []},
        {"name": "B", "hosts": "node002", "count": 1, "leaves": ["leaf-a2"], "above": []},
    ]


def test_validate_json_lists_a_partial_pick_and_is_not_idle_when_unmet(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _validate_config_non_strict(tmp_path)
    runner = _FakeSlurm(nodes="node001|idle\n")

    _run_validate(monkeypatch, path, runner, "--json")

    pick = json.loads(capsys.readouterr().out)["layout_pick"]
    assert pick["met"] is False
    assert pick["reasons"]
    assert pick["all_idle"] is False
    assert [(group["name"], group["hosts"]) for group in pick["groups"]] == [
        ("A", "node001"),
        ("B", ""),
    ]


def test_validate_json_has_no_pick_under_a_non_slurm_preset(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {
                    "numnodes": 1,
                    "layout": {"groups": {"A": {"nodes": 1, "switch": "s1"}}},
                },
                "experiments": {"e": {"apps": {}}},
            }
        )
    )
    runner = _FakeSlurm(nodes="node001|idle\n")

    _run_validate(monkeypatch, str(path), runner, "--json", settings=LOCAL_DIRECT)

    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["layout_pick"] is None
    assert runner.calls == []


# -- a `within` group alone runs the pick like a switch label ---------------------------------

WITHIN_LAYOUT: dict[str, Any] = {"groups": {"A": {"nodes": 3, "within": "near"}}}

# Cell-a has one idle node, cell-b three: only cell-b can hold the group.
WITHIN_NODES = "node001|idle\nnode005|idle\nnode006|idle\nnode007|idle\n"


def test_the_pick_runs_for_a_within_only_layout() -> None:
    runner = _FakeSlurm(topology=CELLS_TOPOLOGY, nodes=WITHIN_NODES)

    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 3, "layout": WITHIN_LAYOUT}
    )

    assert pick.met is True
    assert pick.groups == {"A": ["node005", "node006", "node007"]}
    [line] = pick.group_lines()
    assert line.startswith("layout: group A -> node005,node006,node007 (")
    assert line.endswith("above cell-b)")


def test_a_within_pick_without_facts_is_refused() -> None:
    runner = _FakeSlurm(topology=None, nodes=WITHIN_NODES)

    pick = pick_layout_nodes(
        _scheduler(runner), slurm_settings(), {"numnodes": 3, "layout": WITHIN_LAYOUT}
    )

    assert pick.met is False
    assert pick.facts is None
    assert pick.reasons == [
        "switch labels and within need switch facts (the scheduler's topology or the preset's "
        "switches map)"
    ]


def test_validate_json_reports_a_pick_for_a_within_only_layout(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "global_options": {"numnodes": 3, "layout": WITHIN_LAYOUT},
                "experiments": {"e": {"apps": {}}},
            }
        )
    )
    runner = _FakeSlurm(topology=CELLS_TOPOLOGY, nodes=WITHIN_NODES)

    _run_validate(monkeypatch, str(path), runner, "--json")

    pick = json.loads(capsys.readouterr().out)["layout_pick"]
    assert pick is not None
    assert pick["met"] is True
    assert pick["groups"] == [
        {
            "name": "A",
            "hosts": "node[005-007]",
            "count": 3,
            "leaves": ["leaf-b1", "leaf-b2"],
            "above": ["cell-b"],
        }
    ]
