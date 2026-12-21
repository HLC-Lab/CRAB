"""`crab fabric --forecast --json`: where and when a shape would start, without submitting it.

The forecast runs `sbatch --test-only`, which submits nothing and prints the estimate on stderr.
The shape comes from a run config (as `crab validate -p` reads one) or from flags. The texts
below follow the real formats; names are neutral.
"""

from __future__ import annotations

import json
import sys
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.forecast import (
    ForecastShape,
    forecast_argv,
    parse_test_only,
    shape_from_directives,
)
from crab.core.execution.scheduler import slurm
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.log import CrabLogger

FIXED_NOW = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)
START_LINE = (
    "sbatch: Job 1000001 to start at 2026-12-23T16:16:26 using 160 processors "
    "on nodes node[0001-0002] in partition gpu01\n"
)
REFUSED = (
    "sbatch: error: QOSMaxSubmitJobPerUserLimit\n"
    "sbatch: error: Batch job submission failed: Job violates accounting/QOS policy\n"
)


@pytest.fixture(autouse=True)
def cluster_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


class FakeSbatch:
    """A fake `sbatch --test-only` runner: records the commands, answers (rc, stdout, stderr)."""

    def __init__(self, rc: int = 0, stdout: str = "", stderr: str = START_LINE) -> None:
        self.answer = (rc, stdout, stderr)
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str], timeout: float) -> tuple[int, str, str]:
        self.calls.append(cmd)
        return self.answer


# --------------------------------------------------------------------------- #
# the test-only parser
# --------------------------------------------------------------------------- #
def test_a_start_line_gives_start_nodes_partition_and_processors() -> None:
    parsed = parse_test_only(0, "", START_LINE)

    assert parsed == {
        "start": "2026-12-23T16:16:26+00:00",
        "nodes": ["node0001", "node0002"],
        "hostlist": "node[0001-0002]",
        "partition": "gpu01",
        "processors": 160,
        "refused": None,
    }


def test_the_start_takes_the_cluster_offset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TZ", "Europe/Rome")
    time.tzset()

    assert parse_test_only(0, "", START_LINE)["start"] == "2026-12-23T16:16:26+01:00"


def test_a_single_node_line_reads_too() -> None:
    text = (
        "sbatch: Job 1000002 to start at 2026-12-22T08:00:00 using 4 processors "
        "on node node0007 in partition cpu01\n"
    )
    parsed = parse_test_only(0, "", text)

    assert parsed["nodes"] == ["node0007"]
    assert parsed["processors"] == 4
    assert parsed["refused"] is None


def test_a_word_between_the_start_time_and_using_is_skipped() -> None:
    # A real Slurm build prints "... to start at <time> a using ...".
    text = (
        "sbatch: Job 1000003 to start at 2026-12-23T20:32:40 a using 160 processors "
        "on nodes node[0001-0002] in partition gpu01\n"
    )
    parsed = parse_test_only(0, "", text)

    assert parsed["start"] == "2026-12-23T20:32:40+00:00"
    assert parsed["nodes"] == ["node0001", "node0002"]
    assert parsed["processors"] == 160


def test_the_start_line_is_found_among_other_stderr_lines() -> None:
    text = "sbatch: warning: something\n" + START_LINE
    assert parse_test_only(0, "", text)["partition"] == "gpu01"


def test_a_refusal_gives_its_error_lines_in_one_line() -> None:
    parsed = parse_test_only(1, "", REFUSED)

    assert parsed["start"] is None
    assert parsed["nodes"] == []
    assert parsed["partition"] is None and parsed["processors"] is None
    assert parsed["refused"] == (
        "QOSMaxSubmitJobPerUserLimit; Batch job submission failed: "
        "Job violates accounting/QOS policy"
    )
    assert "\n" not in parsed["refused"]


def test_a_refusal_with_an_allocation_failure_line() -> None:
    text = "sbatch: error: QOSMaxSubmitJobPerUserLimit\nallocation failure: Invalid account\n"
    parsed = parse_test_only(1, "", text)

    assert parsed["refused"].startswith("QOSMaxSubmitJobPerUserLimit")


def test_a_failure_with_no_error_line_says_the_exit_code() -> None:
    assert parse_test_only(3, "", "")["refused"] == "sbatch exited with code 3"
    assert parse_test_only(1, "", "something odd\n")["refused"] == "something odd"


