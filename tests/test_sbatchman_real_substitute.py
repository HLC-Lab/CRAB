"""The SbatchMan jobs files expand and run with SbatchMan's own code, not a simulation of it.

`tests/test_sbatchman_examples.py` substitutes variables with `str.replace`. This file instead calls
SbatchMan's `substitute()` and `load_variable_values()` (public functions of `sbatchman.core.variables`,
the ones `sbatchman launch` itself calls in `sbatchman/core/launcher.py`), runs the expanded
`preprocess` with `bash`, loads the `config.json` it wrote and runs the engine's pre-submit checks on
it. A jobs file whose variables SbatchMan cannot expand (a key with a stray space, a name the regex
does not match) leaves `{name}` in the config and fails here, while the simulated tests still pass.

What this file read in the installed SbatchMan 2.0.4 (`sbatchman/core/variables.py`):

- `substitute(template, variables)` returns the template with every match of
  `(?<!\\$)\\{([^\\s{}\\[\\]]+)(?:\\[([^\\s\\[\\]]+)\\])?\\}` replaced by `str(variables[name])`
  (a tuple value gives its first element). A name missing from `variables` is left as `{name}`.
- `load_variable_values(value, key, base_dir=None)` turns a YAML variable into its list of values
  (a list as it is; a file or directory path into lines or tuples; a `map` into a dict marker).
- `launcher.py` builds the combinations as `itertools.product(*values)` over the variable keys in
  YAML order (global variables first, then the job's own, which win) and calls `substitute` on
  `preprocess` once per combination. This file does the same.

Every jobs file in `examples/sbatchman/` (not `configs.*`) runs. With `CRAB_UMBRELLA_DIR` set to an
umbrella checkout, so do the `benchmarks/*/*.yaml` files there (a case that needs a cluster name or a
map variable is skipped). The tests skip when `sbatchman` is not installed.
"""

from __future__ import annotations

import itertools
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

sbatchman_variables = pytest.importorskip("sbatchman.core.variables")

from crab.cli.validate import check_config_problems  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
EXAMPLES = REPO / "examples" / "sbatchman"
# What a variable that SbatchMan did not expand leaves behind in the config: `{name}`.
LEFTOVER = re.compile(r"\{\w+\}")


def _jobs_files() -> list[Path]:
    files = sorted(p for p in EXAMPLES.glob("*.yaml") if not p.name.startswith("configs."))
    umbrella = os.environ.get("CRAB_UMBRELLA_DIR")
    if umbrella:
        root = Path(umbrella) / "benchmarks"
        files += sorted(p for p in root.glob("*/*.yaml") if not p.name.startswith("configs."))
    return files


def _label(path: Path) -> str:
    try:
        return str(path.relative_to(REPO))
    except ValueError:
        return f"umbrella/{path.parent.name}/{path.name}"


def expand(doc: dict[str, Any], job: dict[str, Any], base_dir: Path) -> list[tuple[dict, str]]:
    """Every (variable assignment, expanded preprocess) of one job, as `sbatchman launch` builds them.

    Raises `ValueError` when a variable needs more than a plain list (a `map`, a cluster name).
    """
    raw = {**doc.get("variables", {}), **job.get("variables", {})}
    template = job.get("preprocess", doc.get("preprocess"))
    assert isinstance(template, str), f"job {job.get('tag')}: no preprocess"
    values: dict[str, Any] = {}
    for key, value in raw.items():
        try:
            values[key] = sbatchman_variables.load_variable_values(value, key, base_dir=base_dir)
        except Exception as error:
            raise ValueError(f"variable {key}: {type(error).__name__}") from error
        if isinstance(values[key], dict):
            raise ValueError(f"variable {key} is a map")
    if not values:
        return [({}, sbatchman_variables.substitute(template, {}))]
    keys = list(values)
    return [
        (dict(zip(keys, combo, strict=True)), sbatchman_variables.substitute(template, assignment))
        for combo in itertools.product(*values.values())
        for assignment in [dict(zip(keys, combo, strict=True))]
    ]


def run_preprocess(text: str, work: Path) -> str:
    """Run the expanded preprocess with bash in `work`; return the text of the config.json it wrote."""
    job_dir = work / "job"
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(work),
        "SBATCHMAN_JOB_DIR": str(job_dir),
        "CRAB_ROOT": str(REPO),
    }
    result = subprocess.run(
        ["bash", "-c", text],
        cwd=work,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return (job_dir / "config.json").read_text()


def _cases() -> list[Any]:
    cases: list[Any] = []
    for path in _jobs_files():
        doc = yaml.safe_load(path.read_text())
        for job in doc["jobs"]:
            try:
                expanded = expand(doc, job, path.parent)
            except ValueError as error:
                cases.append(
                    pytest.param(
                        path,
                        job,
                        {},
                        "",
                        id=f"{_label(path)}-{job.get('tag')}-skipped",
                        marks=pytest.mark.skip(reason=str(error)),
                    )
                )
                continue
            for values, text in expanded:
                cases.append(
                    pytest.param(
                        path, job, values, text, id=f"{_label(path)}-{job['tag']}-{values}"
                    )
                )
    return cases


def test_every_example_file_is_covered() -> None:
    covered = {p.name for p in _jobs_files() if p.parent == EXAMPLES}

    assert covered == {p.name for p in EXAMPLES.glob("*.yaml") if not p.name.startswith("configs.")}
    assert len(covered) == 6


@pytest.mark.parametrize(("path", "job", "values", "text"), _cases())
def test_sbatchman_expands_and_bash_writes_a_config_the_checks_accept(
    path: Path, job: dict[str, Any], values: dict[str, Any], text: str, tmp_path: Path
) -> None:
    config_text = run_preprocess(text, tmp_path)

    assert not LEFTOVER.search(config_text), LEFTOVER.findall(config_text)
    errors, _warnings = check_config_problems(json.loads(config_text))
    assert errors == []
