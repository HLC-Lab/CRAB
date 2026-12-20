"""`crab info` tells a client whether the parts of a preset that shape `crab fabric` changed."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from crab.cli.contract import gather_info

pytestmark = pytest.mark.usefixtures("real_preset_dirs")

PHYSICAL: dict[str, Any] = {
    "source": "vendor guide",
    "kinds": [{"name": "leaf", "level": 0, "groups": "leaf[1-4]", "model": "Quantum-2"}],
}


@pytest.fixture
def overrides(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "overrides"
    directory.mkdir()
    monkeypatch.setenv("CRAB_PATH_PRESETS", str(directory))
    return directory


def _entry(overrides: Path, tmp_path: Path, body: dict[str, Any]) -> dict[str, Any]:
    (overrides / "lab.json").write_text(json.dumps({"lab": {"scheduler": "slurm", **body}}))
    return next(p for p in gather_info(tmp_path)["presets"] if p["name"] == "lab")


def test_a_preset_without_fabric_parts_has_no_digest(overrides: Path, tmp_path: Path) -> None:
    assert "fabric_digest" not in _entry(overrides, tmp_path, {})


def test_a_documented_network_gives_a_digest_that_follows_its_content(
    overrides: Path, tmp_path: Path
) -> None:
    first = _entry(overrides, tmp_path, {"fabric_physical": PHYSICAL})["fabric_digest"]
    again = _entry(overrides, tmp_path, {"fabric_physical": PHYSICAL})["fabric_digest"]
    changed = json.loads(json.dumps(PHYSICAL))
    changed["kinds"][0]["model"] = "Quantum-3"
    other = _entry(overrides, tmp_path, {"fabric_physical": changed})["fabric_digest"]
    assert isinstance(first, str) and first
    assert again == first
    assert other != first


def test_the_hint_feeds_the_digest(overrides: Path, tmp_path: Path) -> None:
    plain = _entry(overrides, tmp_path, {"fabric_hint": "tree"})["fabric_digest"]
    dragon = _entry(overrides, tmp_path, {"fabric_hint": "dragonfly"})["fabric_digest"]
    assert plain != dragon
