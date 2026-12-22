"""Own-job live usage in `crab jobs --usage`: `sstat` (CPU, memory per step) and `sacct` (energy).

A plain user can read these for their own jobs even where `PrivateData` hides everything else. The
texts follow the real parsable formats; names are neutral. A denied or empty read leaves the
`usage` and `energy_j` keys out of that job.
"""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import datetime, timezone
from typing import Any

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.job_usage import parse_energy, parse_sstat
from crab.core.allocation.queue import SQUEUE_FORMAT
from crab.core.execution.scheduler import slurm

ME = "me01"
FIXED_NOW = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)
SQUEUE_CMD = ["squeue", "-a", "-h", "-t", "R,PD", "-o", SQUEUE_FORMAT]
SQUEUE_MINE_CMD = [*SQUEUE_CMD, "-u", ME]
CONFIG_CMD = ["scontrol", "show", "config"]


def sstat_cmd(job: str) -> list[str]:
    return ["sstat", "-j", job, "-a", "-n", "-P", "--format=JobID,AveCPU,MaxRSS"]


def sacct_cmd(job: str) -> list[str]:
    return ["sacct", "-j", job, "-n", "-X", "-P", "-o", "JobID,ConsumedEnergyRaw"]


SSTAT_TEXT = "1000001.batch|00:00:03|10240K\n1000001.0|00:12:40.500|2048M\n1000001.1||\n"
QUEUE_TEXT = (
    f"1000001|{ME}|crab_one|RUNNING|1|node0001|0:10:00|1:00:00|0:50:00|None|"
    "2026-12-21T11:50:00|N/A|gpu01|gres/gpu:4\n"
    f"1000002|{ME}|crab_two|PENDING|2||0:00|1:00:00|1:00:00|Resources|"
    "2026-12-22T08:00:00|N/A|gpu01|gres/gpu:4\n"
    "1000003|other01|theirs|RUNNING|1|node0002|0:10:00|1:00:00|0:50:00|None|"
    "2026-12-21T11:50:00|N/A|gpu01|(null)\n"
)


# --------------------------------------------------------------------------- #
# parsers
# --------------------------------------------------------------------------- #
def test_sstat_gives_one_entry_per_step() -> None:
    assert parse_sstat(SSTAT_TEXT) == [
        {"step": "batch", "ave_cpu_s": 3.0, "max_rss_bytes": 10240 * 1024},
        {"step": "0", "ave_cpu_s": 760.5, "max_rss_bytes": 2048 * 1024 * 1024},
        {"step": "1", "ave_cpu_s": None, "max_rss_bytes": None},
    ]


@pytest.mark.parametrize(
    ("raw", "seconds"),
    [
        ("00:00:03", 3.0),
        ("01:02:03", 3723.0),
        ("1-00:00:10", 86410.0),
        ("12:40.500", 760.5),
        ("00:00.250", 0.25),
        ("", None),
        ("Unknown", None),
        ("n/a", None),
    ],
)
def test_ave_cpu_formats(raw: str, seconds: float | None) -> None:
    text = f"1000001.0|{raw}|1K\n"
    assert parse_sstat(text)[0]["ave_cpu_s"] == seconds


@pytest.mark.parametrize(
    ("raw", "size"),
    [("1K", 1024), ("1M", 1024**2), ("1G", 1024**3), ("1.5G", int(1.5 * 1024**3)), ("2048", 2048)],
)
def test_max_rss_units(raw: str, size: int) -> None:
    assert parse_sstat(f"1000001.0|00:00:01|{raw}\n")[0]["max_rss_bytes"] == size


def test_sstat_skips_unreadable_lines_and_empty_text_has_no_steps() -> None:
    assert parse_sstat("") == []
    assert parse_sstat("sstat: error: nothing\nnot|enough\n") == []


def test_energy_is_the_joules_of_the_job_line() -> None:
    assert parse_energy("1000001|123456\n", "1000001") == 123456


def test_energy_takes_the_whole_job_line_among_steps() -> None:
    text = "1000001.batch|10\n1000001|5000\n"
    assert parse_energy(text, "1000001") == 5000


@pytest.mark.parametrize("text", ["", "1000001|\n", "1000001|0\n", "1000001|n/a\n", "9|5\n"])
def test_missing_zero_or_foreign_energy_is_none(text: str) -> None:
    assert parse_energy(text, "1000001") is None


