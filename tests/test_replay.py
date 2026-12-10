"""CRAB wrappers carry the module-level `read_data(path)` SbatchMan's `visualize --crab` calls.

Every successful collected app's stdout and stderr are saved under
`<exp>/artifacts/run_<n>/app_<id>/`, and a wrapper subclass named `app` gains a module function
that rebuilds the app from the job's config, parses the saved output, and returns rows. A wrapper
that defines its own module-level `read_data` keeps it, and any replay error only prints a line.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import MagicMock

from crab.wrappers.replay import STDERR_NAME, STDOUT_NAME, save_replay_files

_PARSING_WRAPPER = """\
import os

from crab.wrappers.base import base


class app(base):
    metadata = [{"name": "wall_time", "unit": "seconds", "conv": 1}]

    def read_data(self):
        with open(os.path.join(self.run_dir, "pw.out"), "w") as f:
            f.write("written")
        return [{"wall_time": float(self.stdout.strip()) + self.extra}]
"""

_RAISING_WRAPPER = """\
from crab.wrappers.base import base


class app(base):
    metadata = [{"name": "wall_time", "unit": "seconds", "conv": 1}]

    def read_data(self):
        raise ValueError("boom")
"""

_PLAIN_WRAPPER = """\
from crab.wrappers.base import base


class app(base):
    metadata = [{"name": "wall_time", "unit": "seconds", "conv": 1}]

    def read_data(self):
        return [{"wall_time": float(self.stdout.strip())}]
"""


def _app(
    id_num: int,
    *,
    collect: bool = True,
    returncode: int = 0,
    stdout: str | None = "",
    stderr: str | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id_num=id_num,
        collect_flag=collect,
        process=SimpleNamespace(returncode=returncode),
        stdout=stdout,
        stderr=stderr,
    )


def _load_wrapper(path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(path.stem, str(path))
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_saves_only_collected_zero_exit_apps_with_output(tmp_path: Path) -> None:
    apps = [
        _app(0, stdout="hello\n", stderr="oops\n"),
        _app(1, collect=False),
        _app(2, returncode=1),
        _app(3, stdout=None),
        _app(4, stdout=""),  # empty output is still saved
    ]
    save_replay_files(apps, str(tmp_path), 4, MagicMock())

    run_dir = tmp_path / "artifacts" / "run_4"
    assert sorted(p.name for p in run_dir.iterdir()) == ["app_0", "app_4"]
    assert (run_dir / "app_0" / STDOUT_NAME).read_text(encoding="utf-8") == "hello\n"
    assert (run_dir / "app_0" / STDERR_NAME).read_text(encoding="utf-8") == "oops\n"
    assert (run_dir / "app_4" / STDOUT_NAME).read_text(encoding="utf-8") == ""
    assert (run_dir / "app_4" / STDERR_NAME).read_text(encoding="utf-8") == ""


def test_an_unwritable_destination_only_warns(tmp_path: Path) -> None:
    (tmp_path / "artifacts").write_text("a file where the folder should be")
    log = MagicMock()
    save_replay_files([_app(0, stdout="x")], str(tmp_path), 1, log)
    assert log.warning.call_count == 1


def test_a_loaded_wrapper_module_gets_read_data(tmp_path: Path) -> None:
    wrapper = tmp_path / "plain.py"
    wrapper.write_text(_PLAIN_WRAPPER, encoding="utf-8")

    module = _load_wrapper(wrapper)

    assert callable(module.read_data)
    assert module.read_data(str(tmp_path / "notes.txt")) is None


def test_a_wrappers_own_module_read_data_wins(tmp_path: Path) -> None:
    wrapper = tmp_path / "own.py"
    wrapper.write_text(
        _PLAIN_WRAPPER + "\n\ndef read_data(path):\n    return [{'own': path}]\n",
        encoding="utf-8",
    )

    module = _load_wrapper(wrapper)

    assert module.read_data("anything") == [{"own": "anything"}]


def test_read_data_replays_a_saved_run(tmp_path: Path, capsys) -> None:
    raiser = tmp_path / "raiser.py"
    raiser.write_text(_RAISING_WRAPPER, encoding="utf-8")
    parser = tmp_path / "parser.py"
    parser.write_text(_PARSING_WRAPPER, encoding="utf-8")

    job = tmp_path / "job"
    job.mkdir()
    config = {
        "experiments": {
            "exp": {
                "apps": {
                    "0": {"path": str(raiser), "collect": True},
                    "1": {"args": "-x"},  # no path: not a slot
                    "3": {
                        "path": str(parser),
                        "args": "-msgsize 1024",
                        "collect": True,
                        "extra": 5,
                    },
                }
            }
        }
    }
    (job / "config.json").write_text(json.dumps(config), encoding="utf-8")
    run_dir = job / "exp" / "artifacts" / "run_7"
    slot_0 = run_dir / "app_0"
    slot_1 = run_dir / "app_1"
    slot_0.mkdir(parents=True)
    slot_1.mkdir()
    (slot_0 / STDOUT_NAME).write_text("1.0\n", encoding="utf-8")
    stdout = slot_1 / STDOUT_NAME
    stdout.write_text("1.5\n", encoding="utf-8")
    (slot_1 / STDERR_NAME).write_text("noise\n", encoding="utf-8")
    (slot_1 / "other.txt").write_text("not crab", encoding="utf-8")
    before = sorted(p.name for p in slot_1.iterdir())

    module = _load_wrapper(parser)
    rows = module.read_data(str(stdout))

    # Key "3" is slot 1 (only apps with a path count), and "extra" reached the app: 1.5 + 5.
    assert rows == [{"run_id": 7, "msg_size": 1024, "wall_time_seconds": 6.5}]
    assert module.read_data(str(slot_1 / "other.txt")) is None
    # The wrapper wrote pw.out into its run dir: a temporary copy, never the artifact folder.
    assert sorted(p.name for p in slot_1.iterdir()) == before
    assert not any(p.name == "pw.out" for p in slot_1.rglob("*"))

    raiser_module = _load_wrapper(raiser)
    assert raiser_module.read_data(str(slot_0 / STDOUT_NAME)) is None
    stderr = capsys.readouterr().err
    assert "CRAB: skipped" in stderr
    assert "boom" in stderr