def test_success_without_a_start_line_is_refused_with_a_reason() -> None:
    parsed = parse_test_only(0, "", "")

    assert parsed["start"] is None
    assert parsed["refused"] == "Slurm printed no start estimate"


def test_a_start_line_on_stdout_is_found_too() -> None:
    assert parse_test_only(0, START_LINE, "")["processors"] == 160


# --------------------------------------------------------------------------- #
# the shape and the command
# --------------------------------------------------------------------------- #
def test_the_command_is_a_test_only_wrap_that_submits_nothing() -> None:
    shape = ForecastShape(
        nodes="2", time="90", account="acct01", qos="normal", partition="gpu01", gres="gpu:4"
    )
    argv = forecast_argv(shape)

    assert argv[:2] == ["sbatch", "--test-only"]
    assert argv[-2:] == ["--wrap", "true"]
    assert "--account=acct01" in argv
    assert "--qos=normal" in argv
    assert "--partition=gpu01" in argv
    assert "--nodes=2" in argv
    assert "--gres=gpu:4" in argv
    assert "--time=90" in argv


def test_exclusive_is_a_flag_and_an_empty_shape_is_just_the_wrap() -> None:
    assert "--exclusive" in forecast_argv(ForecastShape(exclusive=True))
    assert forecast_argv(ForecastShape()) == ["sbatch", "--test-only", "--wrap", "true"]


@pytest.mark.parametrize(
    "bad",
    [
        {"account": "--wrap=rm"},
        {"qos": "a b"},
        {"partition": "x;y"},
        {"nodes": "two"},
        {"nodes": "0"},
        {"time": "soon"},
        {"gres": "gpu:4;x"},
    ],
)
def test_an_unsafe_or_malformed_value_is_refused(bad: dict[str, str]) -> None:
    with pytest.raises(ValueError):
        forecast_argv(ForecastShape(**bad))


def test_the_scheduler_refuses_any_call_without_test_only() -> None:
    runner = FakeSbatch()
    scheduler = SlurmScheduler(CrabLogger(), "", captured_runner=runner)

    with pytest.raises(ValueError, match="test-only"):
        scheduler.test_only(["sbatch", "--wrap", "true"])
    assert runner.calls == []


def test_directives_give_the_shape_and_drop_what_is_not_the_shape() -> None:
    shape = shape_from_directives(
        [
            "#SBATCH --job-name=crab_x",
            "#SBATCH --output=/some/where.log",
            "#SBATCH --time=00:30:00",
            "#SBATCH --nodes=3",
            "#SBATCH -A acct01",
            "#SBATCH --qos=normal",
            "#SBATCH --partition=gpu01",
            "#SBATCH --gres=gpu:4",
            "#SBATCH --exclusive",
            "#SBATCH --ntasks-per-node=8",
            "#SBATCH --mail-user=someone",
        ]
    )

    assert shape == ForecastShape(
        nodes="3",
        time="00:30:00",
        account="acct01",
        qos="normal",
        partition="gpu01",
        gres="gpu:4",
        exclusive=True,
    )


def test_short_options_and_a_value_after_a_space_read_too() -> None:
    shape = shape_from_directives(
        [
            "#SBATCH -N 2",
            "#SBATCH -t 45",
            "#SBATCH -p gpu01",
            "#SBATCH -q normal",
            "#SBATCH -Aacct01",
        ]
    )

    assert (shape.nodes, shape.time, shape.partition, shape.qos, shape.account) == (
        "2",
        "45",
        "gpu01",
        "normal",
        "acct01",
    )


