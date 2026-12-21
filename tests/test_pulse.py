"""`crab fabric --pulse --json`: the machine's pulse from `sdiag` and the partition totals.

What a plain user can read on a site that hides jobs and nodes (`PrivateData`): `sdiag` counters
and `scontrol show partition`. The texts below follow the real formats; names are neutral. Each
part is independent: a denied or missing command makes that part `null` with a one-line reason.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from typing import Any

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.pulse import parse_partitions, parse_sdiag
from crab.core.execution.scheduler import slurm

SDIAG_CMD = ["sdiag"]
PARTITION_CMD = ["scontrol", "show", "partition"]
FIXED_NOW = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)

SDIAG_TEXT = """\
*******************************************************
sdiag output at Mon Dec 21 12:00:00 2026 (1797854400)
Data since      Mon Dec 21 00:00:00 2026 (1797811200)
*******************************************************
Server thread count:  3
Agent queue size:     0
Agent count:          0
Agent thread count:   0
DBD Agent queue size: 0

Jobs submitted: 25871
Jobs started:   24330
Jobs completed: 21002
Jobs canceled:  1240
Jobs failed:    37
Job states ts:  Mon Dec 21 11:59:58 2026 (1797854398)
Jobs pending:   4819
Jobs running:   2852

Main schedule statistics (microseconds):
	Last cycle:   3021
	Max cycle:    190442
	Total cycles: 70122
	Mean cycle:   4417
	Mean depth cycle:  12
	Cycles per minute: 54
	Last queue length: 4819

Backfilling stats
	Total backfilled jobs (since last slurm start): 120311
	Total backfilled jobs (since last stats cycle start): 8231
	Total backfilled heterogeneous job components: 0
	Total cycles: 3011
	Last cycle when: Mon Dec 21 11:59:30 2026 (1797854370)
	Last cycle: 18250344
	Max cycle:  91227000
	Mean cycle: 20114221
	Last depth cycle: 3980
	Last depth cycle (try sched): 160
	Depth Mean: 4100
	Last queue length: 4005
	Queue length mean: 3987
	Last table size: 12
	Mean table size: 11

Latency for 1000 calls to gettimeofday(): 21 microseconds

Remote Procedure Call statistics by message type
	REQUEST_FED_INFO                        ( 2049) count:14      ave_time:93     total_time:1302
"""

PARTITION_TEXT = """\
PartitionName=gpu01
   AllowGroups=ALL AllowAccounts=ALL AllowQos=ALL
   AllocNodes=ALL Default=NO QoS=N/A
   DefaultTime=NONE DisableRootJobs=NO ExclusiveUser=NO GraceTime=0 Hidden=NO
   MaxNodes=UNLIMITED MaxTime=2-00:00:00 MinNodes=0 LLN=NO MaxCPUsPerNode=UNLIMITED
   Nodes=node[0001-0160]
   PriorityJobFactor=1 PriorityTier=1 RootOnly=NO ReqResv=NO OverSubscribe=EXCLUSIVE
   OverTimeLimit=NONE PreemptMode=OFF
   State=UP TotalCPUs=17920 TotalNodes=160 SelectTypeParameters=NONE
   JobDefaults=(null)
   DefMemPerNode=UNLIMITED MaxMemPerNode=UNLIMITED
   TRES=cpu=17920,mem=80000G,node=160,billing=17920,gres/gpu=640

PartitionName=cpu01
   AllowGroups=ALL AllowAccounts=ALL AllowQos=ALL
   AllocNodes=ALL Default=YES QoS=N/A
   DefaultTime=NONE DisableRootJobs=NO ExclusiveUser=NO GraceTime=0 Hidden=NO
   MaxNodes=UNLIMITED MaxTime=UNLIMITED MinNodes=0 LLN=NO MaxCPUsPerNode=UNLIMITED
   Nodes=node[1001-1120]
   PriorityJobFactor=1 PriorityTier=1 RootOnly=NO ReqResv=NO OverSubscribe=EXCLUSIVE
   OverTimeLimit=NONE PreemptMode=OFF
   State=DOWN TotalCPUs=13440 TotalNodes=120 SelectTypeParameters=NONE
   JobDefaults=(null)
   DefMemPerNode=UNLIMITED MaxMemPerNode=UNLIMITED
   TRES=cpu=13440,mem=30000G,node=120,billing=13440
"""


@pytest.fixture(autouse=True)
def cluster_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The cluster runs on UTC here, so the expected offsets are the same on every machine."""
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


