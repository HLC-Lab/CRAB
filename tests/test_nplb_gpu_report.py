"""examples/nplb/gpu_report.py and `gpu_lab.sh report`: one finished GPU run on one screen.

The run folders are built from the real config files of examples/nplb/h100/, with CSVs in the shape
of the engine's own (`<app>_Max-Duration_s` columns) and worker logs in the shape of real ones. The
`gpu_lab.sh` cases run it with the fake world of test_nplb_gpu_lab.py, where the real
gpu_preflight.sh reads the NIC counters of fake nodes over a fake ssh. Nothing real runs and nothing
sends a signal; the script's WORK folder is a tmp_path.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from test_nplb_gpu_lab import make_world, run_lab, screen_limits

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"
REPORT = NPLB / "gpu_report.py"
H100 = NPLB / "h100"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "nplb"

WHEN = "[13:00:00] INFO CRAB  "
DONE = f"{WHEN}All experiments finished\n{WHEN}Engine run finished  elapsed=0:10:48\n"
RUNNING = f"{WHEN}Worker started\n{WHEN}Starting experiment [1/8]: ppn1_alone\n"
CSV_HEADER = (
    "run_id,msg_size,{a}_Avg-Duration_s,{a}_Min-Duration_s,{a}_Max-Duration_s,"
    "{a}_Median-Duration_s,{a}_MainRank-Duration_s\n"
)

Times = Callable[[str, str, int], float]


def default_time(experiment: str, app: str, size: int) -> float:
    """Slower for larger messages and more processes; 3 times slower against the aggressor."""
    ppn = int(re.match(r"ppn(\d+)_", experiment).group(1))
    seconds = (size * 2.0e-11 + 3.0e-6) * ppn
    return seconds * 3 if "_vs_" in experiment else seconds


def apps_of(folder: Path) -> list[tuple[str, str, int]]:
    """(experiment, app id, size) of every app that writes a CSV, in config order."""
    config = json.loads((folder / "config.json").read_text())
    return [
        (name, key, int(re.search(r"-msgsize (\d+)", app["args"]).group(1)))
        for name, body in config["experiments"].items()
        for key, app in body["apps"].items()
        if app.get("collect") is True
    ]


def make_run(
    folder: Path,
    config: str = "gpu_a2a_comm",
    *,
    times: Times = default_time,
    log: str | None = DONE,
    err: str = "",
    failed: dict[tuple[str, str], str] | None = None,
    no_csv: tuple[tuple[str, str], ...] = (),
    half: tuple[tuple[str, str], ...] = (),
) -> Path:
    """A run folder of one of the h100 configs. `failed` maps (experiment, app) to the text of its
    error_app log (that app then has no CSV); `log` None writes no slurm_output.log (queued)."""
    folder.mkdir(parents=True)
    shutil.copy(H100 / f"{config}.json", folder / "config.json")
    failed = failed or {}
    for experiment, app, size in apps_of(folder):
        (folder / experiment).mkdir(exist_ok=True)
        if (experiment, app) in failed or (experiment, app) in no_csv:
            continue
        seconds = times(experiment, app, size)
        rows = "".join(
            f"1,{size},{seconds / 2!r},{seconds / 4!r},{seconds!r},{seconds / 2!r},{seconds!r}\n"
            for _ in range(3)
        )
        if (experiment, app) in half:
            rows = f"1,{size},{seconds!r},{seconds!r}"  # the writer died inside the first row
        (folder / experiment / f"data_app_{app}.csv").write_text(CSV_HEADER.format(a=app) + rows)
    for (experiment, app), text in failed.items():
        (folder / experiment).mkdir(exist_ok=True)
        (folder / experiment / f"error_app_{app}.log").write_text(text)
    if log is not None:
        (folder / "slurm_output.log").write_text(log)
        (folder / "slurm_error.log").write_text(err)
    return folder


def report(folder: Path, *extra: str) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, "-I", str(REPORT), *extra, str(folder)]
    return subprocess.run(command, capture_output=True, text=True, timeout=60)


def fits(out: str) -> None:
    screen_limits(out)
    assert "Traceback" not in out


def table_of(out: str) -> dict[str, list[str]]:
    """{size: cells} of the time table: per ppn the time alone (2 words) and the slowdown."""
    rows = {}
    lines = out.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("size "))
    for line in lines[start + 1 :]:
        found = re.match(r"(\d+ (?:B|KiB|MiB))\s+(.*)$", line)
        if not found:
            break
        rows[found.group(1)] = re.findall(r"[\d.]+ (?:us|ms|s)\b|x[\d.]+|-", found.group(2))
    return rows


def verdict(out: str) -> str:
    return next(line for line in out.splitlines() if line.startswith("VERDICT: "))


SIZES = [
    "1 KiB",
    "4 KiB",
    "16 KiB",
    "64 KiB",
    "256 KiB",
    "1 MiB",
    "4 MiB",
    "16 MiB",
    "64 MiB",
    "256 MiB",
    "512 MiB",
]


# ---- 1: a complete full suite ----------------------------------------------------------------


def test_a_complete_full_suite_is_ok_with_every_size_and_ppn(tmp_path: Path) -> None:
    def times(experiment: str, app: str, size: int) -> float:
        if size == 1048576 and experiment == "ppn4_alone":
            return 0.00421
        if size == 1048576 and experiment == "ppn4_vs_a2a":
            return 0.00842
        return default_time(experiment, app, size)

    folder = make_run(tmp_path / "gpu_a2a_comm_2026-10-29_16-04-13-621184", times=times)
    done = report(folder)
    print(done.stdout)
    assert done.returncode == 0, done.stdout + done.stderr
    assert done.stderr == ""
    out = done.stdout
    fits(out)
    assert out.splitlines()[0] == f"gpu_lab report  {folder.name}  gpu_a2a_comm  4 nodes"
    assert verdict(out) == "VERDICT: OK  88 of 88 results, 0 failed apps"
    header = next(line for line in out.splitlines() if line.startswith("size "))
    assert re.findall(r"ppn\d alone|x vs a2a", header) == [
        f"{kind}" for ppn in (1, 2, 4, 8) for kind in (f"ppn{ppn} alone", "x vs a2a")
    ]
    table = table_of(out)
    assert list(table) == SIZES
    assert all(len(cells) == 8 for cells in table.values())
    assert table["1 MiB"][4:6] == ["4.21 ms", "x2.00"]
    # ppn 1, 1 KiB: (1024 * 2e-11 + 3e-6) s = 3.02 us, 3 times slower against the aggressor
    assert table["1 KiB"][:2] == ["3.02 us", "x3.00"]
    assert "failed apps" not in out.replace("0 failed apps", "")


def test_times_have_three_digits_in_us_ms_and_s(tmp_path: Path) -> None:
    values = {1024: 9.0e-7, 4096: 1.0e-3, 16384: 0.01234, 65536: 2.0, 262144: 0.9999999}

    def times(experiment: str, app: str, size: int) -> float:
        return values.get(size, 1.5e-5)

    out = report(make_run(tmp_path / "run", times=times)).stdout
    table = table_of(out)
    assert table["1 KiB"][0] == "0.900 us"
    assert table["4 KiB"][0] == "1.00 ms"
    assert table["16 KiB"][0] == "12.3 ms"
    assert table["64 KiB"][0] == "2.00 s"
    assert table["256 KiB"][0] == "1.00 s"
    assert table["1 MiB"][0] == "15.0 us"


def test_the_allgather_suite_reads_the_same_way(tmp_path: Path) -> None:
    done = report(make_run(tmp_path / "run", "gpu_ag_comm"))
    assert done.returncode == 0, done.stdout
    assert "gpu_ag_comm  4 nodes" in done.stdout.splitlines()[0]
    assert list(table_of(done.stdout)) == SIZES


# ---- 2: the smoke file -----------------------------------------------------------------------


def test_the_smoke_file_shows_only_its_ppn_and_sizes(tmp_path: Path) -> None:
    done = report(make_run(tmp_path / "run", "smoke_gpu_a2a_comm"))
    assert done.returncode == 0, done.stdout
    out = done.stdout
    fits(out)
    assert verdict(out) == "VERDICT: OK  8 of 8 results, 0 failed apps"
    header = next(line for line in out.splitlines() if line.startswith("size "))
    assert re.findall(r"ppn\d", header) == ["ppn1", "ppn8"]
    assert list(table_of(out)) == ["1 MiB", "64 MiB"]
    assert all(len(cells) == 4 for cells in table_of(out).values())


# ---- 3: failed apps --------------------------------------------------------------------------


def test_a_failed_app_shows_experiment_app_size_and_the_first_error_line(tmp_path: Path) -> None:
    real = (FIXTURES / "a2a_run1_error_app_10.log").read_text()
    folder = make_run(
        tmp_path / "run",
        failed={
            ("ppn4_alone", "10"): real,
            ("ppn2_vs_a2a", "3"): "App 3 exit=1\n\n--- STDERR ---\n\n  boom happened here\nmore\n",
        },
    )
    done = report(folder)
    assert done.returncode == 1, done.stdout
    out = done.stdout
    fits(out)
    assert verdict(out) == "VERDICT: FAIL  86 of 88 results, 2 failed apps"
    lines = out.splitlines()
    at = next(i for i, line in enumerate(lines) if line.startswith("failed apps"))
    assert lines[at + 1] == "  ppn2_vs_a2a app 3 (64 KiB): boom happened here"
    assert lines[at + 2].startswith(
        "  ppn4_alone app 10 (512 MiB): ib_md.c:296 UCX ERROR ibv_reg_mr("
    )
    assert lines[at + 2].endswith("~") and len(lines[at + 2]) == 100
    assert table_of(out)["512 MiB"][4:6] == ["-", "-"]  # no value alone: no slowdown either


def test_more_than_eight_failures_end_in_and_n_more(tmp_path: Path) -> None:
    failed = {("ppn1_alone", str(i)): "App exit\nbroken pipe\n" for i in range(11)}
    out = report(make_run(tmp_path / "run", failed=failed)).stdout
    fits(out)
    lines = out.splitlines()
    at = next(i for i, line in enumerate(lines) if line.startswith("failed apps"))
    assert sum(1 for line in lines if re.match(r"  ppn1_alone app \d+ ", line)) == 8
    assert lines[at + 9] == "  and 3 more"
    assert lines[at + 1].startswith("  ppn1_alone app 0 (1 KiB): ")
    assert lines[at + 3].startswith("  ppn1_alone app 2 (16 KiB): ")  # in app order, not 0 1 10 2


def test_the_log_keeps_every_failure_uncut(tmp_path: Path) -> None:
    long = "App 0 exit=1\nbroken " + "x" * 300 + " END\n"
    failed = {("ppn1_alone", str(i)): long for i in range(11)}
    log = tmp_path / "report.log"
    log.write_text("kept\n")
    report(make_run(tmp_path / "run", failed=failed), "--log", str(log))
    text = log.read_text()
    assert text.startswith("kept\n")
    assert text.count("x" * 300 + " END") == 11
    assert "ppn1_alone app 10 (512 MiB)" in text


def worst_case(tmp_path: Path) -> Path:
    config = json.loads((H100 / "gpu_a2a_comm.json").read_text())
    failed = {
        (name, key): f"App {key} exit=139\n[1793290272.945368] [node001:1:0] UCX  ERROR "
        + "very long error text " * 30
        + "\n"
        for name, body in config["experiments"].items()
        for key in body["apps"]
    }
    log = RUNNING + "[13:00:01] FATAL CRAB  Worker fatal error: " + "no space left " * 30 + "\n"
    return make_run(
        tmp_path / ("gpu_a2a_comm_2026-10-29_16-04-13-621184" * 2), log=log, failed=failed
    )


def test_the_worst_case_still_fits_one_screen(tmp_path: Path) -> None:
    folder = worst_case(tmp_path)
    counters = tmp_path / "counters"
    traffic = " ".join(f"node00{h}/mlx5_{d}" for h in (1, 2, 3, 4) for d in range(8))
    counters.write_text(
        "snapshot: 2026-10-29 15:55\n"
        f"ports with traffic: {traffic}\n"
        "ECN/CNP activity: yes\n"
        "proxy: counters show whether the NICs saw ECN marks/CNPs, not the NPLB setting of the switch\n"
        "unreachable, not in this diff: node004\n"
        "node004 ssh FAIL ssh: connect to host node004 port 22: No route to host\n"
    )
    done = report(folder, "--counters", str(counters))
    print(done.stdout)
    assert done.returncode == 1
    out = done.stdout
    fits(out)
    assert len(out.splitlines()) <= 37  # one line is left for the pointer of gpu_lab.sh
    assert verdict(out) == "VERDICT: FAIL  0 of 88 results, 92 failed apps"
    assert "worker died: " in out
    assert "  and 84 more" in out
    assert "ports with traffic: 32 (node001 8, node002 8, node003 8, node004 8)" in out
    assert "ECN/CNP activity: yes" in out
    assert "\nWARN NIC counters: unreachable, not in this diff: node004\n" in out
    assert "ssh FAIL" not in out


# ---- 4: not finished -------------------------------------------------------------------------


def test_a_running_job_is_not_complete(tmp_path: Path) -> None:
    missing = tuple((name, str(i)) for name in ("ppn8_vs_a2a",) for i in range(11))
    done = report(make_run(tmp_path / "run", log=RUNNING, no_csv=missing))
    assert done.returncode == 1
    fits(done.stdout)
    assert verdict(done.stdout) == "VERDICT: NOT complete  77 of 88 results, 0 failed apps"
    why = done.stdout.splitlines()[2]
    assert why.startswith("still running") and "log changed" in why


def test_a_waiting_job_says_that_it_waits(tmp_path: Path) -> None:
    everything = tuple((name, str(i)) for name in _experiments() for i in range(11))
    done = report(make_run(tmp_path / "run", log=None, no_csv=everything))
    assert done.returncode == 1
    fits(done.stdout)
    assert verdict(done.stdout) == "VERDICT: NOT complete  0 of 88 results, 0 failed apps"
    assert done.stdout.splitlines()[2] == "waiting in the queue: no job log yet"


def _experiments() -> list[str]:
    return list(json.loads((H100 / "gpu_a2a_comm.json").read_text())["experiments"])


@pytest.mark.parametrize(
    "log,err,reason",
    [
        (
            RUNNING + "[13:00:01] FATAL CRAB  Worker fatal error: disk full\n",
            "",
            "worker died: Worker fatal error: disk full",
        ),
        (
            RUNNING,
            "slurmstepd: error: *** JOB 1000001 ON node001 CANCELLED DUE TO TIME LIMIT ***\n",
            "worker died: slurmstepd: error: *** JOB 1000001 ON node001 CANCELLED DUE TO TIME LIMIT ***",
        ),
        (
            RUNNING,
            'Traceback (most recent call last):\n  File "x.py"\nValueError: bad config\n',
            "worker died: ValueError: bad config",
        ),
    ],
)
def test_a_dead_worker_fails_with_the_reason_in_one_line(
    tmp_path: Path, log: str, err: str, reason: str
) -> None:
    done = report(make_run(tmp_path / "run", log=log, err=err))
    assert done.returncode == 1
    fits(done.stdout)
    assert verdict(done.stdout).startswith("VERDICT: FAIL  ")
    assert done.stdout.splitlines()[2] == reason[:100]


def test_an_app_error_in_the_running_log_is_no_dead_worker(tmp_path: Path) -> None:
    log = RUNNING + "[node001:1] *** MPI_ERRORS_ARE_FATAL\n[1.2] UCX  ERROR registering failed\n"
    out = report(make_run(tmp_path / "run", log=log)).stdout
    assert "worker died" not in out
    assert "still running" in out


def test_a_finished_run_with_results_missing_and_an_error_line_fails(tmp_path: Path) -> None:
    log = (
        "[10:00:00] ERROR CRAB  Experiment ppn1_alone failed: node check failed: x\n"
        "  - node002: mlx5_0 is not on this node\n" + DONE
    )
    missing = tuple(("ppn1_alone", str(i)) for i in range(11))
    done = report(make_run(tmp_path / "run", log=log, no_csv=missing))
    assert verdict(done.stdout) == "VERDICT: FAIL  77 of 88 results, 0 failed apps"
    assert done.stdout.splitlines()[2] == "- node002: mlx5_0 is not on this node"


def test_a_finished_run_with_results_missing_and_no_error_is_not_complete(tmp_path: Path) -> None:
    done = report(make_run(tmp_path / "run", no_csv=(("ppn1_alone", "0"),)))
    assert done.returncode == 1
    assert verdict(done.stdout) == "VERDICT: NOT complete  87 of 88 results, 0 failed apps"
    assert done.stdout.splitlines()[2] == "finished, but 1 result is missing"


# ---- 5: missing or half-written CSV ----------------------------------------------------------


def test_missing_and_half_written_csvs_show_a_dash_and_no_slowdown(tmp_path: Path) -> None:
    folder = make_run(
        tmp_path / "run",
        log=RUNNING,
        no_csv=(("ppn1_alone", "0"),),
        half=(("ppn2_vs_a2a", "0"), ("ppn4_alone", "0")),
    )
    (folder / "ppn8_alone" / "data_app_0.csv").write_text("run_id,msg_size\n\x00\x00\n")
    done = report(folder)
    assert done.returncode == 1
    assert done.stderr == ""
    fits(done.stdout)
    cells = table_of(done.stdout)["1 KiB"]
    assert cells[0:2] == ["-", "-"]  # no alone value: no slowdown
    assert cells[2] != "-" and cells[3] == "-"  # alone there, vs half written
    assert cells[4:6] == ["-", "-"]
    assert cells[6:8] == ["-", "-"]


# ---- 6: not a run ----------------------------------------------------------------------------


def one_line_error(done: subprocess.CompletedProcess[str]) -> str:
    assert done.returncode == 2, done.stdout + done.stderr
    assert done.stdout == ""
    assert len(done.stderr.strip().splitlines()) == 1, done.stderr
    assert "Traceback" not in done.stderr
    return done.stderr.strip()


def test_a_folder_that_is_no_run_folder_exits_2_with_one_line(tmp_path: Path) -> None:
    assert "not a run folder" in one_line_error(report(tmp_path))
    assert "not a run folder" in one_line_error(report(tmp_path / "nothing"))


@pytest.mark.parametrize("text", ["{ half", "[]", '{"experiments": 3}', '{"experiments": {}}'])
def test_an_unreadable_config_exits_2_with_one_line(tmp_path: Path, text: str) -> None:
    (tmp_path / "config.json").write_text(text)
    assert "config.json" in one_line_error(report(tmp_path))


# ---- 7: through gpu_lab.sh -------------------------------------------------------------------


@pytest.fixture
def lab(tmp_path: Path) -> dict:
    world = make_world(tmp_path, ["node001", "node002", "node003"])
    world["data"] = tmp_path / "data"
    world["data"].mkdir()
    return world


def run_report(lab: dict, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
    return run_lab(lab, ["report", *args], DATA_ROOT=str(lab["data"]), **env)


def snapshot(lab: dict, *, age: float) -> Path:
    """A snapshot of port_xmit_data of two nodes taken `age` seconds ago, then traffic on them."""
    path = lab["work"] / "counters_snapshot.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = []
    for host in ("node001", "node002"):
        lines.append(f"{host} mlx5_0 port_xmit_data 1000\n")
        counter = lab["hosts"][host] / "sysfs/class/infiniband/mlx5_0/ports/1/counters"
        (counter / "port_xmit_data").write_text("5096\n")
    path.write_text("".join(lines))
    stamp = time.time() - age
    os.utime(path, (stamp, stamp))
    return path


def set_run_time(folder: Path, age: float) -> None:
    stamp = time.time() - age
    os.utime(folder / "config.json", (stamp, stamp))


def test_the_step_takes_the_newest_run_folder_by_default(lab: dict) -> None:
    old = make_run(lab["data"] / "zzz_old", "smoke_gpu_a2a_comm")
    new = make_run(lab["data"] / "aaa_new", "smoke_gpu_ag_comm")
    set_run_time(old, 3600)
    set_run_time(new, 60)
    result = run_report(lab)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stderr == ""
    screen_limits(result.stdout)
    assert result.stdout.splitlines()[0].startswith("gpu_lab report  aaa_new  smoke_gpu_ag_comm")


def test_the_step_takes_an_explicit_folder(lab: dict, tmp_path: Path) -> None:
    make_run(lab["data"] / "new", "smoke_gpu_ag_comm")
    other = make_run(tmp_path / "other", "smoke_gpu_a2a_comm")
    result = run_report(lab, f"{other}/")
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.splitlines()[0].startswith("gpu_lab report  other  ")


def test_counters_show_when_the_snapshot_is_older_than_the_run(lab: dict) -> None:
    folder = make_run(lab["data"] / "run")
    snapshot(lab, age=600)
    set_run_time(folder, 300)
    result = run_report(lab)
    print(result.stdout)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stderr == ""
    out = result.stdout
    screen_limits(out)
    assert re.search(r"^NIC counters since the snapshot of \d{4}-\d\d-\d\d \d\d:\d\d", out, re.M)
    assert "\nports with traffic: node001/mlx5_0 node002/mlx5_0\n" in out
    assert "\nECN/CNP activity: " in out and "\nproxy: " in out
    assert "gpu_lab.sh show report" in out.splitlines()[-1]


def test_without_a_snapshot_one_line_says_how_to_take_one(lab: dict) -> None:
    make_run(lab["data"] / "run")
    result = run_report(lab)
    assert result.returncode == 0, result.stdout + result.stderr
    screen_limits(result.stdout)
    lines = [ln for ln in result.stdout.splitlines() if ln.startswith("NIC counters")]
    assert len(lines) == 1 and "nplb diag counters snapshot" in lines[0]


def test_a_snapshot_newer_than_the_run_is_not_used(lab: dict) -> None:
    folder = make_run(lab["data"] / "run")
    set_run_time(folder, 600)
    snapshot(lab, age=60)
    result = run_report(lab)
    assert "ports with traffic" not in result.stdout
    assert "nplb diag counters snapshot" in result.stdout
    assert not (lab["root"] / "ssh.log").exists()  # no node was asked


def test_an_unreachable_node_is_one_warn_line_and_not_a_failure(lab: dict) -> None:
    folder = make_run(lab["data"] / "run")
    snapshot(lab, age=600)
    set_run_time(folder, 300)
    (lab["hosts"]["node002"] / "unreachable").touch()
    result = run_report(lab)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stderr == ""
    out = result.stdout
    screen_limits(out)
    warns = [ln for ln in out.splitlines() if "WARN" in ln]
    assert warns == ["WARN NIC counters: unreachable, not in this diff: node002"]
    assert "ssh FAIL" not in out
    log = run_report_log(lab)
    assert "node002 ssh FAIL" in log


def test_a_broken_snapshot_is_one_warn_line(lab: dict) -> None:
    folder = make_run(lab["data"] / "run")
    snapshot(lab, age=600).write_text("not a snapshot\n")
    os.utime(lab["work"] / "counters_snapshot.txt", (1, 1))
    set_run_time(folder, 300)
    result = run_report(lab)
    assert result.returncode == 0, result.stdout + result.stderr
    warns = [ln for ln in result.stdout.splitlines() if "WARN" in ln]
    assert len(warns) == 1 and warns[0].startswith("WARN NIC counters: ")
    assert "snapshot" in warns[0] or "line 1" in warns[0]


def test_the_counter_read_uses_the_nodes_of_the_snapshot_whatever_partition(lab: dict) -> None:
    folder = make_run(lab["data"] / "run")
    snapshot(lab, age=600)
    set_run_time(folder, 300)
    result = run_report(lab, PARTITION="p")
    assert "ports with traffic: node001/mlx5_0 node002/mlx5_0" in result.stdout, result.stdout


def run_report_log(lab: dict) -> str:
    return (lab["work"] / "gpu_lab" / "latest" / "report.log").read_text()


def test_show_report_prints_the_full_log_afterwards(lab: dict) -> None:
    failed = {("ppn1_alone", str(i)): "boom " + "y" * 200 + " END\n" for i in range(10)}
    folder = make_run(lab["data"] / "run", failed=failed)
    snapshot(lab, age=600)
    set_run_time(folder, 300)
    first = run_report(lab)
    assert first.returncode == 1
    screen_limits(first.stdout)
    shown = run_lab(lab, ["show", "report"])
    assert shown.returncode == 0, shown.stderr
    assert shown.stdout.count("y" * 200 + " END") == 10
    assert "port_xmit_data" in shown.stdout  # the whole counter diff
    assert "VERDICT: FAIL" in shown.stdout


def test_a_failing_run_exits_1_through_the_step(lab: dict) -> None:
    make_run(lab["data"] / "run", log=RUNNING)
    result = run_report(lab)
    assert result.returncode == 1
    assert result.stderr == ""
    assert "VERDICT: NOT complete" in result.stdout


def test_no_run_yet_and_bad_folders_exit_2_with_one_line(lab: dict, tmp_path: Path) -> None:
    assert "no run" in one_line_error(run_report(lab))
    assert "not a run folder" in one_line_error(run_report(lab, str(tmp_path)))
    assert "one" in one_line_error(run_report(lab, "a", "b"))
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "config.json").write_text("{ half")
    assert "config.json" in one_line_error(run_report(lab, str(broken)))


def test_the_usage_lists_the_report_step(lab: dict) -> None:
    result = run_lab(lab, ["-h"])
    assert "gpu_lab.sh report [FOLDER]" in result.stdout
    assert "DATA_ROOT" in result.stdout


# ---- 8: a final test is not this report ------------------------------------------------------


def test_a_final_test_folder_says_to_use_results_py(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text((H100 / "a2a_vs_a2a_C0_P1.json").read_text())
    message = one_line_error(report(tmp_path))
    assert "results.py" in message
