"""The idle wait before a switch layout's job is submitted (layout `idle_wait`).

A fake scheduler supplies the node states and job states, and a fake clock replaces the
engine's `_now`/`_sleep`, so nothing here waits, talks to a cluster or sends a signal.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from crab.core import engine
from crab.core.allocation.layout import parse_layout
from crab.core.execution.scheduler.base import CancelResult, JobStatus
from settings_fixtures import slurm_settings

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

BUSY = [("node001", "alloc"), ("node003", "mix")]
IDLE = [("node001", "idle"), ("node003", "idle")]


class _FakeScheduler:
    """Node states per pick call, job states per status call, and every submitted option."""

    def __init__(
        self,
        states: list[list[tuple[str, str]]],
        statuses: list[str] | None = None,
    ) -> None:
        self.states = states
        self.statuses = list(statuses or [])
        self.submitted: list[dict[str, Any]] = []
        self.status_calls: list[list[str]] = []
        self.cancelled: list[str] = []
        self.picks = 0

    def topology_text(self) -> str:
        return TOPOLOGY

    def usable_nodes(self, partition: str | None = None) -> list[tuple[str, str]]:
        self.picks += 1
        index = min(self.picks - 1, len(self.states) - 1)
        return list(self.states[index])

    def node_free_times(self) -> dict[str, float]:
        return {}

    def submit(
        self, job_dir: str, global_opts: dict[str, Any], tasks_per_node: int | None = None
    ) -> str:
        self.submitted.append(global_opts)
        return f"job-{len(self.submitted)}"

    def status(self, ids: list[str]) -> list[JobStatus]:
        self.status_calls.append(list(ids))
        state = self.statuses.pop(0) if self.statuses else "RUNNING"
        return [JobStatus(ids[0], state, "test")]

    def cancel(self, job_id: str) -> CancelResult:
        self.cancelled.append(job_id)
        return CancelResult(True, None)


class _Clock:
    """A monotonic clock that only moves when `sleep` is called."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    fake = _Clock()
    monkeypatch.setattr(engine, "_now", fake.monotonic)
    monkeypatch.setattr(engine, "_sleep", fake.sleep)
    return fake


def _log() -> MagicMock:
    log = MagicMock()
    log.info = MagicMock()
    log.warning = MagicMock()
    log.error = MagicMock()
    return log


def _messages(mock: MagicMock) -> list[str]:
    return [call.args[0] for call in mock.call_args_list]


def _submit(
    scheduler: _FakeScheduler,
    layout: dict[str, Any],
    tmp_path: Path,
    idle_wait: float | None = None,
) -> tuple[str | None, MagicMock]:
    log = _log()
    job_id = engine._submit_layout_job(
        scheduler,
        slurm_settings(),
        {"numnodes": 2, "layout": layout},
        str(tmp_path),
        None,
        log,
        idle_wait,
    )
    return job_id, log


def _pick_record(tmp_path: Path) -> dict[str, Any]:
    return json.loads((tmp_path / "layout_pick.json").read_text())


# -- the wait ---------------------------------------------------------------------------------


def test_busy_then_idle_submits_the_idle_pick(clock: _Clock, tmp_path: Path) -> None:
    scheduler = _FakeScheduler([BUSY, IDLE])

    job_id, log = _submit(scheduler, NEAR_LAYOUT, tmp_path)

    assert job_id == "job-1"
    assert len(scheduler.submitted) == 1
    assert "--nodelist=node001,node003" in scheduler.submitted[0]["sbatch_directives"]
    assert clock.sleeps == [30.0]
    assert any(
        message.startswith("layout: waiting for idle nodes (") for message in _messages(log.info)
    )
    assert _messages(log.warning) == []
    assert _pick_record(tmp_path)["states"] == {"node001": "idle", "node003": "idle"}


def test_never_idle_submits_the_last_met_pick_with_a_warning(clock: _Clock, tmp_path: Path) -> None:
    scheduler = _FakeScheduler([BUSY])

    job_id, log = _submit(scheduler, {**NEAR_LAYOUT, "idle_wait": 1}, tmp_path)

    assert job_id == "job-1"
    assert len(scheduler.submitted) == 1
    assert "--nodelist=node001,node003" in scheduler.submitted[0]["sbatch_directives"]
    assert clock.sleeps == [30.0, 30.0]
    assert _messages(log.warning) == [
        "layout: no idle fit in 1 min; submitting on the nodes that free first"
    ]


def test_zero_wait_keeps_todays_behaviour(clock: _Clock, tmp_path: Path) -> None:
    scheduler = _FakeScheduler([BUSY])

    job_id, log = _submit(scheduler, {**NEAR_LAYOUT, "idle_wait": 0}, tmp_path)

    assert job_id == "job-1"
    assert clock.sleeps == []
    assert scheduler.status_calls == []
    assert "--nodelist=node001,node003" in scheduler.submitted[0]["sbatch_directives"]
    assert _messages(log.warning) == []


