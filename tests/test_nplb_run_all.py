"""examples/nplb/run_all.sh: every state is set, submitted and waited for, on fake commands."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"
# The queue holds a job for two looks after each `crab run`.
SQUEUE = 'n=$(cat "$W/busy" 2>/dev/null || echo 0); ((n)) && { echo job; echo $((n - 1)) > "$W/busy"; }; exit 0'


@pytest.fixture
def world(tmp_path: Path) -> Path:
    scripts = tmp_path / "examples" / "nplb"
    shutil.copytree(NPLB / "final", scripts / "final")
    shutil.copy(NPLB / "run_all.sh", scripts)
    for path, text in (
        (scripts / "state.py", 'echo "set $1" >> "$W/log"; [[ $1 != "${BAD:-}" ]]'),
        (scripts / "results.py", 'echo "VERDICT: FAIL"; echo results >> "$W/log"; exit 1'),
        (
            tmp_path / ".venv" / "bin" / "crab",
            'echo "run ${4##*/}" >> "$W/log"; echo 2 > "$W/busy"',
        ),
        (tmp_path / "bin" / "squeue", SQUEUE),
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/usr/bin/env bash\n" + text + "\n")
        path.chmod(0o755)
    return tmp_path


def run(world: Path, *states: str, **more: str) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "W": str(world), "RUN_ALL_WAIT": "0.05", "NODES": "n1", **more}
    env |= {"SBATCH_PARTITION": "part", "PATH": f"{world / 'bin'}:{os.environ['PATH']}"}
    command = ["bash", str(world / "examples" / "nplb" / "run_all.sh"), *states]
    return subprocess.run(command, env=env, capture_output=True, text=True, timeout=30)


def test_by_default_it_does_the_three_other_states_with_ar_off(world: Path) -> None:
    done = run(world)
    assert done.returncode == 0 and "ALL DONE" in done.stdout, done.stdout + done.stderr
    log = (world / "log").read_text().splitlines()
    states = [line.split()[1] for line in log[::3]]
    assert log[:3] == [f"set {states[0]}", f"run {states[0]}.json", "results"]
    every = {path.stem for path in (NPLB / "final").glob("sr-*_ar-off_*.json")}
    assert len(states) == 3 and set(states) == every - {"sr-on_ar-off_nplb-on"}


def test_it_stops_when_a_state_cannot_be_set_and_says_how_to_go_on(world: Path) -> None:
    states = ("sr-off_ar-off_nplb-on", "sr-off_ar-off_nplb-off", "sr-on_ar-off_nplb-off")
    done = run(world, *states, BAD=states[1])
    assert done.returncode == 1
    assert f"To go on: examples/nplb/run_all.sh {states[1]} {states[2]}" in done.stdout
    assert f"run {states[1]}.json" not in (world / "log").read_text()


def test_an_unknown_state_is_refused_before_anything_starts(world: Path) -> None:
    done = run(world, "sr-off_ar-off_nplb-on", "typo")
    assert done.returncode == 1 and "no config final/typo.json" in done.stderr
    assert not (world / "log").exists()
