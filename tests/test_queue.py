"""The queue parser: `squeue` text in, jobs out (`crab.core.allocation.queue`).

Pure logic, no Slurm: the lines are written the way `squeue -h -o QUEUE_FORMAT` prints them.
"""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from typing import Any

import pytest

from crab.core.allocation.queue import (
    QUEUE_VERSION,
    SQUEUE_FORMAT,
    QueueJob,
    parse_squeue,
    private_data_hides_jobs,
    queue_to_json,
)
from fabric_synth import QUEUE_FORMAT, SHAPES, squeue_text


@pytest.fixture(autouse=True)
def cluster_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The cluster's local time zone is Europe/Rome (UTC+1 in winter), whatever this machine uses."""
    monkeypatch.setenv("TZ", "Europe/Rome")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


RUNNING = (
    "1000001|alice|crab_lammps|RUNNING|4|node[0001-0004]|1:02:03|4:00:00|2:57:57|None|"
    "2026-01-01T10:00:00|(null)|gpu|gres/gpu:4"
)
PENDING = (
    "1000002|bob|train|PENDING|2||0:00|1-00:00:00|INVALID|Resources|"
    "2026-01-02T08:30:00|node[0100-0101]|gpu|gres/gpu:4"
)
PENDING_NO_START = "1000003|bob|train|PENDING|1||0:00|1:00:00|INVALID|Priority|N/A||cpu|N/A"


def job(line: str, user: str = "alice") -> QueueJob:
    queue = parse_squeue(line + "\n", user)
    (only,) = queue.running + queue.pending
    return only


def test_the_format_string_is_the_documented_one() -> None:
    assert SQUEUE_FORMAT == "%i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b"
    assert SQUEUE_FORMAT == QUEUE_FORMAT  # the synthetic text speaks the same columns
    assert QUEUE_VERSION == 1


def test_a_running_job_keeps_its_hostlist_as_printed() -> None:
    parsed = job(RUNNING)

    assert parsed == QueueJob(
        id="1000001",
        user="alice",
        name="crab_lammps",
        state="RUNNING",
        slurm_state="RUNNING",
        nodes="node[0001-0004]",
        node_count=4,
        elapsed="1:02:03",
        limit="4:00:00",
        left="2:57:57",
        reason="None",
        start="2026-01-01T10:00:00+01:00",
        expected_nodes="",
        partition="gpu",
        gres="gres/gpu:4",
        mine=True,
        crab=True,
    )


def test_a_pending_job_has_no_nodes_but_expected_nodes_when_slurm_knows_them() -> None:
    queue = parse_squeue(PENDING + "\n", "alice")

    assert queue.running == ()
    (pending,) = queue.pending
    assert pending.nodes == ""
    assert pending.expected_nodes == "node[0100-0101]"
    assert pending.node_count == 2
    assert pending.start == "2026-01-02T08:30:00+01:00"
    assert pending.left is None  # squeue prints INVALID for a job that has not started
    assert pending.reason == "Resources"
    assert pending.mine is False
    assert pending.crab is False


def test_na_values_become_null_or_empty() -> None:
    pending = job(PENDING_NO_START)

    assert pending.start is None
    assert pending.expected_nodes == ""
    assert pending.gres is None
    assert pending.left is None


def test_null_marks_in_the_node_columns_are_empty() -> None:
    line = RUNNING.replace("|(null)|gpu|", "|N/A|gpu|")

    assert job(line).expected_nodes == ""


def test_a_summer_start_time_carries_the_summer_offset() -> None:
    line = PENDING.replace("2026-01-02T08:30:00", "2026-07-02T08:30:00")

    assert job(line).start == "2026-07-02T08:30:00+02:00"


def test_a_start_time_that_already_has_an_offset_keeps_it() -> None:
    line = PENDING.replace("2026-01-02T08:30:00", "2026-01-02T08:30:00+05:30")

    assert job(line).start == "2026-01-02T08:30:00+05:30"


def test_an_unreadable_start_time_is_null() -> None:
    line = PENDING.replace("2026-01-02T08:30:00", "tomorrow")

    assert job(line).start is None


def test_array_ids_stay_strings() -> None:
    task = RUNNING.replace("1000001|", "1000001_7|", 1)
    pending_array = PENDING_NO_START.replace("1000003|", "1000003_[1-9]|", 1)
    queue = parse_squeue(task + "\n" + pending_array + "\n", "alice")

    assert [j.id for j in queue.running] == ["1000001_7"]
    assert [j.id for j in queue.pending] == ["1000003_[1-9]"]


def test_unicode_names_are_kept() -> None:
    line = RUNNING.replace("crab_lammps", "simulación_α")

    assert job(line).name == "simulación_α"