# --------------------------------------------------------------------------- #
# gather_jobs(usage=True)
# --------------------------------------------------------------------------- #
class Recorder:
    """A Slurm runner that records its calls; an exception as an answer is raised."""

    def __init__(self, answers: dict[tuple[str, ...], str | Exception]) -> None:
        self.answers = answers
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        answer = self.answers.get(tuple(cmd))
        if answer is None:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(answer, Exception):
            raise answer
        return answer


def runner_with(**extra: str | Exception) -> Recorder:
    answers: dict[tuple[str, ...], str | Exception] = {
        tuple(SQUEUE_CMD): QUEUE_TEXT,
        tuple(CONFIG_CMD): "PrivateData = jobs,nodes\n",
        tuple(sstat_cmd("1000001")): SSTAT_TEXT,
        tuple(sacct_cmd("1000001")): "1000001|987654\n",
    }
    for key, value in extra.items():
        if key == "sstat":
            answers[tuple(sstat_cmd("1000001"))] = value
        elif key == "sacct":
            answers[tuple(sacct_cmd("1000001"))] = value
    return Recorder(answers)


def gather(runner: Recorder, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("user", ME)
    kwargs.setdefault("now", lambda: FIXED_NOW)
    return contract.gather_jobs(runner=runner, **kwargs)


def denied(cmd: list[str]) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(1, cmd, stderr="sstat: error: Access/permission denied\n")


def job(data: dict[str, Any], job_id: str) -> dict[str, Any]:
    return next(j for j in data["running"] + data["pending"] if j["id"] == job_id)


def test_usage_is_off_by_default_and_runs_no_sstat() -> None:
    runner = runner_with()
    data = gather(runner)

    assert all("usage" not in j and "energy_j" not in j for j in data["running"])
    assert not any(call[0] in ("sstat", "sacct") for call in runner.calls)


def test_usage_reads_sstat_and_sacct_for_own_running_jobs_only() -> None:
    runner = runner_with()
    data = gather(runner, usage=True)

    mine = job(data, "1000001")
    assert mine["usage"]["steps"][1] == {
        "step": "0",
        "ave_cpu_s": 760.5,
        "max_rss_bytes": 2048 * 1024 * 1024,
    }
    assert mine["energy_j"] == 987654
    # a pending job and another user's job are never asked about
    assert "usage" not in job(data, "1000002")
    assert "usage" not in job(data, "1000003")
    asked = [call for call in runner.calls if call[0] in ("sstat", "sacct")]
    assert asked == [sstat_cmd("1000001"), sacct_cmd("1000001")]


def test_a_denied_sstat_leaves_usage_out_but_keeps_the_energy() -> None:
    data = gather(runner_with(sstat=denied(sstat_cmd("1000001"))), usage=True)

    mine = job(data, "1000001")
    assert "usage" not in mine
    assert mine["energy_j"] == 987654


def test_a_denied_sacct_leaves_the_energy_out_but_keeps_usage() -> None:
    data = gather(runner_with(sacct=FileNotFoundError("sacct")), usage=True)

    mine = job(data, "1000001")
    assert "energy_j" not in mine
    assert mine["usage"]["steps"]


def test_both_denied_changes_nothing_else_in_the_answer() -> None:
    plain = gather(runner_with())
    data = gather(
        runner_with(sstat=denied(sstat_cmd("1000001")), sacct=denied(sacct_cmd("1000001"))),
        usage=True,
    )

    assert data == plain


def test_empty_reads_leave_the_keys_out() -> None:
    data = gather(runner_with(sstat="", sacct="1000001|0\n"), usage=True)

    mine = job(data, "1000001")
    assert "usage" not in mine and "energy_j" not in mine


def test_usage_with_mine_asks_for_the_user_only() -> None:
    runner = runner_with()
    runner.answers[tuple(SQUEUE_MINE_CMD)] = QUEUE_TEXT
    data = gather(runner, mine=True, usage=True)

    assert job(data, "1000001")["energy_j"] == 987654


# --------------------------------------------------------------------------- #
# the CLI
# --------------------------------------------------------------------------- #
def test_the_cli_usage_flag_reaches_sstat(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = runner_with()
    runner.answers[tuple(SQUEUE_MINE_CMD)] = QUEUE_TEXT
    monkeypatch.setattr(slurm, "_default_runner", runner)
    monkeypatch.setattr(contract, "_login_user", lambda: ME)
    monkeypatch.setattr(sys, "argv", ["crab", "jobs", "--mine", "--usage", "--json"])
    cli_router()

    data = json.loads(capsys.readouterr().out)
    assert job(data, "1000001")["energy_j"] == 987654
