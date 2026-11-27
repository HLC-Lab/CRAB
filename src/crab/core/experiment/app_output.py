"""Saving each app's stdout and stderr for every run.

The text is written to `<exp_dir>/logs/run_<n>/app_<id>.out` and `.err` (UTF-8, as the wrapper
already decoded it), for successful and failed runs, whatever `retain_files` says. Both files
exist for an app that ran, even when empty: a missing file would not tell "empty" from "not
saved". An app that did not run (`stdout` is None) gets none. A write error is logged and
skipped: saved output is an extra and never fails a run.
"""

from __future__ import annotations

import os
from typing import Any


def save_app_output(apps: list[Any], exp_dir: str, run_id: int, log: Any) -> None:
    folder = os.path.join(exp_dir, "logs", f"run_{run_id}")
    for app in apps:
        if getattr(app, "stdout", None) is None:
            continue
        base = os.path.join(folder, f"app_{app.id_num}")
        try:
            os.makedirs(folder, exist_ok=True)
            for suffix, text in ((".out", app.stdout), (".err", app.stderr or "")):
                with open(base + suffix, "w", encoding="utf-8") as f:
                    f.write(text)
        except OSError as e:
            log.warning(f"app {app.id_num}: could not save its output in run {run_id}: {e}")
