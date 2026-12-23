"""A preset's optional `fabric_hint` and `fabric_torus_dims`: how the fabric should be drawn."""

from __future__ import annotations

from typing import Any

import pytest

from crab.core.execution.settings import from_preset


@pytest.mark.parametrize("hint", ["tree", "dragonfly"])
def test_a_hint_is_read(hint: str) -> None:
    settings = from_preset({"scheduler": "slurm", "fabric_hint": hint}, "p")
    assert settings.fabric_hint == hint
    assert settings.fabric_torus_dims is None


def test_absent_keys_leave_none() -> None:
    settings = from_preset({"scheduler": "slurm"}, "p")
    assert settings.fabric_hint is None
    assert settings.fabric_torus_dims is None


@pytest.mark.parametrize("dims", [[16], [8, 8], [8, 8, 4], [24, 23, 24, 2, 3, 2]])
def test_a_torus_takes_one_to_six_dims(dims: list[int]) -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "torus", "fabric_torus_dims": dims}
    settings = from_preset(preset, "p")
    assert settings.fabric_hint == "torus"
    assert settings.fabric_torus_dims == tuple(dims)


def test_a_local_preset_can_declare_a_torus() -> None:
    preset = {"scheduler": "local", "fabric_hint": "torus", "fabric_torus_dims": [2, 2]}
    assert from_preset(preset, "p").fabric_torus_dims == (2, 2)


@pytest.mark.parametrize("value", ["ring", "Tree", "", 3, None, ["tree"]])
def test_an_unknown_hint_names_the_key_and_the_allowed_values(value: Any) -> None:
    with pytest.raises(ValueError) as error:
        from_preset({"scheduler": "slurm", "fabric_hint": value}, "p")
    text = str(error.value)
    assert text.startswith("preset 'p': fabric_hint:")
    assert "tree, dragonfly, torus" in text


def test_torus_without_dims_is_refused() -> None:
    with pytest.raises(ValueError) as error:
        from_preset({"scheduler": "slurm", "fabric_hint": "torus"}, "p")
    assert str(error.value).startswith("preset 'p': fabric_torus_dims:")
    assert "torus" in str(error.value)


@pytest.mark.parametrize("hint", ["tree", "dragonfly", None])
def test_dims_without_a_torus_are_refused(hint: str | None) -> None:
    preset: dict[str, Any] = {"scheduler": "slurm", "fabric_torus_dims": [4, 4]}
    if hint is not None:
        preset["fabric_hint"] = hint
    with pytest.raises(ValueError) as error:
        from_preset(preset, "p")
    text = str(error.value)
    assert text.startswith("preset 'p': fabric_torus_dims:")
    assert "fabric_hint" in text


@pytest.mark.parametrize(
    "dims",
    [[], [2] * 7, [4, 0], [4, -1], [4, 2.5], [4, "4"], [4, True], "4x4", {"x": 4}, None],
)
def test_bad_dims_are_refused(dims: Any) -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "torus", "fabric_torus_dims": dims}
    with pytest.raises(ValueError) as error:
        from_preset(preset, "p")
    text = str(error.value)
    assert text.startswith("preset 'p': fabric_torus_dims:")
    assert "1 to 6 positive integers" in text


@pytest.mark.parametrize(
    ("wrap", "flags"), [(False, (False, False)), ([True, False], (True, False))]
)
def test_a_wrap_is_one_flag_or_one_per_axis(wrap: Any, flags: tuple[bool, ...]) -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "torus", "fabric_torus_dims": [4, 4]}
    assert from_preset(preset, "p").fabric_torus_wrap is None
    assert from_preset({**preset, "fabric_torus_wrap": wrap}, "p").fabric_torus_wrap == flags


@pytest.mark.parametrize("wrap", [[True], [True, 1], "yes", None])
def test_a_bad_wrap_names_the_key(wrap: Any) -> None:
    preset = {"scheduler": "slurm", "fabric_hint": "torus", "fabric_torus_dims": [4, 4]}
    with pytest.raises(ValueError) as error:
        from_preset({**preset, "fabric_torus_wrap": wrap}, "p")
    assert str(error.value).startswith("preset 'p': fabric_torus_wrap:")


def test_a_wrap_without_a_torus_is_refused() -> None:
    with pytest.raises(ValueError) as error:
        from_preset({"scheduler": "slurm", "fabric_torus_wrap": True}, "p")
    assert str(error.value).startswith("preset 'p': fabric_torus_wrap:")