def test_a_name_with_a_pipe_is_recovered_from_the_fixed_fields_around_it() -> None:
    piped = RUNNING.replace("crab_lammps", "a|b|c")
    queue = parse_squeue(f"{piped}\n{PENDING}\n", "alice")

    assert queue.skipped == 0
    (running,) = queue.running
    assert running.name == "a|b|c"
    assert running.id == "1000001"
    assert running.user == "alice"
    assert running.nodes == "node[0001-0004]"
    assert running.gres == "gres/gpu:4"
    assert running.crab is False
    assert [j.id for j in queue.pending] == ["1000002"]


def test_a_line_with_too_few_fields_is_skipped_and_counted() -> None:
    short = "1000099|alice|a|RUNNING|1|lab01"
    queue = parse_squeue(f"{short}\n{PENDING}\n", "alice")

    assert queue.skipped == 1
    assert [j.id for j in queue.pending] == ["1000002"]
    assert queue.running == ()


@pytest.mark.parametrize(
    "state", ["RUNNING", "CONFIGURING", "RESIZING", "SIGNALING", "STAGE_OUT", "COMPLETING"]
)
def test_a_running_family_state_goes_to_running_and_keeps_the_slurm_state(state: str) -> None:
    parsed = parse_squeue(RUNNING.replace("RUNNING", state) + "\n", "alice")

    assert parsed.skipped == 0
    (only,) = parsed.running
    assert parsed.pending == ()
    assert only.state == "RUNNING"
    assert only.slurm_state == state


@pytest.mark.parametrize(
    "state",
    [
        "PENDING",
        "REQUEUED",
        "REQUEUE_HOLD",
        "REQUEUE_FED",
        "SPECIAL_EXIT",
        "PENDING_FOO",
        "RESV_DEL_HOLD",
    ],
)
def test_a_pending_family_state_goes_to_pending_and_keeps_the_slurm_state(state: str) -> None:
    parsed = parse_squeue(PENDING.replace("PENDING", state) + "\n", "alice")

    assert parsed.skipped == 0
    (only,) = parsed.pending
    assert parsed.running == ()
    assert only.state == "PENDING"
    assert only.slurm_state == state


def test_an_unknown_state_is_skipped_and_counted() -> None:
    parsed = parse_squeue(RUNNING.replace("RUNNING", "CANCELLED") + "\n", "alice")

    assert parsed.skipped == 1
    assert parsed.running == () and parsed.pending == ()


def test_a_line_with_a_bad_node_count_or_an_unknown_state_is_skipped() -> None:
    bad_count = RUNNING.replace("|4|node[", "|four|node[")
    odd_state = RUNNING.replace("RUNNING", "CANCELLED")
    queue = parse_squeue(f"{bad_count}\n{odd_state}\n{RUNNING}\n", "alice")

    assert queue.skipped == 2
    assert len(queue.running) == 1


def test_blank_lines_are_ignored_and_not_counted() -> None:
    queue = parse_squeue(f"\n{RUNNING}\n\n", "alice")

    assert queue.skipped == 0
    assert len(queue.running) == 1


def test_an_empty_queue_parses_to_nothing() -> None:
    queue = parse_squeue("", "alice")

    assert (queue.running, queue.pending, queue.skipped) == ((), (), 0)


def test_mine_is_the_current_user_and_crab_is_the_name_prefix() -> None:
    other = RUNNING.replace("|alice|", "|alicia|").replace("crab_lammps", "crabby")

    assert job(RUNNING, "alice").mine is True
    assert job(RUNNING, "bob").mine is False
    assert job(other, "alice").mine is False
    assert job(other, "alice").crab is False
    assert job(RUNNING, "bob").crab is True


def test_running_jobs_sort_by_size_descending_and_pending_by_start_then_id() -> None:
    small = RUNNING.replace("1000001|", "1000010|").replace("|4|node[0001-0004]", "|1|node0009")
    large = RUNNING.replace("1000001|", "1000011|").replace("|4|node[0001-0004]", "|9|node[1-9]")
    same_size_early = RUNNING.replace("1000001|", "1000005|")
    same_size_late = RUNNING.replace("1000001|", "1000006|")
    later = PENDING.replace("1000002|", "1000020|").replace("2026-01-02", "2026-01-03")
    sooner = PENDING.replace("1000002|", "1000021|")
    unknown = PENDING_NO_START.replace("1000003|", "1000019|")
    also_sooner = PENDING.replace("1000002|", "1000004|")
    text = "\n".join(
        [small, same_size_late, large, same_size_early, later, unknown, sooner, also_sooner]
    )
    queue = parse_squeue(text + "\n", "alice")

    assert [j.id for j in queue.running] == ["1000011", "1000005", "1000006", "1000010"]
    assert [j.id for j in queue.pending] == ["1000004", "1000021", "1000020", "1000019"]


def test_array_ids_sort_by_their_number_then_text() -> None:
    first = RUNNING.replace("1000001|", "1000001_10|", 1)
    second = RUNNING.replace("1000001|", "1000001_9|", 1)
    queue = parse_squeue(first + "\n" + second + "\n", "alice")

    assert [j.id for j in queue.running] == ["1000001_9", "1000001_10"]


