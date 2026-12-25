"""A numeric `end` counts seconds from the app's own start, not from the start of the run
(docs/concepts/methodology.md, "End"). Before, `start: 5, end: 60` stopped the app after 55 s, and
`start: 2, end: 1` put the stop before the start, so the app was never stopped."""

from __future__ import annotations

import io
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from crab.core.experiment import schedule as schedule_module
from crab.core.experiment.schedule import RunOutcome, build_schedule, run_events


def _app(start: str, end: str) -> SimpleNamespace:
    return SimpleNamespace(start_string=start, config_end=end)


def test_a_numeric_end_is_kept_relative_to_the_start() -> None:
    schedule = build_schedule([_app("5", "60"), _app("0", ""), _app("s1", "7"), _app("1.5", "f")])

    assert schedule.static_schedule == [(0, "s", 5.0), (1, "s", 0.0), (3, "s", 1.5)]
    assert schedule.dependency_map == {2: 1}
    assert schedule.rel_durations == {0: 60.0, 2: 7.0}


class _FakeRun:
    """`run_events` on a fake clock: launching takes `launch_s`; an app runs `lasts_s`, or until
    it is stopped. `launched` and `stopped` hold the time of each event per app."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, launch_s: float) -> None:
        self.now = 100.0
        self.launch_s = launch_s
        self.launched: dict[int, float] = {}
        self.stopped: dict[int, float] = {}
        clock = SimpleNamespace(time=lambda: self.now, sleep=self._sleep)
        monkeypatch.setattr(schedule_module, "time", clock)
        monkeypatch.setattr(schedule_module, "run_job", self._launch)
        monkeypatch.setattr(schedule_module, "end_job", self._stop)

    def _sleep(self, seconds: float) -> None:
        self.now += seconds

    def _launch(self, app, launcher, **kwargs) -> None:
        self.now += self.launch_s
        self.launched[app.id_num] = self.now - 100.0
        ends = self.now + app.lasts_s
        app.process = SimpleNamespace(
            pid=0,
            returncode=0,
            poll=lambda: 0 if self.now >= ends else None,
            stderr=io.BytesIO(),
        )

    def _stop(self, app, log) -> None:
        self.stopped[app.id_num] = self.now - 100.0

    def run(self, *apps: SimpleNamespace, timeout: float = 900.0) -> RunOutcome:
        for i, app in enumerate(apps):
            app.id_num = i
            app.get_pre_commands = list
            app.set_output = lambda out, err: None
        schedule = build_schedule(list(apps))
        log = MagicMock()
        launchers = [None] * len(apps)
        return run_events(
            list(apps), launchers, schedule, log, "", "", timeout, 100.0, 100.0, "COMPLETED"
        )


def _timed(start: str, end: str, lasts_s: float = 1000.0) -> SimpleNamespace:
    return SimpleNamespace(start_string=start, config_end=end, lasts_s=lasts_s)


def test_end_counts_from_the_launch_even_when_the_launch_is_late(monkeypatch) -> None:
    # App 0 takes 3.5 s to launch, so app 1, planned at 2 s, starts late and must still run 1 s.
    run = _FakeRun(monkeypatch, launch_s=3.5)
    run.run(_timed("0", "20"), _timed("2", "1"))

    assert run.launched == pytest.approx({0: 3.5, 1: 7.0}, abs=0.1)
    assert run.stopped == pytest.approx({0: 23.5, 1: 8.0}, abs=0.1)


def test_end_of_a_chained_app_counts_from_its_launch(monkeypatch) -> None:
    run = _FakeRun(monkeypatch, launch_s=2.0)
    run.run(_timed("0", "", lasts_s=1.0), _timed("s0", "3"))

    assert run.stopped[1] - run.launched[1] == pytest.approx(3.0, abs=0.1)


def test_an_app_that_exits_by_itself_does_not_keep_the_run_open_until_its_end(monkeypatch) -> None:
    # The stop planned at 13.5 s is past the timeout, but the app is done at 4.5 s.
    run = _FakeRun(monkeypatch, launch_s=3.5)
    outcome = run.run(_timed("0", "10", lasts_s=1.0), timeout=12.0)

    assert outcome == RunOutcome(run_successful=True, experiment_status="COMPLETED")
    assert run.now - 100.0 == pytest.approx(4.5, abs=0.1)
    assert run.stopped == {}


def test_an_early_exit_drops_only_the_stop_of_that_app(monkeypatch) -> None:
    run = _FakeRun(monkeypatch, launch_s=0.0)
    run.run(_timed("0", "10", lasts_s=1.0), _timed("0", "5"), _timed("3", "4"))

    assert run.launched == pytest.approx({0: 0.0, 1: 0.0, 2: 3.0}, abs=0.1)
    assert run.stopped == pytest.approx({1: 5.0, 2: 7.0}, abs=0.1)