def test_a_busy_pick_that_stops_being_met_keeps_the_strict_refusal(
    clock: _Clock, tmp_path: Path
) -> None:
    scheduler = _FakeScheduler([BUSY, [("node001", "idle")]])

    with pytest.raises(RuntimeError, match="nothing was submitted"):
        _submit(scheduler, {**NEAR_LAYOUT, "idle_wait": 60}, tmp_path)

    assert scheduler.submitted == []
    assert len(clock.sleeps) == 1
    assert _pick_record(tmp_path)["met"] is False


# -- a submitted job that stays pending --------------------------------------------------------


def test_a_job_that_stays_pending_is_cancelled_and_picked_again(
    clock: _Clock, tmp_path: Path
) -> None:
    scheduler = _FakeScheduler([IDLE], statuses=["PENDING"] * 7 + ["RUNNING"])

    job_id, log = _submit(scheduler, {**NEAR_LAYOUT, "idle_wait": 60}, tmp_path)

    assert job_id == "job-2"
    assert len(scheduler.submitted) == 2
    assert scheduler.cancelled == ["job-1"]
    assert scheduler.status_calls == [["job-1"]] * 7 + [["job-2"]]
    assert clock.sleeps == [20.0] * 6
    assert "layout: job job-1 did not start in 2 min, cancelled; picking again" in _messages(
        log.info
    )
    assert _pick_record(tmp_path)["groups"] == {"A": ["node001"], "B": ["node003"]}


# -- the effective wait -----------------------------------------------------------------------


def test_default_is_60_minutes_with_switch_labels_and_zero_without() -> None:
    labelled = parse_layout(NEAR_LAYOUT, "global_options")
    plain = parse_layout({"groups": {"A": {"nodes": 1}}}, "global_options")

    assert engine._idle_wait_minutes(labelled, None) == 60.0
    assert engine._idle_wait_minutes(plain, None) == 0.0


def test_the_layout_value_and_the_cli_override_win_in_that_order() -> None:
    five = parse_layout({**NEAR_LAYOUT, "idle_wait": 5}, "global_options")

    assert engine._idle_wait_minutes(five, None) == 5.0
    assert engine._idle_wait_minutes(five, 0.0) == 0.0
    assert engine._idle_wait_minutes(five, 2.5) == 2.5


def test_the_override_turns_a_waiting_layout_into_todays_behaviour(
    clock: _Clock, tmp_path: Path
) -> None:
    scheduler = _FakeScheduler([BUSY])

    job_id, log = _submit(scheduler, {**NEAR_LAYOUT, "idle_wait": 60}, tmp_path, idle_wait=0)

    assert job_id == "job-1"
    assert clock.sleeps == []
    assert scheduler.status_calls == []
    assert _messages(log.warning) == []


def test_the_cli_value_reaches_engine_run(tmp_path: Path) -> None:
    from crab.cli.orchestrator import execute_orchestrator
    from crab.core.execution.settings import SLURM_DEFAULT

    preset_config = {"env": {}, "sbatch": [], "header": [], "settings": SLURM_DEFAULT}
    config_path = tmp_path / "config.json"
    config_path.write_text(json.dumps({"global_options": {"numnodes": "2"}, "experiments": {}}))

    with (
        patch("crab.cli.orchestrator.load_environment_config", return_value=preset_config),
        patch("crab.setup.memory.get_all_receipts", return_value={}),
        patch("crab.cli.orchestrator.prepare_execution_environment", return_value={}),
        patch("crab.core.engine.Engine.run", return_value={}) as mock_run,
    ):
        execute_orchestrator(str(config_path), "local", idle_wait=0.0)

    assert mock_run.call_args.kwargs.get("idle_wait") == 0.0


# -- parsing ----------------------------------------------------------------------------------


def test_idle_wait_is_parsed_as_float_and_absent_stays_none() -> None:
    layout = parse_layout({"groups": {"A": {"nodes": 1}}, "idle_wait": 2}, "test")

    assert layout.idle_wait == 2.0
    assert parse_layout({"groups": {"A": {"nodes": 1}}}, "test").idle_wait is None


@pytest.mark.parametrize("value", [-1, -0.5, "60", True, None, math.nan, math.inf])
def test_idle_wait_must_be_a_number_of_minutes(value: object) -> None:
    with pytest.raises(ValueError, match=r"layout\.idle_wait: must be a number of minutes >= 0"):
        parse_layout({"groups": {"A": {"nodes": 1}}, "idle_wait": value}, "global_options")


def test_default_is_60_minutes_for_a_within_only_layout() -> None:
    within = parse_layout({"groups": {"A": {"nodes": 4, "within": "near"}}}, "global_options")

    assert engine._idle_wait_minutes(within, None) == 60.0
    assert engine._switch_layout({"layout": {"groups": {"A": {"nodes": 4, "within": "near"}}}})
