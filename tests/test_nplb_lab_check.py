"""examples/nplb/mount.sh, check.sh and results.py: the lab's checks before and after the final tests.

The shell scripts run against a fake ssh, findmnt, mount and mpirun in tmp_path; nothing here reaches
another machine or mounts anything.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"

# Runs the remote script here, with the fake commands first in PATH and HOST in the environment.
FAKE_SSH = """#!/usr/bin/env bash
while [[ ${1:-} == -o ]]; do shift 2; done
export HOST=$1; shift
[[ -e $WORLD/$HOST.down ]] && { echo "ssh: connect to host $HOST: No route to host" >&2; exit 255; }
if (($# == 1)); then exec bash -c "$1"; fi
exec "$@"
"""
# A node sees the folder when <world>/<host>.mounted exists: `test` and `python` look at that file.
FAKE_TIMEOUT = """#!/usr/bin/env bash
shift
case $1 in
    test) [[ -e $WORLD/$HOST.mounted ]] ;;
    mount) echo "$HOST $*" >>"$WORLD/log"
        [[ -e $WORLD/$HOST.refuse && ! -e $WORLD/$HOST.exported ]] && { echo "mount.nfs: access denied by server" >&2; exit 32; }
        touch "$WORLD/$HOST.mounted" ;;
    *mpirun) printf 'started on a\\nstarted on b\\n' ;;
    .venv/bin/crab) [[ -e $WORLD/$HOST.badport ]] && { echo "port mlx5_2:1 is down"; exit 1; }; exit 0 ;;
    *) [[ -e $WORLD/$HOST.mounted ]] ;;
