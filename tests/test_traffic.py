"""Measured traffic: sampling the nodes of the user's own jobs, the admin link file, the payload.

The scheduler is a fake that records every step it is asked to run (a real `srun` is never
called). The Slurm methods `own_running_jobs` and `sample_via_job` run through recording runners.
The admin file is written under `tmp_path`. Expected Gb/s are worked out by hand: 1.25e9 bytes in
1 s is 10 Gb/s.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from crab.core.allocation.queue import SQUEUE_FORMAT, QueueJob, parse_squeue
from crab.core.allocation.traffic import (
    MAX_JOBS,
    STALE_AFTER_S,
    Measurement,
    measure_jobs,
    read_admin_links,
    sample_argv,
    total_timeout_s,
    traffic_payload,
)
from crab.core.execution.nic_counters import NicReading
from crab.core.execution.scheduler import slurm
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.log import CrabLogger

NOW = datetime(2026, 3, 1, 12, 0, 0, tzinfo=timezone.utc)
USER = "alice"
GB = 1_250_000_000  # bytes per second at 10 Gb/s


def queue_line(job: str, nodes: str, count: int, state: str = "RUNNING", user: str = USER) -> str:
    """One `squeue -o %i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b` line."""
    return f"{job}|{user}|name|{state}|{count}|{nodes}|1:00|1:00:00|59:00|None|N/A|N/A|gpu|N/A"


def squeue_answer(*lines: str, unique: dict[str, str] | None = None) -> str:
    """What `squeue -o %A|<queue format>` prints: each line gets its unique job id first.

    `unique` maps a `%i` id (`7_3`) to its `%A`; any other id is its own unique id.
    """
    ids = unique or {}
    return "\n".join(f"{ids.get(line.split('|')[0], line.split('|')[0])}|{line}" for line in lines)


def jobs(*lines: str) -> list[QueueJob]:
    return list(parse_squeue("\n".join(lines), USER).running)


def nic(name: str, tx: int, rx: int = 0, wait: int = 0) -> NicReading:
    return NicReading(name, "infiniband", "InfiniBand", tx, rx, wait, False, None)


def sample_line(host: str, first: NicReading, second: NicReading, elapsed: float = 1.0) -> str:
    return json.dumps(
        {
            "host": host,
            "interval_s": 2.0,
            "elapsed_s": elapsed,
            "first": [first.to_json()],
            "second": [second.to_json()],
        }
    )


def steady(host: str, gbps_out: int = 10) -> str:
    """A node whose NIC sent `gbps_out` Gb/s over the 1 s between its readings."""
    return sample_line(host, nic("mlx5_0:1", 0), nic("mlx5_0:1", GB * gbps_out // 10))


class FakeScheduler:
    """Answers each step from a map of job id to stdout (or an exception to raise)."""

    def __init__(self, answers: dict[str, str | Exception]) -> None:
        self.answers = answers
        self.calls: list[tuple[str, int, list[str], float]] = []
        self._lock = threading.Lock()

    def sample_via_job(self, job: str, nodes: int, argv: list[str], timeout: float) -> str:
        with self._lock:
            self.calls.append((job, nodes, argv, timeout))
        answer = self.answers[job]
        if isinstance(answer, Exception):
            raise answer
        return answer


# --------------------------------------------------------------------------- #
# the Slurm methods
# --------------------------------------------------------------------------- #
class Recorder:
    def __init__(self, text: str | Exception = "") -> None:
        self.text = text
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        if isinstance(self.text, Exception):
            raise self.text
        return self.text


def scheduler(runner: Recorder | None = None, timed: Any = None) -> SlurmScheduler:
    return SlurmScheduler(CrabLogger(), "/crab", runner=runner, timed_runner=timed)


def test_own_running_jobs_asks_squeue_for_the_user_and_keeps_running_ones() -> None:
    text = squeue_answer(
        queue_line("7001", "node[0001-0004]", 4),
        queue_line("7002", "node0009", 1),
        queue_line("7003", "", 2, state="PENDING"),
        queue_line("7004", "node0020", 1, state="COMPLETING"),
        queue_line("7005", "node0030", 1, user="bob"),
    )
    runner = Recorder(text)

    found = scheduler(runner).own_running_jobs(USER)

    assert found is not None
    assert [job.id for job in found] == ["7001", "7002"]  # largest first
    assert runner.calls == [["squeue", "-h", "-t", "R,PD", "-o", "%A|" + SQUEUE_FORMAT, "-u", USER]]


def test_a_running_array_task_is_sampled_by_its_unique_job_id() -> None:
    text = squeue_answer(
        queue_line("7_3", "node0001", 1),
        queue_line("8001", "node0002", 1),
        unique={"7_3": "7103"},
    )

    found = scheduler(Recorder(text)).own_running_jobs(USER)

    assert found is not None
    assert sorted(job.id for job in found) == ["7103", "8001"]  # never `7_3`: srun cannot take it
    assert {job.id: job.nodes for job in found}["7103"] == "node0001"


def test_a_het_job_component_keeps_its_plus_id_so_the_measurement_can_skip_it() -> None:
    text = squeue_answer(
        queue_line("123+0", "node0001", 1),
        queue_line("123+1", "node0002", 1),
        queue_line("8001", "node0003", 1),
        unique={"123+0": "123", "123+1": "124"},
    )

    found = scheduler(Recorder(text)).own_running_jobs(USER)

    assert found is not None
    assert sorted(job.id for job in found) == ["123+0", "123+1", "8001"]


def test_own_running_jobs_is_none_when_squeue_fails() -> None:
    assert scheduler(Recorder(FileNotFoundError("squeue"))).own_running_jobs(USER) is None
    failing = subprocess.CalledProcessError(1, ["squeue"])
    assert scheduler(Recorder(failing)).own_running_jobs(USER) is None


def test_own_running_jobs_is_empty_when_the_queue_is() -> None:
    assert scheduler(Recorder("")).own_running_jobs(USER) == []


def test_sample_via_job_runs_one_overlap_step_on_every_node_of_the_job() -> None:
    calls: list[tuple[list[str], float]] = []

    def timed(cmd: list[str], timeout: float) -> str:
        calls.append((cmd, timeout))
        return "out"

    out = scheduler(timed=timed).sample_via_job("7001", 4, ["python", "-m", "crab"], 32.0)

    assert out == "out"
    assert calls == [
        (
            [
                "srun",
                "--overlap",
                "--time=1",
                "--kill-on-bad-exit=1",
                "--jobid",
                "7001",
                "--ntasks-per-node=1",
                "-N",
                "4",
                "python",
                "-m",
                "crab",
            ],
            32.0,
        )
    ]


def test_the_step_has_a_slurm_time_limit_that_covers_its_python_timeout() -> None:
    commands: list[list[str]] = []

    def timed(cmd: list[str], timeout: float) -> str:
        commands.append(cmd)
        return ""

    scheduler(timed=timed).sample_via_job("7001", 1, ["x"], 90.0)  # a 60 s interval: 90 s

    assert "--time=2" in commands[0]  # Slurm counts whole minutes: 90 s needs 2
    assert "--kill-on-bad-exit=1" in commands[0]


def test_sample_argv_is_this_interpreters_crab_in_sample_mode() -> None:
    assert sample_argv(2.0) == [
        sys.executable,
        "-m",
        "crab",
        "traffic",
        "--sample",
        "--interval",
        "2",
    ]
    assert sample_argv(0.5)[-1] == "0.5"


def test_the_default_timed_runner_is_what_the_probe_uses() -> None:
    assert scheduler()._run_timed is slurm._default_timed_runner


# --------------------------------------------------------------------------- #
# measuring
# --------------------------------------------------------------------------- #
def test_one_srun_per_job_and_a_line_per_host_is_parsed() -> None:
    fake = FakeScheduler(
        {
            "7001": "\n".join([steady("node0001"), steady("node0002", 5)]),
            "7002": steady("node0009", 2),
        }
    )

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node[0001-0002]", 2), queue_line("7002", "node0009", 1)), 2.0
    )

    assert sorted((job, nodes) for job, nodes, _, _ in fake.calls) == [("7001", 2), ("7002", 1)]
    assert all(argv == sample_argv(2.0) for _, _, argv, _ in fake.calls)
    assert all(timeout == 32.0 for _, _, _, timeout in fake.calls)
    assert sorted(result.hosts) == ["node0001", "node0002", "node0009"]
    first = result.hosts["node0001"]
    assert first["job"] == "7001"
    assert first["nics"] == [
        {
            "name": "mlx5_0:1",
            "kind": "infiniband",
            "gbps_out": pytest.approx(10.0),
            "gbps_in": 0,
            "xmit_wait_per_s": 0,
            "link_layer": "InfiniBand",
        }
    ]
    assert result.hosts["node0002"]["nics"][0]["gbps_out"] == pytest.approx(5.0)
    assert result.hosts["node0009"]["job"] == "7002"
    assert result.failed == []
    assert result.skipped_jobs == 0


def test_a_failing_step_lists_its_hosts_under_failed_and_keeps_the_others() -> None:
    fake = FakeScheduler(
        {
            "7001": subprocess.TimeoutExpired(["srun"], 32.0),
            "7002": steady("node0009"),
        }
    )

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node[0001-0002]", 2), queue_line("7002", "node0009", 1)), 2.0
    )

    assert sorted(result.hosts) == ["node0009"]
    assert [(entry["host"], entry["job"]) for entry in result.failed] == [
        ("node0001", "7001"),
        ("node0002", "7001"),
    ]
    assert all("32 s" in entry["reason"] for entry in result.failed)


def test_a_step_that_exits_non_zero_still_gives_the_hosts_that_answered() -> None:
    error = subprocess.CalledProcessError(
        1, ["srun"], output=steady("node0001"), stderr="node0002: boom\n"
    )
    fake = FakeScheduler({"7001": error})

    result = measure_jobs(fake, jobs(queue_line("7001", "node[0001-0002]", 2)), 2.0)

    assert sorted(result.hosts) == ["node0001"]
    (failed,) = result.failed
    assert failed["host"] == "node0002"
    assert "status 1" in failed["reason"]
    assert "boom" in failed["reason"]


def test_a_host_is_never_both_measured_and_failed() -> None:
    fake = FakeScheduler(
        {
            "7001": subprocess.TimeoutExpired(["srun"], 32.0),  # node0001 and node0002
            "7002": steady("node0002"),  # the smaller job still reaches node0002
        }
    )

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node[0001-0002]", 2), queue_line("7002", "node0002", 1)), 2.0
    )

    assert sorted(result.hosts) == ["node0002"]
    assert [entry["host"] for entry in result.failed] == ["node0001"]


def test_a_host_that_two_failing_jobs_share_is_listed_once() -> None:
    fake = FakeScheduler(
        {
            "7001": subprocess.TimeoutExpired(["srun"], 32.0),
            "7002": subprocess.TimeoutExpired(["srun"], 32.0),
        }
    )

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node[0001-0002]", 2), queue_line("7002", "node0002", 1)), 2.0
    )

    assert [(entry["host"], entry["job"]) for entry in result.failed] == [
        ("node0001", "7001"),
        ("node0002", "7001"),
    ]


def test_het_job_components_are_not_sampled_and_a_note_says_so() -> None:
    fake = FakeScheduler({"8001": steady("node0003")})
    lines = [
        queue_line("123+0", "node0001", 1),
        queue_line("123+1", "node0002", 1),
        queue_line("8001", "node0003", 1),
    ]

    result = measure_jobs(fake, jobs(*lines), 2.0)

    assert [job for job, _, _, _ in fake.calls] == ["8001"]
    assert sorted(result.hosts) == ["node0003"]
    assert result.failed == []
    assert result.skipped_jobs == 0
    (note,) = result.notes
    assert "Heterogeneous" in note
    assert "not sampled" in note


def test_a_host_that_prints_nothing_is_failed_with_a_reason() -> None:
    fake = FakeScheduler({"7001": steady("node0001") + "\nnot json at all\n"})

    result = measure_jobs(fake, jobs(queue_line("7001", "node[0001-0002]", 2)), 2.0)

    assert sorted(result.hosts) == ["node0001"]
    (failed,) = result.failed
    assert failed["host"] == "node0002"
    assert "no counters" in failed["reason"]


def test_a_missing_srun_is_a_failure_of_that_job_only() -> None:
    fake = FakeScheduler({"7001": FileNotFoundError("srun"), "7002": steady("node0009")})

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node0001", 1), queue_line("7002", "node0009", 1)), 2.0
    )

    assert sorted(result.hosts) == ["node0009"]
    assert result.failed[0]["host"] == "node0001"


def test_a_fully_qualified_host_name_matches_the_job_node() -> None:
    fake = FakeScheduler({"7001": steady("node0001.cluster.example.org")})

    result = measure_jobs(fake, jobs(queue_line("7001", "node0001", 1)), 2.0)

    assert sorted(result.hosts) == ["node0001"]
    assert result.failed == []


def test_a_host_in_two_jobs_is_reported_once_for_the_larger_job() -> None:
    fake = FakeScheduler({"7001": steady("node0001", 8), "7002": steady("node0001", 1)})

    result = measure_jobs(
        fake, jobs(queue_line("7001", "node[0001-0002]", 2), queue_line("7002", "node0001", 1)), 2.0
    )

    assert result.hosts["node0001"]["job"] == "7001"
    assert result.hosts["node0001"]["nics"][0]["gbps_out"] == pytest.approx(8.0)
    assert [entry["host"] for entry in result.failed] == ["node0002"]


def test_at_most_sixteen_jobs_are_sampled_largest_first_and_the_rest_counted() -> None:
    lines = [queue_line(str(8000 + n), f"node{n:04d}", 1) for n in range(1, 21)]
    lines.append(queue_line("9000", "node[0100-0103]", 4))
    answers: dict[str, str | Exception] = {
        line.split("|")[0]: steady(f"node{int(line.split('|')[0]) - 8000:04d}")
        for line in lines[:-1]
    }
    answers["9000"] = "\n".join(steady(f"node{n:04d}") for n in range(100, 104))
    fake = FakeScheduler(answers)

    result = measure_jobs(fake, jobs(*lines), 2.0)

    assert MAX_JOBS == 16
    assert len(fake.calls) == 16
    assert "9000" in {job for job, _, _, _ in fake.calls}
    assert result.skipped_jobs == 5


def test_steps_run_concurrently_with_a_pool_of_four() -> None:
    barrier = threading.Barrier(4, timeout=5)

    class Waiting(FakeScheduler):
        def sample_via_job(self, job: str, nodes: int, argv: list[str], timeout: float) -> str:
            barrier.wait()  # four steps must be in flight at once, or this times out
            return super().sample_via_job(job, nodes, argv, timeout)

    lines = [queue_line(str(7000 + n), f"node{n:04d}", 1) for n in range(1, 5)]
    fake = Waiting({str(7000 + n): steady(f"node{n:04d}") for n in range(1, 5)})

    result = measure_jobs(fake, jobs(*lines), 2.0)

    assert len(result.hosts) == 4


def test_the_total_timeout_counts_one_wave_per_four_jobs() -> None:
    assert total_timeout_s(2.0, 4) == 32.0
    assert total_timeout_s(2.0, 5) == 64.0
    assert total_timeout_s(2.0) == 4 * 32.0  # 16 jobs, four waves
    assert total_timeout_s(2.0, 0) == 0.0


def test_a_nic_problem_becomes_one_note_for_the_whole_cluster() -> None:
    backwards = sample_line("node0001", nic("mlx5_0:1", 9_000), nic("mlx5_0:1", 1_000))
    fake = FakeScheduler({"7001": backwards})

    result = measure_jobs(fake, jobs(queue_line("7001", "node0001", 1)), 2.0)

    assert result.hosts["node0001"]["nics"][0]["gbps_out"] is None
    (note,) = result.notes
    assert "backwards" in note
    assert "node0001 mlx5_0:1" in note


def test_a_note_names_at_most_five_nics_and_counts_the_rest() -> None:
    backwards = {
        f"700{n}": sample_line(f"node000{n}", nic("mlx5_0:1", 9_000), nic("mlx5_0:1", 1_000))
        for n in range(1, 8)
    }
    lines = [queue_line(f"700{n}", f"node000{n}", 1) for n in range(1, 8)]

    result = measure_jobs(FakeScheduler(backwards), jobs(*lines), 2.0)

    (note,) = result.notes
    assert "and 2 more" in note


# --------------------------------------------------------------------------- #
# the admin file
# --------------------------------------------------------------------------- #
def admin_file(tmp_path: Path, body: Any) -> str:
    path = tmp_path / "links.json"
    path.write_text(body if isinstance(body, str) else json.dumps(body))
    return str(path)


def moment(minutes_ago: float) -> str:
    return (NOW - timedelta(minutes=minutes_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_the_admin_file_gives_its_links_as_they_are(tmp_path: Path) -> None:
    path = admin_file(
        tmp_path,
        {
            "generated_at": moment(1),
            "links": [
                {"a": "g1", "b": "g2", "load": 0.75, "xmit_wait": 12.5},
                {"a": "sw1", "b": "sw2", "load": 0},
            ],
        },
    )

    admin = read_admin_links(path, NOW)

    assert admin.parsed
    assert admin.links == [
        {"a": "g1", "b": "g2", "load": 0.75, "xmit_wait": 12.5},
        {"a": "sw1", "b": "sw2", "load": 0, "xmit_wait": None},
    ]
    assert admin.generated_at == moment(1)
    assert not admin.stale
    assert admin.notes == []


def test_the_admin_file_path_may_start_with_a_tilde(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    admin_file(tmp_path, {"generated_at": moment(1), "links": []})

    admin = read_admin_links("~/links.json", NOW)

    assert admin.parsed


def test_a_missing_admin_file_is_a_note_not_a_crash(tmp_path: Path) -> None:
    admin = read_admin_links(str(tmp_path / "nope.json"), NOW)

    assert not admin.parsed
    assert admin.links == []
    assert any("cannot be read" in note and "nope.json" in note for note in admin.notes)


@pytest.mark.parametrize(
    "body",
    ["", "not json", "[]", '{"links": 3}', '{"generated_at": "x"}', "\x00\x01"],
)
def test_a_malformed_admin_file_is_a_note_not_a_crash(tmp_path: Path, body: str) -> None:
    admin = read_admin_links(admin_file(tmp_path, body), NOW)

    assert not admin.parsed
    assert admin.links == []
    assert admin.notes


def test_a_file_older_than_ten_minutes_is_stale(tmp_path: Path) -> None:
    assert STALE_AFTER_S == 600
    old = read_admin_links(admin_file(tmp_path, {"generated_at": moment(11), "links": []}), NOW)
    fresh = read_admin_links(admin_file(tmp_path, {"generated_at": moment(9), "links": []}), NOW)

    assert old.stale and old.parsed
    assert any("older than 10 minutes" in note for note in old.notes)
    assert not fresh.stale


def test_a_file_with_no_usable_time_is_stale(tmp_path: Path) -> None:
    for generated_at in (None, "yesterday", 5):
        body: dict[str, Any] = {"links": [{"a": "g1", "b": "g2", "load": 0.5}]}
        if generated_at is not None:
            body["generated_at"] = generated_at
        admin = read_admin_links(admin_file(tmp_path, body), NOW)

        assert admin.stale
        assert len(admin.links) == 1  # the links are still passed through
        assert any("age is unknown" in note for note in admin.notes)


def test_a_time_without_a_zone_is_read_as_utc(tmp_path: Path) -> None:
    text = (NOW - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%S")

    admin = read_admin_links(admin_file(tmp_path, {"generated_at": text, "links": []}), NOW)

    assert not admin.stale


def test_a_time_in_the_future_is_not_stale(tmp_path: Path) -> None:
    text = (NOW + timedelta(minutes=3)).strftime("%Y-%m-%dT%H:%M:%SZ")

    assert not read_admin_links(
        admin_file(tmp_path, {"generated_at": text, "links": []}), NOW
    ).stale


def test_bad_links_are_skipped_and_counted_in_one_note(tmp_path: Path) -> None:
    path = admin_file(
        tmp_path,
        {
            "generated_at": moment(1),
            "links": [
                {"a": "g1", "b": "g2", "load": 0.5},
                {"a": "g1", "b": "g3", "load": 1.5},
                {"a": "g1", "load": 0.5},
                {"a": "", "b": "g4", "load": 0.5},
                {"a": "g1", "b": "g5", "load": True},
                {"a": "g1", "b": "g6", "load": "high"},
                {"a": "g1", "b": "g7", "load": float("nan")},
                "g1-g8",
                {"a": "g1", "b": "g9", "load": 0.25, "xmit_wait": "lots"},
            ],
        },
    )

    admin = read_admin_links(path, NOW)

    assert [(link["a"], link["b"]) for link in admin.links] == [("g1", "g2"), ("g1", "g9")]
    assert admin.links[1]["xmit_wait"] is None  # an unusable optional field is dropped
    (note,) = admin.notes
    assert "7 links" in note


def test_an_oversized_admin_file_is_refused(tmp_path: Path) -> None:
    path = admin_file(tmp_path, '{"links": []}' + " " * (9 * 1024 * 1024))

    admin = read_admin_links(path, NOW)

    assert not admin.parsed
    assert any("too large" in note for note in admin.notes)


def test_a_fifo_as_admin_file_is_refused_without_blocking(tmp_path: Path) -> None:
    fifo = tmp_path / "links.json"
    os.mkfifo(fifo)
    answers: list[Any] = []
    worker = threading.Thread(
        target=lambda: answers.append(read_admin_links(str(fifo), NOW)), daemon=True
    )

    worker.start()
    worker.join(timeout=5)
    blocked = worker.is_alive()
    if blocked:  # let a blocked open() return so the test run can end
        os.close(os.open(fifo, os.O_RDWR))
        worker.join(timeout=5)

    assert not blocked, "read_admin_links opened a FIFO and waited for a writer"
    (admin,) = answers
    assert not admin.parsed
    assert any("not a regular file" in note for note in admin.notes)


def test_a_directory_as_admin_file_is_refused(tmp_path: Path) -> None:
    admin = read_admin_links(str(tmp_path), NOW)

    assert not admin.parsed
    assert any("not a regular file" in note for note in admin.notes)


def test_the_size_cap_is_checked_from_stat_before_the_file_is_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    big = tmp_path / "big.json"
    with big.open("wb") as handle:
        handle.truncate(9 * 1024 * 1024)  # a sparse file over the 8 MiB cap

    def never_open(*args: object, **kwargs: object) -> None:
        raise AssertionError("an oversized file must not be opened")

    monkeypatch.setattr(Path, "open", never_open)

    admin = read_admin_links(str(big), NOW)

    assert not admin.parsed
    assert any("too large" in note for note in admin.notes)


# --------------------------------------------------------------------------- #
# the payload
# --------------------------------------------------------------------------- #
def test_the_payload_has_the_documented_shape(tmp_path: Path) -> None:
    fake = FakeScheduler({"7001": steady("node0001")})
    result = measure_jobs(fake, jobs(queue_line("7001", "node0001", 1)), 2.0)
    admin = read_admin_links(
        admin_file(
            tmp_path, {"generated_at": moment(1), "links": [{"a": "g1", "b": "g2", "load": 0.5}]}
        ),
        NOW,
    )

    payload = traffic_payload("2026-03-01T12:00:00Z", 2.0, result, admin, [])

    assert payload == {
        "traffic_version": 1,
        "generated_at": "2026-03-01T12:00:00Z",
        "interval_s": 2.0,
        "measured": True,
        "hosts": result.hosts,
        "links": [{"a": "g1", "b": "g2", "load": 0.5, "xmit_wait": None}],
        "links_source": "admin-file",
        "links_generated_at": moment(1),
        "links_stale": False,
        "failed": [],
        "skipped_jobs": 0,
        "notes": [],
    }


def test_without_measurement_or_admin_file_the_payload_is_empty_and_says_so() -> None:
    payload = traffic_payload("2026-03-01T12:00:00Z", 2.0, None, None, ["no running job of yours"])

    assert payload["measured"] is False
    assert payload["hosts"] == {}
    assert payload["links"] == []
    assert payload["links_source"] is None
    assert payload["links_generated_at"] is None
    assert payload["links_stale"] is False
    assert payload["failed"] == []
    assert payload["skipped_jobs"] == 0
    assert payload["notes"] == ["no running job of yours"]


def test_a_stale_or_unreadable_admin_file_notes_join_the_payload_notes(tmp_path: Path) -> None:
    stale = read_admin_links(admin_file(tmp_path, {"generated_at": moment(30), "links": []}), NOW)
    payload = traffic_payload("t", 2.0, None, stale, ["first"])

    assert payload["links_stale"] is True
    assert payload["links_source"] == "admin-file"
    assert payload["notes"][0] == "first"
    assert any("older than 10 minutes" in note for note in payload["notes"])

    missing = read_admin_links(str(tmp_path / "gone.json"), NOW)
    assert traffic_payload("t", 2.0, None, missing, [])["links_source"] is None


def test_a_measurement_with_every_host_failed_is_not_measured() -> None:
    fake = FakeScheduler({"7001": subprocess.TimeoutExpired(["srun"], 32.0)})
    result = measure_jobs(fake, jobs(queue_line("7001", "node0001", 1)), 2.0)

    payload = traffic_payload("t", 2.0, result, None, [])

    assert payload["measured"] is False
    assert payload["failed"][0]["host"] == "node0001"


def _host(*nics: dict[str, Any]) -> dict[str, Any]:
    return {"nics": list(nics), "job": "7001"}


def _rate_nic(name: str, kind: str = "infiniband", **rates: float | None) -> dict[str, Any]:
    base: dict[str, Any] = {
        "name": name,
        "kind": kind,
        "gbps_out": None,
        "gbps_in": None,
        "xmit_wait_per_s": None,
        "link_layer": None,
    }
    return {**base, **rates}


def test_measured_needs_one_nic_with_a_rate_not_just_an_answering_host() -> None:
    nothing = Measurement(
        hosts={
            "node0001": _host(_rate_nic("cxi0", "cxi")),  # listed, no counters
            "node0002": _host(),  # no NIC at all
            "node0003": _host(_rate_nic("mlx5_0:1")),  # saturated: every rate null
        }
    )

    payload = traffic_payload("t", 2.0, nothing, None, [])

    assert payload["measured"] is False
    assert any("No NIC gave a rate" in note for note in payload["notes"])
    assert sorted(payload["hosts"]) == ["node0001", "node0002", "node0003"]  # still passed on


def test_an_idle_nic_with_rate_zero_counts_as_measured() -> None:
    idle = Measurement(hosts={"node0001": _host(_rate_nic("mlx5_0:1", gbps_out=0, gbps_in=0))})

    payload = traffic_payload("t", 2.0, idle, None, [])

    assert payload["measured"] is True
    assert not any("No NIC gave a rate" in note for note in payload["notes"])


def test_one_rate_on_one_host_is_enough() -> None:
    mixed = Measurement(
        hosts={
            "node0001": _host(_rate_nic("cxi0", "cxi")),
            "node0002": _host(_rate_nic("eth0", "ethernet", gbps_in=0.5)),
        }
    )

    assert traffic_payload("t", 2.0, mixed, None, [])["measured"] is True


def test_no_host_at_all_is_not_measured_and_adds_no_rate_note() -> None:
    payload = traffic_payload("t", 2.0, Measurement(), None, ["none"])

    assert payload["measured"] is False
    assert payload["notes"] == ["none"]  # the failure notes already say why