class Recorder:
    """A Slurm runner that records its calls; an exception as an answer is raised."""

    def __init__(self, sdiag: str | Exception, partition: str | Exception) -> None:
        self.answers: dict[tuple[str, ...], str | Exception] = {
            tuple(SDIAG_CMD): sdiag,
            tuple(PARTITION_CMD): partition,
        }
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        answer = self.answers.get(tuple(cmd))
        if answer is None:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(answer, Exception):
            raise answer
        return answer


def denied(cmd: list[str]) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(
        1, cmd, stderr="scontrol: error: Access/permission denied\n"
    )


# --------------------------------------------------------------------------- #
# the sdiag parser
# --------------------------------------------------------------------------- #
def test_sdiag_gives_the_machine_counters() -> None:
    pulse = parse_sdiag(SDIAG_TEXT)

    assert pulse is not None
    assert pulse["running"] == 2852
    assert pulse["pending"] == 4819
    assert pulse["submitted"] == 25871
    assert pulse["started"] == 24330
    assert pulse["completed"] == 21002
    assert pulse["canceled"] == 1240
    assert pulse["failed"] == 37


def test_sdiag_since_is_iso_with_the_cluster_offset() -> None:
    pulse = parse_sdiag(SDIAG_TEXT)

    assert pulse is not None
    assert pulse["since"] == "2026-12-21T00:00:00+00:00"


def test_sdiag_since_takes_the_offset_of_the_cluster_zone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TZ", "Europe/Rome")
    time.tzset()
    pulse = parse_sdiag(SDIAG_TEXT)

    assert pulse is not None
    assert pulse["since"] == "2026-12-21T01:00:00+01:00"


def test_sdiag_main_and_backfill_cycles_are_told_apart() -> None:
    pulse = parse_sdiag(SDIAG_TEXT)

    assert pulse is not None
    assert pulse["schedule"] == {
        "last_cycle_us": 3021,
        "mean_cycle_us": 4417,
        "last_queue_length": 4819,
    }
    assert pulse["backfill"] == {
        "last_cycle_us": 18250344,
        "mean_cycle_us": 20114221,
        "last_queue_length": 4005,
        "last_cycle_at": "2026-12-21T11:59:30+00:00",
    }


def test_sdiag_with_missing_lines_gives_null_for_what_is_missing() -> None:
    text = "Data since      Mon Dec 21 00:00:00 2026 (1797811200)\nJobs pending:   7\n"
    pulse = parse_sdiag(text)

    assert pulse is not None
    assert pulse["pending"] == 7
    assert pulse["running"] is None
    assert pulse["failed"] is None
    assert pulse["schedule"] is None
    assert pulse["backfill"] is None
    assert pulse["since"] == "2026-12-21T00:00:00+00:00"


def test_sdiag_without_the_data_since_epoch_has_no_since() -> None:
    pulse = parse_sdiag("Jobs running:   3\nJobs pending:   0\n")

    assert pulse is not None
    assert pulse["since"] is None
    assert pulse["running"] == 3


@pytest.mark.parametrize("text", ["", "\n\n", "sdiag: something unrelated\n"])
def test_sdiag_with_nothing_readable_is_none(text: str) -> None:
    assert parse_sdiag(text) is None


# --------------------------------------------------------------------------- #
# the partition parser
# --------------------------------------------------------------------------- #
def test_partitions_give_the_totals_of_each() -> None:
    parts = parse_partitions(PARTITION_TEXT)

    assert parts == [
        {
            "name": "gpu01",
            "state": "UP",
            "nodes": 160,
            "cpus": 17920,
            "gpus": 640,
            "max_time": "2-00:00:00",
            "hosts": "node[0001-0160]",
        },
        {
            "name": "cpu01",
            "state": "DOWN",
            "nodes": 120,
            "cpus": 13440,
            "gpus": 0,
            "max_time": "UNLIMITED",
            "hosts": "node[1001-1120]",
        },
    ]


def test_a_partition_with_missing_fields_has_nulls() -> None:
    parts = parse_partitions("PartitionName=odd\n   State=UP\n")

    assert parts == [
        {
            "name": "odd",
            "state": "UP",
            "nodes": None,
            "cpus": None,
            "gpus": None,
            "max_time": None,
            "hosts": None,
        }
    ]


def test_a_block_without_a_name_is_skipped_and_empty_text_has_no_partitions() -> None:
    assert parse_partitions("   State=UP TotalNodes=3\n") == []
    assert parse_partitions("") == []


