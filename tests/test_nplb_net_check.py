"""examples/nplb/net_check.py: MPI start, NIC settings and traffic per node pair, on fake commands.

Fake salloc, ssh and mpirun in tmp_path answer for the nodes; nothing here reaches another machine.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "examples" / "nplb" / "net_check.py"
HOSTS = ("n1", "n2", "n3", "n4")

FAKE_SALLOC = """#!/usr/bin/env bash
echo "$*" >> "$WORLD/salloc.log"
while [[ $1 == -* ]]; do shift; done
exec "$@"
"""
# The counters of a node are the number of runs in mpirun.log that used it, 100 timeouts each on n3.
FAKE_SSH = """#!/usr/bin/env bash
while [[ $1 == -o ]]; do shift 2; done
host=$1
script=$(cat)
if [[ $script == *mlnx_qos* ]]; then
    for i in $(seq 16); do echo "SET trust=dscp pfc=$(cat "$WORLD/$host.pfc" 2>/dev/null || echo 00010000) mtu=9000 class=none"; done
    exit
fi
runs=$(grep -c "msgsize.*" <(grep -- "$host," "$WORLD/mpirun.log" 2>/dev/null))
[[ $host == n3 ]] && echo "local_ack_timeout_err $((runs * 100))"
echo "np_ecn_marked_roce_packets $((runs * 2000))"
"""
FAKE_MPIRUN = """#!/usr/bin/env bash
if [[ "$*" == *" echo started" ]]; then
    if [[ -e $WORLD/nosrun && "$*" != *"plm ^slurm"* && "$*" == *"-H n2 "* ]]; then
        echo "srun: error: n2: task 0: Exited with exit code 1"; exit 1
    fi
    echo started; exit
fi
echo "$*" | tr '\\n' ' ' >> "$WORLD/mpirun.log"; echo >> "$WORLD/mpirun.log"
[[ -e $WORLD/crash ]] && { echo "ud_ep.c:296 Fatal: UD endpoint unhandled timeout error"; exit 134; }
seconds=0.0157
[[ -e $WORLD/slow && "$*" == *n3,* ]] && seconds=2.146
[[ "$*" == *pairwise_b* ]] && seconds=0.0015
echo "Average,Minimum,Maximum,Median,MainRank"
for i in 1 2 3; do echo "0.001,0.001,$seconds,0.001,1e-3"; done
echo "Ran 3 iterations. Measured 3 iterations."
"""


@pytest.fixture
def world(tmp_path: Path) -> Path:
    lab = tmp_path / "lab" / "ompi-cuda" / "bin"
    lab.mkdir(parents=True)
    for path, text in (
        (tmp_path / "salloc", FAKE_SALLOC),
        (tmp_path / "ssh", FAKE_SSH),
        (lab / "mpirun", FAKE_MPIRUN),
    ):
        path.write_text(text)
        path.chmod(0o755)
    return tmp_path


def run(world: Path, *hosts: str) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k != "NODES"}
    env |= {"PATH": f"{world}:{env['PATH']}", "WORLD": str(world), "LAB": str(world / "lab")}
    env["SBATCH_PARTITION"] = "part_b"
    command = [sys.executable, str(SCRIPT), *hosts]
    return subprocess.run(command, env=env, capture_output=True, text=True, timeout=60)


def test_a_healthy_lab_is_ok_and_fits_one_screen(world: Path) -> None:
    done = run(world, *HOSTS)
    lines = done.stdout.splitlines()
    assert done.returncode == 0, done.stdout + done.stderr
    assert lines[-1] == "VERDICT: OK"
    assert len(lines) <= 30 and max(map(len, lines)) <= 100
    job = (world / "salloc.log").read_text()
    assert "--partition=part_b" in job and "--nodelist=n1,n2,n3,n4" in job
    assert sum("a2a" in line for line in lines) == 6
    assert [line.split()[1] for line in lines if line.startswith("perm")] == ["n1-n3", "n2-n4"]


def test_it_names_the_node_srun_fails_on_and_the_slow_pairs(world: Path) -> None:
    (world / "nosrun").touch()
    (world / "slow").touch()
    (world / "n4.pfc").write_text("00000000")
    done = run(world, *HOSTS)
    assert done.returncode == 1
    assert "n2 srun FAIL exit 1: srun: error: n2: task 0: Exited with exit code 1" in done.stdout
    assert "n2 ssh  OK" in done.stdout
    assert "n4 16  trust=dscp pfc=00000000" in done.stdout
    slow = next(line for line in done.stdout.splitlines() if line.startswith("a2a n1-n3"))
    assert "2146.0 ms SLOW tmo 100 " in slow and "ecn 4k" in slow
    verdict = done.stdout.splitlines()[-1]
    assert "srun start fails on n2;" in verdict and "NIC settings differ" in verdict
    assert "slow or failed: a2a n1-n3, a2a n2-n3, a2a n3-n4" in verdict


def test_a_crash_shows_its_message(world: Path) -> None:
    (world / "crash").touch()
    done = run(world, "n1", "n2")
    assert "exit 134: ud_ep.c:296 Fatal: UD endpoint unhandled timeout error" in done.stdout


def test_the_traffic_runs_use_the_flags_of_the_preset(world: Path) -> None:
    run(world, "n1", "n2")
    line = (world / "mpirun.log").read_text()
    assert "--mca pml ucx --mca btl ^openib --mca plm ^slurm bash -c" in line
    assert line.count("--mca plm") == 1


def test_without_hosts_it_says_what_to_run(world: Path) -> None:
    done = run(world)
    assert done.returncode == 2
    assert "lab_setup.sh" in done.stderr


def test_quick_is_one_line_with_the_two_pairs_of_the_final_tests(world: Path) -> None:
    done = run(world, "--quick", *HOSTS)
    assert done.returncode == 0, done.stdout + done.stderr
    (line,) = done.stdout.splitlines()
    assert line.startswith("a2a 15.7 ms, perm 358 Gb/s, perm 358 Gb/s  tmo 200 seq 0 ooo 0")
    assert len((world / "mpirun.log").read_text().splitlines()) == 3
