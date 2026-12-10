"""Replaying a run's saved output, for `sbatchman visualize --crab`.

SbatchMan loads each CRAB wrapper file, calls a module-level `read_data(path)` on every artifact
under `<job>/<exp>/artifacts/run_<n>/app_<slot>/`, and gets back rows or None. CRAB wrappers keep
`read_data` as an app method, so `base.__init_subclass__` installs this module's function into the
wrapper module: it rebuilds the app from the job's `config.json`, gives it the saved stdout and
stderr, and parses them with the same `parse_output` a run uses. The app's run directory is a
temporary copy of the artifact folder, because a wrapper may write files there (the QE wrapper
writes `pw.out`); the job data is never written.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from crab.core.data.msg_size import msg_size_of
from crab.core.data.parse import parse_output

STDOUT_NAME = "crab-stdout.txt"
STDERR_NAME = "crab-stderr.txt"


def save_replay_files(apps: list[Any], exp_dir: str, run_id: int, log: Any) -> None:
    """Save the output of every app `collect_run` parses, for SbatchMan's replay.

    A successful collected run's stdout and stderr go to
    `<exp_dir>/artifacts/run_<run_id>/app_<id>/crab-stdout.txt` and `crab-stderr.txt`, next to
    the wrapper's extra artifacts. A write error is logged and skipped: the files are an extra
    and never fail a run.
    """
    for app in apps:
        if not app.collect_flag:
            continue
        if not (getattr(app, "process", None) is not None and app.process.returncode == 0):
            continue
        if getattr(app, "stdout", None) is None:
            continue
        folder = os.path.join(exp_dir, "artifacts", f"run_{run_id}", f"app_{app.id_num}")
        try:
            os.makedirs(folder, exist_ok=True)
            for name, text in ((STDOUT_NAME, app.stdout), (STDERR_NAME, app.stderr or "")):
                with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
                    f.write(text)
        except OSError as exc:
            log.warning(
                f"app {app.id_num}: could not save its replay output in run {run_id}: {exc}"
            )


def _numbered(name: str, prefix: str) -> int:
    """The number of a folder named `<prefix>_<int>`, else ValueError."""
    head, _sep, suffix = name.partition("_")
    if head != prefix or not suffix.isdigit():
        raise ValueError(f"not a {prefix}_<n> folder: {name!r}")
    return int(suffix)


def _saved_rows(app_cls: Any, out: Path) -> list[dict[str, Any]]:
    """Rebuild the app of `out`'s slot and parse its saved output into replay rows."""
    # Imported here: `crab.core.experiment` imports the runner, which imports this module.
    from crab.core.experiment.apps import RESERVED_APP_KEYS, placed_app_items

    app_dir = out.parent
    run_dir = app_dir.parent
    artifacts = run_dir.parent
    exp_dir = artifacts.parent
    job_dir = exp_dir.parent

    slot = _numbered(app_dir.name, "app")
    run_id = _numbered(run_dir.name, "run")
    if artifacts.name != "artifacts":
        raise ValueError(f"no artifacts folder above {out}")
    config = json.loads((job_dir / "config.json").read_text(encoding="utf-8"))
    placed = placed_app_items(config["experiments"][exp_dir.name]["apps"])
    if slot >= len(placed):
        raise ValueError(f"the config has no app at slot {slot}")
    details = placed[slot][1]

    instance = app_cls(slot, True, details.get("args", ""))
    for key, value in details.items():
        if key not in RESERVED_APP_KEYS:
            setattr(instance, key, value)
    instance.msg_size = msg_size_of(instance.args, instance.default_msg_size)
    stderr_file = app_dir / STDERR_NAME
    instance.set_output(
        out.read_bytes(), stderr_file.read_bytes() if stderr_file.is_file() else b""
    )

    # A wrapper may write into its run directory: give it a throwaway copy of the artifact
    # folder, never the job's own data.
    with tempfile.TemporaryDirectory(prefix="crab-replay-") as tmp_run_dir:
        shutil.copytree(
            app_dir,
            tmp_run_dir,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns(STDOUT_NAME, STDERR_NAME),
        )
        instance.run_dir = tmp_run_dir
        parsed = parse_output(instance)

    rows = []
    for row in parsed.rows:
        data: dict[str, Any] = {"run_id": run_id, "msg_size": instance.msg_size}
        for key in getattr(instance, "keys", []) or []:
            data[key] = row[key]
        for meta in instance.metadata:
            data[f"{meta['name']}_{meta['unit']}"] = row[meta["name"]]
        rows.append(data)
    return rows


def module_read_data(app_cls: Any) -> Callable[[str], list[dict[str, Any]] | None]:
    """Make the module-level `read_data(path)` SbatchMan calls for a wrapper loaded by file.

    A path that is not a saved `crab-stdout.txt` gives None. Anything that goes wrong is reported
    on one stderr line and also gives None: SbatchMan is a reader of the job, never its owner.
    """

    def read_data(path: str) -> list[dict[str, Any]] | None:
        out = Path(path)
        if out.name != STDOUT_NAME:
            return None
        try:
            return _saved_rows(app_cls, out)
        except Exception as exc:
            message = " ".join(str(exc).split())
            print(f"CRAB: skipped {path}: {message}", file=sys.stderr)
            return None

    return read_data
