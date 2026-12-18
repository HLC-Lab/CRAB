"""A preset's optional `fabric_levels`: names of the switch-tree levels, leaf first."""

from __future__ import annotations

from typing import Any

import pytest

from crab.core.execution.settings import from_preset


def test_fabric_levels_are_read_as_a_tuple() -> None:
    settings = from_preset({"scheduler": "slurm", "fabric_levels": ["leaf", "cell", "system"]}, "p")
    assert settings.fabric_levels == ("leaf", "cell", "system")


def test_a_single_level_is_allowed() -> None:
    settings = from_preset({"scheduler": "slurm", "fabric_levels": ["rack"]}, "p")
    assert settings.fabric_levels == ("rack",)


def test_absent_key_leaves_none() -> None:
    assert from_preset({"scheduler": "slurm"}, "p").fabric_levels is None


def test_absent_key_leaves_none_for_a_local_preset() -> None:
    assert from_preset({"scheduler": "local"}, "p").fabric_levels is None


def test_a_local_preset_can_name_levels() -> None:
    settings = from_preset({"scheduler": "local", "fabric_levels": ["leaf", "spine"]}, "p")
    assert settings.fabric_levels == ("leaf", "spine")


@pytest.mark.parametrize(
    ("value", "message"),
    [
        ("leaf", "must be a non-empty list of level names, leaf first."),
        ({"leaf": 1}, "must be a non-empty list of level names, leaf first."),
        ([], "must be a non-empty list of level names, leaf first."),
        (["leaf", 3], "level names must be non-empty strings"),
        (["leaf", ""], "level names must be non-empty strings"),
        (["leaf", "  "], "level names must be non-empty strings"),
        (["leaf", "cell", "cell"], "duplicate name 'cell'."),
    ],
)
def test_bad_fabric_levels_are_refused(value: Any, message: str) -> None:
    with pytest.raises(ValueError) as error:
        from_preset({"scheduler": "slurm", "fabric_levels": value}, "p")
    text = str(error.value)
    assert text.startswith("preset 'p': fabric_levels:")
    assert message in text
