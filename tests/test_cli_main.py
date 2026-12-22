"""Argparse wiring for `crab.cli.main.cli_router` (the real CLI entry point).

`cli_router` builds its own `ArgumentParser` and calls `args.func(args)`
directly, so the only way to catch a flag missing from a subparser (the
exact failure mode reported as ``unrecognized arguments``) is to invoke it
end to end with a real argv, stubbing out the handler so nothing on disk is
touched. Fake-transport contract tests (`test_web_contract.py`) call the
gatherer functions directly and would pass even if a flag were dropped from
the parser here.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from crab.cli import main

LAYOUT_FIXTURE = Path(__file__).resolve().parent / "fixtures" / "crab_run_layout.json"


def _run_cli(monkeypatch: pytest.MonkeyPatch, argv: list[str], handler_name: str) -> object:
    captured: dict[str, object] = {}

    def fake_handler(args):
        captured["args"] = args

    monkeypatch.setattr(main, handler_name, fake_handler)
    monkeypatch.setattr(sys, "argv", ["crab", *argv])
    main.cli_router()
    return captured["args"]


def test_logs_experiment_flag_parses(monkeypatch: pytest.MonkeyPatch):
    args = _run_cli(
        monkeypatch,
        ["logs", "--data-dir", "/tmp/job", "--experiment", "01_baseline", "--json"],
        "handle_logs",
    )
    assert args.data_dir == "/tmp/job"
    assert args.experiment == "01_baseline"
    assert args.json is True


def test_logs_layout_flag_parses(monkeypatch: pytest.MonkeyPatch):
    args = _run_cli(
        monkeypatch,
        ["logs", "--data-dir", "/tmp/job", "--layout", "--json"],
        "handle_logs",
    )
    assert args.layout is True
    assert args.experiment is None
    assert args.json is True


def test_logs_layout_and_experiment_together_are_rejected(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    monkeypatch.setattr(
        sys,
        "argv",
        ["crab", "logs", "--data-dir", "/tmp/job", "--layout", "--experiment", "01_a"],
    )
    with pytest.raises(SystemExit) as exc:
        main.cli_router()
    assert exc.value.code == 2
    assert "not allowed with argument" in capsys.readouterr().err


def _run_logs_layout(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    data_dir: Path,
    *flags: str,
) -> str:
    monkeypatch.setattr(
        sys, "argv", ["crab", "logs", "--data-dir", str(data_dir), "--layout", *flags]
    )
    main.cli_router()
    return capsys.readouterr().out


def test_logs_layout_json_prints_the_record(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    (tmp_path / "crab_run.json").write_text(LAYOUT_FIXTURE.read_text())

    out = json.loads(_run_logs_layout(monkeypatch, capsys, tmp_path, "--json"))

    assert out["layout"] == json.loads(LAYOUT_FIXTURE.read_text())["layout"]
    assert out["note"] is None
    assert out["data_dir"] == str(tmp_path)


def test_logs_layout_json_without_a_file_exits_zero_with_null(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    out = json.loads(_run_logs_layout(monkeypatch, capsys, tmp_path, "--json"))

    assert out["layout"] is None
    assert out["note"] is None


def test_logs_layout_json_malformed_file_exits_zero_with_a_note(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    (tmp_path / "crab_run.json").write_text("{not json")

    out = json.loads(_run_logs_layout(monkeypatch, capsys, tmp_path, "--json"))

    assert out["layout"] is None
    assert "could not be read" in out["note"]


def test_logs_layout_text_prints_the_record_pretty(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    (tmp_path / "crab_run.json").write_text(LAYOUT_FIXTURE.read_text())

    out = _run_logs_layout(monkeypatch, capsys, tmp_path)

    assert json.loads(out) == json.loads(LAYOUT_FIXTURE.read_text())["layout"]
    assert out.startswith("{\n  ")


def test_logs_layout_text_without_a_record_says_so(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    out = _run_logs_layout(monkeypatch, capsys, tmp_path)

    assert out.strip() == "No layout record in this job."


def test_logs_layout_text_with_a_note_prints_the_note(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
):
    (tmp_path / "crab_run.json").write_text("{not json")

    out = _run_logs_layout(monkeypatch, capsys, tmp_path)

    assert out.startswith("No layout record in this job: crab_run.json could not be read")


def test_run_only_flag_parses(monkeypatch: pytest.MonkeyPatch):
    args = _run_cli(
        monkeypatch,
        ["run", "config.json", "-p", "preset1", "--only", "01_a,02_b", "--json"],
        "handle_run",
    )
    assert args.app_config_file == "config.json"
    assert args.only == "01_a,02_b"


def test_run_idle_wait_flag_parses(monkeypatch: pytest.MonkeyPatch):
    args = _run_cli(
        monkeypatch,
        ["run", "config.json", "-p", "preset1", "--idle-wait", "2.5"],
        "handle_run",
    )
    assert args.idle_wait == 2.5


@pytest.mark.parametrize("value", ["-1", "soon"])
def test_run_idle_wait_rejects_an_invalid_value(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], value: str
):
    monkeypatch.setattr(main, "handle_run", lambda args: None)
    monkeypatch.setattr(sys, "argv", ["crab", "run", "config.json", "--idle-wait", value])
    with pytest.raises(SystemExit) as excinfo:
        main.cli_router()
    assert excinfo.value.code == 2
    assert "must be a number of minutes >= 0" in capsys.readouterr().err


def test_version_flag_prints_version_without_subcommand(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    from crab.release_line import display_version

    monkeypatch.setattr(sys, "argv", ["crab", "--version"])
    with pytest.raises(SystemExit) as excinfo:
        main.cli_router()
    assert excinfo.value.code == 0
    assert capsys.readouterr().out == f"crab {display_version()}\n"
