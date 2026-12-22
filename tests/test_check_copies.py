"""`scripts/check_copies.py`: a fix must land in both copies of the same code.

The first test runs the real check on this checkout. On `develop` the copy does not exist and there is
nothing to compare; on `sbatchman` both files do, so a merge or a fix that reaches one alone fails here.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]

_spec = importlib.util.spec_from_file_location("check_copies", REPO / "scripts" / "check_copies.py")
assert _spec is not None and _spec.loader is not None
check_copies = importlib.util.module_from_spec(_spec)
sys.modules["check_copies"] = check_copies  # dataclasses look their module up
_spec.loader.exec_module(check_copies)

PAIR = check_copies.PAIRS[0]
ORIGINAL = (REPO / PAIR.original).read_text()


def _copy_of(source: str) -> str:
    """The campaign library as someone would make it from `source`: renamed, other comments."""
    for old, new in (
        ("LibraryStore", "CampaignLibraryStore"),
        ("LibraryEntry", "CampaignEntry"),
        ("experiments_dir", "campaign_library_dir"),
        ('"config"', '"campaign"'),
        ("config id", "campaign id"),
        ("config file", "campaign file"),
        ("saved config", "saved campaign"),
        ("config: dict", "spec: dict"),
        ("config=config", "spec=spec"),
        ("# atomic", "# one step"),
    ):
        assert old in source, old
        source = source.replace(old, new)
    return source


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    """A checkout holding the original and an agreeing copy."""
    for path, text in ((PAIR.original, ORIGINAL), (PAIR.copy, _copy_of(ORIGINAL))):
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
    return tmp_path


def _edit(file: Path, old: str, new: str) -> None:
    text = file.read_text()
    assert text.count(old) == 1, old
    file.write_text(text.replace(old, new))


def test_the_copies_in_this_checkout_agree() -> None:
    assert check_copies.main([]) == 0, "run scripts/check_copies.py for the list"


def test_a_renamed_copy_agrees(tree: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert check_copies.main([], root=tree) == 0
    assert "agree" in capsys.readouterr().out


@pytest.mark.parametrize("changed", [PAIR.original, PAIR.copy])
@pytest.mark.parametrize(
    ("old", "new", "name"),
    [
        ("_MAX_SLUG = 60", "_MAX_SLUG = 50", "_MAX_SLUG"),
        ("_VALID_ID.fullmatch(", "_VALID_ID.match(", "CampaignLibraryStore._path"),
        ("reverse=True", "reverse=False", "CampaignLibraryStore.list"),
    ],
)
def test_a_fix_in_one_file_alone_is_named(
    tree: Path, capsys: pytest.CaptureFixture[str], changed: str, old: str, new: str, name: str
) -> None:
    _edit(tree / changed, old, new)

    assert check_copies.main([], root=tree) == 1
    out = capsys.readouterr().out
    assert f"  {name}: the code differs" in out
    assert out.count("the code differs") == 1


def test_a_message_that_changes_in_one_file_alone_is_named(tree: Path) -> None:
    _edit(tree / PAIR.original, "Invalid config id", "Bad config id")
    assert check_copies.main([], root=tree) == 1


def test_a_new_function_on_one_side_is_named(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    file = tree / PAIR.original
    file.write_text(file.read_text() + "\n\ndef _lock() -> None:\n    return None\n")
    assert check_copies.main([], root=tree) == 1
    assert f"_lock: only in {PAIR.original}" in capsys.readouterr().out


def test_what_is_meant_to_differ_does_not_count(tree: Path) -> None:
    _edit(tree / PAIR.original, "deepcopy(src.config)", "dict(src.config)")
    _edit(tree / PAIR.original, "copied += 1", "copied += 2")
    assert check_copies.main([], root=tree) == 0


def test_without_the_copy_there_is_nothing_to_compare(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tree / PAIR.copy).unlink()
    assert check_copies.main([], root=tree) == 0
    assert "nothing to compare" in capsys.readouterr().out


def test_a_copy_that_does_not_parse_is_an_error(tree: Path) -> None:
    (tree / PAIR.copy).write_text("def broken(:\n")
    assert check_copies.main([], root=tree) == 2


def _git(tree: Path, *args: str) -> None:
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"]
    subprocess.run(["git", "-C", str(tree), *identity, *args], check=True, capture_output=True)


def test_the_copy_can_come_from_another_branch(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The use on `develop`: its checkout has the original alone, the other branch has the copy."""
    _git(tree, "init", "-q", "-b", "partner")
    _git(tree, "add", PAIR.original, PAIR.copy)
    _git(tree, "commit", "-q", "-m", "both")
    (tree / PAIR.copy).unlink()
    assert check_copies.main(["--ref", "partner"], root=tree) == 0

    _edit(tree / PAIR.original, "_MAX_SLUG = 60", "_MAX_SLUG = 50")
    capsys.readouterr()
    assert check_copies.main(["--ref", "partner"], root=tree) == 1
    assert "on partner differ" in capsys.readouterr().out
    assert check_copies.main(["--ref", "partner", "--warn"], root=tree) == 0
    assert capsys.readouterr().out.startswith(f"::warning file={PAIR.original}::")


def test_an_unknown_ref_is_an_error(tree: Path) -> None:
    _git(tree, "init", "-q")
    assert check_copies.main(["--ref", "no-such-branch"], root=tree) == 2
