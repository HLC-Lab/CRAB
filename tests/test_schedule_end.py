"""A numeric `end` counts seconds from the app's own start, not from the start of the run
(docs/concepts/methodology.md, "End"). Before, `start: 5, end: 60` stopped the app after 55 s, and
`start: 2, end: 1` put the stop before the start, so the app was never stopped."""

from __future__ import annotations

from types import SimpleNamespace

from crab.core.experiment.schedule import build_schedule


def _app(start: str, end: str) -> SimpleNamespace:
    return SimpleNamespace(start_string=start, config_end=end)


def test_a_numeric_end_is_counted_from_the_apps_own_start() -> None:
    schedule = build_schedule([_app("5", "60"), _app("2", "1"), _app("0", "30")])

    assert schedule.static_schedule == [
        (0, "s", 5.0),
        (0, "k", 65.0),
        (1, "s", 2.0),
        (1, "k", 3.0),
        (2, "s", 0.0),
        (2, "k", 30.0),
    ]


def test_a_chained_app_keeps_its_end_relative_to_its_start_event() -> None:
    schedule = build_schedule([_app("0", ""), _app("s0", "7"), _app("1.5", "f")])

    assert schedule.dependency_map == {1: 0}
    assert schedule.rel_durations == {1: 7.0}
    assert schedule.static_schedule == [(0, "s", 0.0), (2, "s", 1.5)]