esac
"""
# exportfs -o OPTIONS HOST:PATH, refused when <world>/noexport exists.
FAKE_EXPORTFS = """#!/usr/bin/env bash
echo "exportfs $*" >>"$WORLD/log"
[[ -e $WORLD/noexport ]] && { echo "exportfs: Failed to resolve" >&2; exit 1; }
touch "$WORLD/${3%%:*}.exported"
"""
QUIET = "#!/usr/bin/env bash\nexit 0\n"
GRID = '#!/usr/bin/env bash\necho "VERDICT: OK"\n'


@pytest.fixture
def world(tmp_path: Path) -> Path:
    """A checkout copy with the two scripts, and a bin folder of fakes."""
    scripts = tmp_path / "share" / "checkout" / "examples" / "nplb"
    scripts.mkdir(parents=True)
    for name in ("mount.sh", "check.sh"):
        shutil.copy(NPLB / name, scripts / name)
    (tmp_path / "share" / "checkout" / ".venv" / "bin").mkdir(parents=True)
    programs = tmp_path / "lab" / "blink-gpu" / "build-cuda" / "bin"
    programs.mkdir(parents=True)
    (tmp_path / "bin").mkdir()
    fakes = {
        tmp_path / "bin" / "ssh": FAKE_SSH,
        tmp_path / "bin" / "timeout": FAKE_TIMEOUT,
        tmp_path / "bin" / "exportfs": FAKE_EXPORTFS,
        scripts / "node_tools.sh": GRID,
        tmp_path / "share" / "checkout" / ".venv" / "bin" / "python": QUIET,
        **{tmp_path / "bin" / n: QUIET for n in ("findmnt", "umount", "nvidia-smi", "squeue")},
        **{
            programs / n: QUIET
            for n in ("pairwise_b", "alltoall_comm_only", "allgather_comm_only", "allreduce_b")
        },
    }
    for path, text in fakes.items():
        path.write_text(text)
        path.chmod(0o755)
    return tmp_path


def run(world: Path, script: str, *hosts: str) -> subprocess.CompletedProcess[str]:
    env = {
        "PATH": f"{world / 'bin'}:{os.environ['PATH']}",
        "WORLD": str(world),
        "LAB": str(world / "lab"),
        "HEAD": "head",
    }
    path = world / "share" / "checkout" / "examples" / "nplb" / script
    return subprocess.run(
        ["bash", str(path), *hosts], env=env, capture_output=True, text=True, timeout=60
    )


def test_mount_touches_only_the_nodes_that_miss_the_folder(world: Path) -> None:
    (world / "a.mounted").touch()
    done = run(world, "mount.sh", "head", "a", "b")
    assert done.returncode == 0, done.stdout + done.stderr
    assert done.stdout.splitlines() == [
        "head OK   holds the folder",
        "a OK   already mounted",
        "b OK   mounted now",
    ]
    share = world / "share"
    assert (world / "log").read_text() == f"b mount -t nfs head:{share} {share}\n"


def test_mount_names_the_node_and_the_reason_when_it_fails(world: Path) -> None:
    for name in ("a.refuse", "noexport", "b.down"):
        (world / name).touch()
    done = run(world, "mount.sh", "a", "b")
    assert done.returncode == 1
    first, second = done.stdout.splitlines()
    assert first.startswith("a FAIL cannot mount head:") and first.endswith("Failed to resolve")
    assert second == "b FAIL ssh: ssh: connect to host b: No route to host"


def test_mount_shares_the_folder_with_a_node_that_is_refused(world: Path) -> None:
    (world / "a.refuse").touch()
    done = run(world, "mount.sh", "a")
    assert (done.returncode, done.stdout) == (0, "a OK   mounted now, after sharing it with a\n")
    exports = [ln for ln in (world / "log").read_text().splitlines() if ln.startswith("exportfs")]
    share = world / "share"
    assert exports == [f"exportfs -o rw,sync,no_root_squash,no_subtree_check a:{share}"]


@pytest.mark.parametrize("script", ["mount.sh", "check.sh"])
def test_without_hosts_the_scripts_say_what_to_run(world: Path, script: str) -> None:
    done = run(world, script)
    assert done.returncode == 2
    assert "lab_setup.sh" in done.stderr


def test_check_passes_on_a_healthy_lab_and_fits_one_screen(world: Path) -> None:
    done = run(world, "check.sh", "a", "b")
    assert done.returncode == 0, done.stdout + done.stderr
    assert done.stdout.splitlines()[-1] == "VERDICT: OK, start the check run"
    assert len(done.stdout.splitlines()) <= 38


def test_check_names_the_failed_steps(world: Path) -> None:
    (world / "b.badport").touch()
    (world / "lab" / "blink-gpu" / "build-cuda" / "bin" / "allreduce_b").unlink()
    done = run(world, "check.sh", "a", "b")
    assert done.returncode == 1
    lines = done.stdout.splitlines()
    assert "port mlx5_2:1 is down" in lines
    assert "FAIL missing: allreduce_b" in lines
    assert lines[-1] == "VERDICT: FAIL in step 3 5"


def make_run(folder: Path, log: str, *, drop: str = "") -> Path:
    """A finished run of two experiments, two runs each: alone 1 ms, against the aggressor 2 ms."""
    app = {"args": "-msgsize 67108864 -iter 2", "collect": True}
    aggressor = {"args": "-msgsize 1 -endl", "collect": False}
    options = {"minruns": 2, "maxruns": 2}
    experiments = {
        "e01_perm_alone": {"local_options": options, "apps": {"0": app}},
        "e02_perm_steady": {"local_options": options, "apps": {"0": app, "1": aggressor}},
    }
    folder.mkdir()
    (folder / "config.json").write_text(json.dumps({"experiments": experiments}))
    (folder / "slurm_output.log").write_text(log)
    for name, seconds in (("e01_perm_alone", 0.001), ("e02_perm_steady", 0.002)):
        (folder / name).mkdir()
        if name != drop:
            rows = "".join(f"{r},67108864,0,0,{seconds},0,0\n" for r in (1, 1, 2, 2))
            header = "run_id,msg_size,0_Avg-Duration_s,0_Min-Duration_s,0_Max-Duration_s,0_M,0_R\n"
            (folder / name / "data_app_0.csv").write_text(header + rows)
    return folder


def results(folder: Path) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, str(NPLB / "results.py"), str(folder)]
    return subprocess.run(command, capture_output=True, text=True, timeout=60)


DONE = "[13:00:00] INFO CRAB  All experiments finished\n[13:00:00] INFO CRAB  Engine run finished\n"


def test_results_show_speed_slowdown_and_a_complete_run(tmp_path: Path) -> None:
    done = results(make_run(tmp_path / "run", DONE))
    lines = done.stdout.splitlines()
    assert lines[0] == "run: finished, 4 of 4 results"
    assert lines[2].split() == ["perm", "alone", "1.000", "537Gb/s", "+-0%"]
    assert lines[3].split() == ["perm", "steady", "2.000", "x2.00", "+-0%"]
    assert (lines[-1], done.returncode) == ("VERDICT: OK, complete", 0)


def test_results_do_not_trust_the_finished_line_when_an_app_failed(tmp_path: Path) -> None:
    log = "\x1b[2m[13:00:00]\x1b[0m \x1b[31mERROR\x1b[0m \x1b[34mCRAB\x1b[0m │ e02 │ App 0  FAILED  exit=1\n"
    done = results(make_run(tmp_path / "run", log + DONE, drop="e02_perm_steady"))
    assert "2 of 4 results" in done.stdout
    assert "  e02 App 0  FAILED  exit=1" in done.stdout
    assert "no data" in done.stdout
    assert (done.stdout.splitlines()[-1], done.returncode) == ("VERDICT: FAIL", 1)


def test_results_say_why_the_node_check_refused_a_test(tmp_path: Path) -> None:
    log = (
        "[10:00:00] ERROR CRAB  Experiment e01 failed: node check failed before the first run: x\n"
        "  - n2: mlx5_0 is not on this node\n"
        "[10:00:01] ERROR CRAB  Experiment e02 failed: node check failed before the first run: x\n"
        "  - n2: mlx5_0 is not on this node\n"
    )
    done = results(make_run(tmp_path / "run", log))
    lines = done.stdout.splitlines()
    at = next(i for i, line in enumerate(lines) if "error lines" in line)
    assert lines[at + 1] == "  - n2: mlx5_0 is not on this node"
    assert done.stdout.count("n2: mlx5_0") == 1
