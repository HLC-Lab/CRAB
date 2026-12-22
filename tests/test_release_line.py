"""The release line (`crab.release_line`) is shown to people and records; versions stay plain."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

import crab
from crab import paths, release_line
from crab.cli import contract, doctor, main


@pytest.fixture
def partner_line(monkeypatch: pytest.MonkeyPatch) -> str:
    """Set a partner line and return the version as it should then be shown."""
    monkeypatch.setattr(release_line, "RELEASE_LINE", "sbatchman")
    return f"{crab.__version__}+sbatchman"


@pytest.fixture
def info_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point `crab info` at an empty temp root and config folder."""
    monkeypatch.setattr(contract, "_CRAB_ROOT", tmp_path)
    monkeypatch.setattr(paths, "config_dir", lambda: tmp_path / "config")
    return tmp_path


def _crab(monkeypatch: pytest.MonkeyPatch, *argv: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *argv])
    main.cli_router()


def test_display_version_is_the_plain_version_on_an_empty_line(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(release_line, "RELEASE_LINE", "")
    assert release_line.display_version() == crab.__version__


def test_display_version_adds_the_line(partner_line: str) -> None:
    assert release_line.display_version() == partner_line


def test_version_flag_shows_the_line(
    partner_line: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exc:
        _crab(monkeypatch, "--version")
    assert exc.value.code == 0
    assert capsys.readouterr().out == f"crab {partner_line}\n"


def test_info_text_shows_the_line(
    partner_line: str,
    info_root: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _crab(monkeypatch, "info")
    first = capsys.readouterr().out.splitlines()[0]
    assert first == f"CRAB {partner_line}  (contract schema v{contract.CONTRACT_SCHEMA})"


def test_info_json_keeps_the_version_plain_and_names_the_line(
    partner_line: str,
    info_root: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _crab(monkeypatch, "info", "--json")
    data = json.loads(capsys.readouterr().out)
    assert data["crab_version"] == crab.__version__
    assert data["crab_line"] == "sbatchman"


def test_doctor_install_line_shows_the_line(partner_line: str) -> None:
    check = doctor.check_install()
    assert (check.status, check.summary) == ("ok", f"CRAB {partner_line}")
