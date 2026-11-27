"""Every run saves each app's stdout and stderr to `<exp>/logs/run_<n>/app_<id>.out` / `.err`,
for successful and failed runs, whatever `retain_files` says, unless `save_app_output` is false."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from crab.core.experiment.app_output import save_app_output
from crab.core.experiment.runner import ExperimentRunner
from settings_fixtures import LOCAL_DIRECT

_WRAPPER = (
    "from crab.wrappers.base import base\n\n"
    "class app(base):\n"
    "    metadata = [{'name': 'v', 'unit': 'x', 'conv': True}]\n\n"
    "    def run_app(self):\n"
    "        return %r\n\n"
    "    def read_data(self):\n"
    "        return [{'v': 1.0}]\n"
)

_SAY = "sh -c 'echo hello; echo oops >&2; echo kept > keep.txt'"
_FAIL = "sh -c 'echo hello; echo oops >&2; exit 1'"
_BAD_UTF8 = 'sh -c \'printf "a\\377b"; printf "c\\377d" >&2\''


def _run(tmp_path: Path, command: str, **options: Any) -> Path:
    wrapper = tmp_path / "w.py"
    wrapper.write_text(_WRAPPER % command)
    runner = ExperimentRunner(
        exp_name="e",
        config={
            "apps": {"0": {"path": str(wrapper), "collect": True}},
            "local_options": {"minruns": "1", "maxruns": "1", **options},
        },
        global_options={"numnodes": "1"},
        node_list=["n1"],
        output_dir=str(tmp_path / "out"),
        logger=MagicMock(),
        settings=LOCAL_DIRECT,
    )
    runner.setup()
    runner.execute(str(tmp_path / "out"))
    return Path(runner.exp_dir)


def test_saved_when_retain_files_false(tmp_path: Path) -> None:
    exp = _run(tmp_path, _SAY, retain_files=False)
    assert not (exp / "run_1").exists()
    assert (exp / "logs" / "run_1" / "app_0.out").read_text() == "hello\n"
    assert (exp / "logs" / "run_1" / "app_0.err").read_text() == "oops\n"


def test_saved_with_default_options(tmp_path: Path) -> None:
    exp = _run(tmp_path, _SAY)
    assert (exp / "run_1").is_dir()
    assert (exp / "logs" / "run_1" / "app_0.out").read_text() == "hello\n"
    assert (exp / "logs" / "run_1" / "app_0.err").read_text() == "oops\n"


@pytest.mark.parametrize("value", [False, "false"])
def test_disabled_writes_no_logs_folder(tmp_path: Path, value: Any) -> None:
    exp = _run(tmp_path, _SAY, save_app_output=value)
    assert not (exp / "logs").exists()


def test_failed_app_still_saved_and_error_log_unchanged(tmp_path: Path) -> None:
    exp = _run(tmp_path, _FAIL)
    assert (exp / "logs" / "run_1" / "app_0.out").read_text() == "hello\n"
    assert (exp / "logs" / "run_1" / "app_0.err").read_text() == "oops\n"
    assert (exp / "error_app_0.log").read_text() == (
        "App 0 exit=1\n\n--- STDOUT ---\nhello\n\n\n--- STDERR ---\noops\n\n"
    )


def test_app_that_did_not_run_gets_no_files(tmp_path: Path) -> None:
    ran = SimpleNamespace(id_num=0, stdout="", stderr="")
    skipped = SimpleNamespace(id_num=1, stdout=None, stderr=None)
    save_app_output([ran, skipped], str(tmp_path), 3, MagicMock())
    folder = tmp_path / "logs" / "run_3"
    # Both files exist even when empty: a missing file would not tell "empty" from "not saved".
    assert sorted(p.name for p in folder.iterdir()) == ["app_0.err", "app_0.out"]
    assert (folder / "app_0.out").read_text() == ""


def test_nothing_to_write_creates_no_folder(tmp_path: Path) -> None:
    save_app_output(
        [SimpleNamespace(id_num=1, stdout=None, stderr=None)], str(tmp_path), 1, MagicMock()
    )
    assert not (tmp_path / "logs").exists()


def test_invalid_utf8_is_saved_with_replacement_characters(tmp_path: Path) -> None:
    exp = _run(tmp_path, _BAD_UTF8)
    assert (exp / "logs" / "run_1" / "app_0.out").read_text(encoding="utf-8") == "a�b"
    assert (exp / "logs" / "run_1" / "app_0.err").read_text(encoding="utf-8") == "c�d"


def test_unwritable_logs_path_only_warns(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("a file where the directory should be")
    log = MagicMock()
    app = SimpleNamespace(id_num=0, stdout="x", stderr="y")
    save_app_output([app], str(tmp_path), 1, log)
    assert log.warning.call_count == 1