# --------------------------------------------------------------------------- #
# gather_forecast
# --------------------------------------------------------------------------- #
def gather(runner: FakeSbatch, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("now", lambda: FIXED_NOW)
    return contract.gather_forecast(captured_runner=runner, **kwargs)


def test_flags_give_a_forecast_and_the_command_is_test_only() -> None:
    runner = FakeSbatch()
    data = gather(runner, nodes=2, gpus_per_node=4, time="60", qos="normal", account="acct01")

    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert data["forecast_version"] == 1
    assert data["taken_at"] == "2026-12-21T12:00:00Z"
    assert data["start"] == "2026-12-23T16:16:26+00:00"
    assert data["nodes"] == ["node0001", "node0002"]
    assert data["partition"] == "gpu01"
    assert data["processors"] == 160
    assert data["refused"] is None
    assert len(runner.calls) == 1
    cmd = runner.calls[0]
    assert cmd[:2] == ["sbatch", "--test-only"]
    assert "--nodes=2" in cmd and "--gres=gpu:4" in cmd and "--time=60" in cmd
    assert "--qos=normal" in cmd and "--account=acct01" in cmd


def test_every_forecast_call_carries_test_only(monkeypatch: pytest.MonkeyPatch) -> None:
    runner = FakeSbatch()
    for kwargs in ({}, {"nodes": 1}, {"nodes": 4, "partition": "gpu01", "exclusive": True}):
        gather(runner, **kwargs)

    assert runner.calls and all("--test-only" in call for call in runner.calls)


def test_a_refusal_is_a_normal_answer_with_a_reason() -> None:
    data = gather(FakeSbatch(1, "", REFUSED), nodes=2)

    assert data["refused"].startswith("QOSMaxSubmitJobPerUserLimit")
    assert data["start"] is None
    assert data["nodes"] == []


def test_a_missing_sbatch_is_a_refusal_not_a_crash() -> None:
    def missing(cmd: list[str], timeout: float) -> tuple[int, str, str]:
        raise FileNotFoundError("sbatch")

    data = contract.gather_forecast(captured_runner=missing, nodes=1, now=lambda: FIXED_NOW)

    assert data["refused"] == "sbatch is not available"
    assert data["start"] is None


def test_a_timeout_is_a_refusal_not_a_crash() -> None:
    import subprocess

    def slow(cmd: list[str], timeout: float) -> tuple[int, str, str]:
        raise subprocess.TimeoutExpired(cmd, timeout)

    data = contract.gather_forecast(captured_runner=slow, nodes=1, now=lambda: FIXED_NOW)

    assert data["refused"] == "sbatch --test-only did not answer in time"


@pytest.mark.parametrize(
    "bad", [{"nodes": 0}, {"nodes": -2}, {"gpus_per_node": -1}, {"qos": "a b"}, {"time": "x"}]
)
def test_a_bad_shape_is_an_error_answer_and_runs_nothing(bad: dict[str, Any]) -> None:
    runner = FakeSbatch()
    data = gather(runner, **bad)

    assert data["schema"] == 2
    assert "error" in data and "start" not in data
    assert runner.calls == []


def test_a_config_gives_the_shape(tmp_path: Path) -> None:
    config = tmp_path / "run.json"
    config.write_text(
        json.dumps(
            {
                "global_options": {
                    "numnodes": 3,
                    "walltime": "00:20:00",
                    "sbatch_directives": [
                        "--account=acct01",
                        "--qos=normal",
                        "--partition=gpu01",
                        "--gres=gpu:4",
                    ],
                }
            }
        )
    )
    runner = FakeSbatch()
    data = gather(runner, config=str(config))

    cmd = runner.calls[0]
    assert "--nodes=3" in cmd and "--time=00:20:00" in cmd
    assert "--account=acct01" in cmd and "--partition=gpu01" in cmd and "--gres=gpu:4" in cmd
    assert not any(part.startswith(("--output", "--error", "--job-name")) for part in cmd)
    assert data["start"] is not None


def test_a_flag_wins_over_the_config(tmp_path: Path) -> None:
    config = tmp_path / "run.json"
    config.write_text(json.dumps({"global_options": {"numnodes": 3, "walltime": "00:20:00"}}))
    runner = FakeSbatch()
    gather(runner, config=str(config), nodes=5, time="10")

    assert "--nodes=5" in runner.calls[0] and "--time=10" in runner.calls[0]
    assert "--nodes=3" not in runner.calls[0]


def test_a_config_that_cannot_be_read_is_an_error_answer(tmp_path: Path) -> None:
    runner = FakeSbatch()
    missing = gather(runner, config=str(tmp_path / "nope.json"))
    broken = tmp_path / "bad.json"
    broken.write_text("{")
    invalid = gather(runner, config=str(broken))

    assert "error" in missing and "error" in invalid
    assert runner.calls == []


def test_a_preset_sbatch_gives_account_and_qos(monkeypatch: pytest.MonkeyPatch) -> None:
    from crab.core.execution.settings import from_preset

    loaded = {
        "settings": from_preset({"scheduler": "slurm"}, "mn"),
        "sbatch": ["--account=acct01", "--qos=normal", "--job-name=ignored"],
    }
    monkeypatch.setattr("crab.cli.orchestrator.load_environment_config", lambda *a, **k: loaded)
    runner = FakeSbatch()
    gather(runner, preset="mn", nodes=2)

    cmd = runner.calls[0]
    assert "--account=acct01" in cmd and "--qos=normal" in cmd and "--nodes=2" in cmd
    assert not any(part.startswith("--job-name") for part in cmd)


def test_a_local_preset_has_no_forecast_and_runs_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    from crab.core.execution.settings import from_preset

    loaded = {"settings": from_preset({"scheduler": "local", "hosts": ["lab01:8"]}, "lab")}
    monkeypatch.setattr("crab.cli.orchestrator.load_environment_config", lambda *a, **k: loaded)
    runner = FakeSbatch()
    data = gather(runner, preset="lab", nodes=1)

    assert data == {"schema": 2, "available": False, "note": "local cluster: no forecast"}
    assert runner.calls == []


def test_an_unknown_preset_is_an_error_answer() -> None:
    runner = FakeSbatch()
    data = gather(runner, preset="no-such-preset", nodes=1)

    assert "no-such-preset" in data["error"]
    assert runner.calls == []


# --------------------------------------------------------------------------- #
# the CLI
# --------------------------------------------------------------------------- #
def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def test_the_cli_prints_the_forecast_and_passes_the_flags(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = FakeSbatch()
    monkeypatch.setattr(slurm, "_default_captured_runner", runner)
    _crab(
        monkeypatch,
        "fabric",
        "--forecast",
        "--nodes",
        "2",
        "--gpus-per-node",
        "4",
        "--time",
        "60",
        "--qos",
        "normal",
        "--account",
        "acct01",
        "--partition",
        "gpu01",
        "--exclusive",
        "--json",
    )

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    data = json.loads(out)
    assert data["nodes"] == ["node0001", "node0002"]
    cmd = runner.calls[0]
    assert cmd[:2] == ["sbatch", "--test-only"]
    for part in ("--nodes=2", "--gres=gpu:4", "--time=60", "--qos=normal", "--account=acct01"):
        assert part in cmd
    assert "--partition=gpu01" in cmd and "--exclusive" in cmd


def test_the_cli_summary_and_a_refusal(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(slurm, "_default_captured_runner", FakeSbatch())
    _crab(monkeypatch, "fabric", "--forecast", "--nodes", "2")
    out = capsys.readouterr().out
    assert "start: 2026-12-23T16:16:26+00:00" in out
    assert "node[0001-0002]" in out

    monkeypatch.setattr(slurm, "_default_captured_runner", FakeSbatch(1, "", REFUSED))
    _crab(monkeypatch, "fabric", "--forecast", "--nodes", "2")
    assert "refused: QOSMaxSubmitJobPerUserLimit" in capsys.readouterr().out


def test_the_cli_takes_a_config_file(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    config = tmp_path / "run.json"
    config.write_text(json.dumps({"global_options": {"numnodes": 6}}))
    runner = FakeSbatch()
    monkeypatch.setattr(slurm, "_default_captured_runner", runner)
    _crab(monkeypatch, "fabric", "--forecast", "--config", str(config), "--json")

    assert "--nodes=6" in runner.calls[0]
    assert json.loads(capsys.readouterr().out)["processors"] == 160


def test_forecast_flags_without_forecast_are_refused(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as stop:
        _crab(monkeypatch, "fabric", "--nodes", "2", "--json")
    assert stop.value.code == 2
    assert "--forecast" in capsys.readouterr().err


def test_a_bad_shape_exits_1_with_an_error_line(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = FakeSbatch()
    monkeypatch.setattr(slurm, "_default_captured_runner", runner)
    with pytest.raises(SystemExit) as stop:
        _crab(monkeypatch, "fabric", "--forecast", "--nodes", "0", "--json")

    assert stop.value.code == 1
    assert "error" in json.loads(capsys.readouterr().out)
    assert runner.calls == []