# --------------------------------------------------------------------------- #
# gather_pulse: two independent parts
# --------------------------------------------------------------------------- #
def gather(runner: Recorder, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("now", lambda: FIXED_NOW)
    return contract.gather_pulse(runner=runner, **kwargs)


def test_the_pulse_answer_has_both_parts_and_two_calls() -> None:
    runner = Recorder(SDIAG_TEXT, PARTITION_TEXT)
    data = gather(runner)

    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert data["pulse_version"] == 1
    assert data["taken_at"] == "2026-12-21T12:00:00Z"
    assert data["pulse"]["running"] == 2852
    assert [p["name"] for p in data["partitions"]] == ["gpu01", "cpu01"]
    assert data["reasons"] == {}
    assert runner.calls == [SDIAG_CMD, PARTITION_CMD]


def test_sdiag_denied_nulls_only_the_pulse_with_a_reason() -> None:
    data = gather(Recorder(denied(SDIAG_CMD), PARTITION_TEXT))

    assert data["pulse"] is None
    assert data["partitions"] is not None
    assert set(data["reasons"]) == {"pulse"}
    assert "denied" in data["reasons"]["pulse"].lower()
    assert "\n" not in data["reasons"]["pulse"]


def test_partitions_missing_nulls_only_the_partitions() -> None:
    data = gather(Recorder(SDIAG_TEXT, FileNotFoundError("scontrol")))

    assert data["partitions"] is None
    assert data["pulse"] is not None
    assert set(data["reasons"]) == {"partitions"}
    assert "scontrol" in data["reasons"]["partitions"]


def test_both_parts_failing_is_still_an_answer_with_two_reasons() -> None:
    data = gather(
        Recorder(
            subprocess.CalledProcessError(1, SDIAG_CMD, stderr="boom\n"), denied(PARTITION_CMD)
        )
    )

    assert data["pulse"] is None and data["partitions"] is None
    assert set(data["reasons"]) == {"pulse", "partitions"}
    assert data["reasons"]["pulse"] == "sdiag failed: boom"


def test_unreadable_output_gives_a_reason_not_a_crash() -> None:
    data = gather(Recorder("nothing useful\n", ""))

    assert data["pulse"] is None
    assert data["partitions"] is None
    assert "sdiag" in data["reasons"]["pulse"]
    assert "partition" in data["reasons"]["partitions"]


def test_a_local_preset_has_no_pulse_and_runs_no_command(monkeypatch: pytest.MonkeyPatch) -> None:
    from crab.core.execution.settings import from_preset

    runner = Recorder(SDIAG_TEXT, PARTITION_TEXT)
    loaded = {"settings": from_preset({"scheduler": "local", "hosts": ["lab01:8"]}, "lab")}
    monkeypatch.setattr("crab.cli.orchestrator.load_environment_config", lambda *a, **k: loaded)
    data = gather(runner, preset="lab")

    assert data == {"schema": 2, "available": False, "note": "local cluster: no scheduler pulse"}
    assert runner.calls == []


def test_an_unknown_preset_is_an_error_answer() -> None:
    runner = Recorder(SDIAG_TEXT, PARTITION_TEXT)
    data = gather(runner, preset="no-such-preset")

    assert data["schema"] == 2
    assert "no-such-preset" in data["error"]
    assert runner.calls == []


# --------------------------------------------------------------------------- #
# the CLI
# --------------------------------------------------------------------------- #
def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def test_the_cli_prints_compact_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = Recorder(SDIAG_TEXT, PARTITION_TEXT)
    monkeypatch.setattr(slurm, "_default_runner", runner)
    _crab(monkeypatch, "fabric", "--pulse", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    data = json.loads(out)
    assert data["pulse_version"] == 1
    assert data["pulse"]["pending"] == 4819
    assert data["partitions"][0]["gpus"] == 640


def test_the_cli_prints_a_short_summary(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(slurm, "_default_runner", Recorder(SDIAG_TEXT, denied(PARTITION_CMD)))
    _crab(monkeypatch, "fabric", "--pulse")

    out = capsys.readouterr().out
    assert "running: 2852" in out
    assert "pending: 4819" in out
    assert "partitions: " in out and "denied" in out.lower()


def test_pulse_cannot_be_combined_with_state_or_node(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    for other in (["--state"], ["--node", "node0001"], ["--forecast"]):
        with pytest.raises(SystemExit) as stop:
            _crab(monkeypatch, "fabric", "--pulse", *other)
        assert stop.value.code == 2
    assert "not allowed with" in capsys.readouterr().err