def test_private_data_reads_the_scontrol_config() -> None:
    hidden = (
        "AccountingStorageType = accounting_storage/none\nPrivateData             = jobs,usage\n"
    )
    open_ = "PrivateData             = none\nSlurmUser = slurm\n"
    all_ = "PrivateData = all\n"

    assert private_data_hides_jobs(hidden) is True
    assert private_data_hides_jobs(open_) is False
    assert private_data_hides_jobs(all_) is True
    assert private_data_hides_jobs("PrivateData = nodes,usage\n") is False
    assert private_data_hides_jobs("SlurmUser = slurm\n") is None
    assert private_data_hides_jobs("") is None


def payload(**overrides: Any) -> dict[str, Any]:
    queue = parse_squeue(f"{PENDING}\n{RUNNING}\n", "alice")
    args: dict[str, Any] = {
        "user": "alice",
        "visibility": "all",
        "generated_at": "2026-01-01T00:00:00Z",
    }
    args.update(overrides)
    return queue_to_json(queue, **args)


def test_the_payload_has_the_documented_keys_and_counts() -> None:
    data = payload()

    assert set(data) == {
        "queue_version",
        "generated_at",
        "user",
        "visibility",
        "running",
        "pending",
        "counts",
        "skipped",
    }
    assert data["queue_version"] == 1
    assert data["generated_at"] == "2026-01-01T00:00:00Z"
    assert data["user"] == "alice"
    assert data["visibility"] == "all"
    assert data["counts"] == {"running": 1, "pending": 1, "nodes_busy": 4}
    assert data["skipped"] == 0
    assert set(data["running"][0]) == {
        "id",
        "user",
        "name",
        "state",
        "slurm_state",
        "nodes",
        "node_count",
        "elapsed",
        "limit",
        "left",
        "reason",
        "start",
        "expected_nodes",
        "partition",
        "gres",
        "mine",
        "crab",
    }
    json.dumps(data)  # plain JSON types only


def test_nodes_busy_counts_each_host_once_across_running_jobs() -> None:
    overlap = RUNNING.replace("1000001|", "1000009|").replace("node[0001-0004]", "node[0003-0006]")
    queue = parse_squeue(f"{RUNNING}\n{overlap}\n", "alice")

    assert queue_to_json(queue, "alice", "all", "t")["counts"]["nodes_busy"] == 6


def test_a_malformed_hostlist_stays_in_the_list_but_adds_no_busy_nodes() -> None:
    broken = RUNNING.replace("node[0001-0004]", "node[0001-")
    queue = parse_squeue(broken + "\n", "alice")

    data = queue_to_json(queue, "alice", "all", "t")
    assert data["counts"] == {"running": 1, "pending": 0, "nodes_busy": 0}
    assert data["running"][0]["nodes"] == "node[0001-"


def test_the_synthetic_queue_parses_without_a_skipped_line() -> None:
    text = squeue_text(SHAPES["cells23"])
    queue = parse_squeue(text, "alice")

    assert queue.skipped == 0
    assert len(queue.running) + len(queue.pending) == len(text.splitlines())
    assert len(queue.running) > 100
    assert any(j.mine for j in queue.running)
    assert any(j.crab for j in queue.running)
    assert any(j.expected_nodes for j in queue.pending)
    assert any(not j.expected_nodes for j in queue.pending)
    assert all(j.nodes == "" for j in queue.pending)


@pytest.mark.parametrize("name", ["lab4", "dfly", "torus"])
def test_every_synthetic_shape_gives_a_parseable_queue(name: str) -> None:
    text = squeue_text(SHAPES[name])

    assert parse_squeue(text, "alice").skipped == 0


@pytest.mark.parametrize(
    "job_id, tasks",
    [
        ("7_[0-99]", 100),
        ("7_[0-99%10]", 100),
        ("7_[1,3,7-11]", 7),
        ("7_[0-10:2]", 6),
        ("7_[0-9,11,...]", None),  # squeue cut the list short
        ("7_[0-9,11", None),
        ("7_[9-1]", None),
        ("7_3", None),
        ("7", None),
    ],
)
def test_a_pending_array_row_says_how_many_tasks_when_its_id_does(
    job_id: str, tasks: int | None
) -> None:
    line = "|".join(
        [
            job_id,
            "alice",
            "arr",
            "PENDING",
            "1",
            "",
            "0:00",
            "1:00:00",
            "1:00:00",
            "Priority",
            "N/A",
            "",
            "main",
            "N/A",
        ]
    )

    queue = parse_squeue(line + "\n", "alice")

    assert queue.pending[0].tasks == tasks
    row = queue_to_json(queue, "alice", "all", "2026-01-01T00:00:00Z")["pending"][0]
    assert row.get("tasks") == tasks and ("tasks" in row) == (tasks is not None)
