"""`crab jobs [-p PRESET] [--mine] [--json]`: the cluster's running and pending jobs as JSON.

`gather_jobs` is tested with a recording runner that answers the one `squeue` call and the one
`scontrol show config` call from the synthetic text in `fabric_synth.py` (a local preset must
never call it); the CLI is run in-process like `tests/test_cli_fabric.py`. The JSON fixtures under
`src/crab/webui/tests/fixtures/fabric/` (`*.queue.json`) are compared with fresh output;
`CRAB_UPDATE_FIXTURES=1` rewrites them.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.execution.scheduler import slurm
from crab.core.execution.settings import ExecutionSettings, from_preset
from fabric_synth import QUEUE_FORMAT, QUEUE_ME, SHAPES, preset_for, squeue_text

LOADER = "crab.cli.orchestrator.load_environment_config"
# `-a`: without it squeue omits partitions this user cannot use, whose jobs hold nodes too.
SQUEUE_CMD = ["squeue", "-a", "-h", "-t", "R,PD", "-o", QUEUE_FORMAT]
SQUEUE_MINE_CMD = [*SQUEUE_CMD, "-u", QUEUE_ME]
CONFIG_CMD = ["scontrol", "show", "config"]
OPEN_CONFIG = "SlurmUser = slurm\nPrivateData             = none\n"
PRIVATE_CONFIG = "SlurmUser = slurm\nPrivateData             = jobs,usage\n"
FIXTURES = Path(__file__).resolve().parent.parent / "src/crab/webui/tests/fixtures/fabric"
FIXED_NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def cluster_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The cluster runs on UTC here, so the committed fixtures read the same on every machine."""
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


class Recorder:
    """A Slurm runner that records its calls; an exception as an answer is raised."""

    def __init__(
        self,
        squeue: str | Exception,
        config: str | Exception = OPEN_CONFIG,
        mine: str | Exception | None = None,
    ) -> None:
        self.answers: dict[tuple[str, ...], str | Exception] = {
            tuple(SQUEUE_CMD): squeue,
            tuple(CONFIG_CMD): config,
        }
        if mine is not None:
            self.answers[tuple(SQUEUE_MINE_CMD)] = mine
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        answer = self.answers.get(tuple(cmd))
        if answer is None:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(answer, Exception):
            raise answer
        return answer


def synth(name: str, config: str = OPEN_CONFIG) -> Recorder:
    shape = SHAPES[name]
    return Recorder(squeue_text(shape), config)


def failing(cmd: list[str]) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(1, cmd)


def _loaded(preset: dict[str, Any], name: str = "lab") -> dict[str, ExecutionSettings]:
    return {"settings": from_preset(preset, name)}


def lab_preset(**extra: Any) -> dict[str, Any]:
    hosts = [f"lab0{i}:{16 if i < 3 else 32}" for i in range(1, 5)]
    return {"scheduler": "local", "hosts": hosts, **extra}


def gather(runner: Recorder, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("user", QUEUE_ME)
    kwargs.setdefault("now", lambda: FIXED_NOW)
    return contract.gather_jobs(runner=runner, **kwargs)


def test_slurm_gives_the_queue_from_one_squeue_and_one_config_call() -> None:
    runner = synth("cells23")
    data = gather(runner)

    assert data["schema"] == contract.CONTRACT_SCHEMA == 2
    assert data["queue_version"] == 1
    assert data["generated_at"] == "2026-01-01T00:00:00Z"
    assert data["user"] == QUEUE_ME
    assert data["visibility"] == "all"
    assert set(data) >= {"running", "pending", "counts", "skipped"}
    assert runner.calls == [SQUEUE_CMD, CONFIG_CMD]
    counts = data["counts"]
    assert counts["running"] == len(data["running"]) > 100
    assert counts["pending"] == len(data["pending"]) > 10
    assert data["skipped"] == 0


def test_the_running_jobs_are_sorted_by_size_and_pending_by_start() -> None:
    data = gather(synth("cells23"))

    sizes = [job["node_count"] for job in data["running"]]
    assert sizes == sorted(sizes, reverse=True)
    starts = [job["start"] for job in data["pending"] if job["start"] is not None]
    assert starts == sorted(starts)
    assert data["pending"][-1]["start"] is None  # no estimate sorts last


def test_the_synthetic_queue_covers_the_cases_the_map_needs() -> None:
    data = gather(synth("cells23"))

    running, pending = data["running"], data["pending"]
    assert any(job["mine"] for job in running)
    assert any(not job["mine"] for job in running)
    assert any(job["crab"] for job in running)
    assert all(job["crab"] == job["name"].startswith("crab_") for job in running + pending)
    assert all(job["mine"] == (job["user"] == QUEUE_ME) for job in running + pending)
    assert any(job["expected_nodes"] for job in pending)
    assert any(not job["expected_nodes"] and job["start"] for job in pending)
    assert any("_" in job["id"] for job in running + pending)  # array tasks
    # the first job spans two cells: more hosts than one cell (180)
    assert running[0]["node_count"] > 180


def test_running_jobs_sit_on_hosts_of_the_fabric_and_never_share_one() -> None:
    data = gather(synth("cells23"))
    hosts = [host for job in data["running"] for host in expand_hostlist(job["nodes"])]

    assert len(hosts) == len(set(hosts))
    assert data["counts"]["nodes_busy"] == len(hosts)
    assert all(host.startswith("node") and len(host) == 8 for host in hosts)
    assert all(len(expand_hostlist(job["nodes"])) == job["node_count"] for job in data["running"])


def test_a_site_that_hides_jobs_says_own() -> None:
    data = gather(synth("lab4", PRIVATE_CONFIG))

    assert data["visibility"] == "own"


def test_an_unreadable_config_says_unknown() -> None:
    runner = Recorder(squeue_text(SHAPES["lab4"]), config=failing(CONFIG_CMD))
    unlisted = Recorder(squeue_text(SHAPES["lab4"]), config="SlurmUser = slurm\n")

    assert gather(runner)["visibility"] == "unknown"
    assert gather(unlisted)["visibility"] == "unknown"


def test_mine_asks_squeue_for_the_user_and_skips_the_config_call() -> None:
    text = squeue_text(SHAPES["lab4"])
    runner = Recorder(text, mine=text)
    data = gather(runner, mine=True)

    assert data["visibility"] == "mine"
    assert runner.calls == [SQUEUE_MINE_CMD]


def test_the_user_defaults_to_the_login_user(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(contract, "_login_user", lambda: QUEUE_ME)
    runner = synth("lab4")
    data = contract.gather_jobs(runner=runner, now=lambda: FIXED_NOW)

    assert data["user"] == QUEUE_ME


def test_the_login_name_comes_from_the_password_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(contract.pwd, "getpwuid", lambda uid: SimpleNamespace(pw_name="from_pwd"))
    monkeypatch.setattr("getpass.getuser", lambda: "from_env")

    assert contract._login_user() == "from_pwd"


def test_the_login_name_falls_back_to_getpass_then_to_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def no_entry(uid: int) -> None:
        raise KeyError(uid)

    monkeypatch.setattr(contract.pwd, "getpwuid", no_entry)
    monkeypatch.setattr("getpass.getuser", lambda: "from_env")
    assert contract._login_user() == "from_env"

    def no_name() -> str:
        raise OSError("no user")

    monkeypatch.setattr("getpass.getuser", no_name)
    assert contract._login_user() == ""


def test_mine_without_a_login_name_is_unavailable_and_runs_no_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(contract, "_login_user", lambda: "")
    runner = synth("lab4")
    data = contract.gather_jobs(runner=runner, mine=True, now=lambda: FIXED_NOW)

    assert data == {
        "schema": 2,
        "available": False,
        "note": "cannot determine the login name",
    }
    assert runner.calls == []


@pytest.mark.parametrize("failure", [FileNotFoundError("squeue"), failing(SQUEUE_CMD)])
def test_a_missing_or_failing_squeue_is_unavailable_not_a_crash(failure: Exception) -> None:
    runner = Recorder(failure)
    data = gather(runner)

    assert data == {
        "schema": 2,
        "available": False,
        "note": "squeue is unavailable or failed.",
    }
    assert runner.calls == [SQUEUE_CMD]


def test_an_empty_queue_is_available_and_empty() -> None:
    data = gather(Recorder(""))

    assert "available" not in data
    assert data["running"] == [] and data["pending"] == []
    assert data["counts"] == {"running": 0, "pending": 0, "nodes_busy": 0}
    assert data["visibility"] == "all"


def test_a_line_with_the_wrong_field_count_is_skipped_and_counted() -> None:
    text = squeue_text(SHAPES["lab4"]) + "1000099|alice|a|b|RUNNING|1|lab01\n"
    data = gather(Recorder(text))

    assert data["skipped"] == 1


def test_a_local_preset_has_no_queue_and_runs_no_command() -> None:
    runner = synth("lab4")
    with patch(LOADER, return_value=_loaded(lab_preset())):
        data = gather(runner, preset="lab")

    assert data == {"schema": 2, "available": False, "note": "local cluster: no queue"}
    assert runner.calls == []


def test_a_slurm_preset_still_asks_slurm() -> None:
    runner = synth("dfly")
    with patch(LOADER, return_value=_loaded(preset_for(SHAPES["dfly"]), "dfly")):
        data = gather(runner, preset="dfly")

    assert data["counts"]["running"] > 0
    assert runner.calls == [SQUEUE_CMD, CONFIG_CMD]


def test_an_unknown_preset_is_an_error_answer() -> None:
    runner = synth("lab4")
    data = gather(runner, preset="no-such-preset")

    assert data["schema"] == 2
    assert "no-such-preset" in data["error"]
    assert runner.calls == []


def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def _slurm_from(monkeypatch: pytest.MonkeyPatch, runner: Recorder) -> None:
    monkeypatch.setattr(slurm, "_default_runner", runner)
    monkeypatch.setattr(contract, "_login_user", lambda: QUEUE_ME)


def test_the_cli_prints_compact_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, synth("cells23"))
    _crab(monkeypatch, "jobs", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    assert '": ' not in out
    data = json.loads(out)
    assert data["queue_version"] == 1
    assert data["user"] == QUEUE_ME
    assert data["counts"]["running"] > 100


def test_the_cli_mine_flag_reaches_squeue(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    text = squeue_text(SHAPES["lab4"])
    runner = Recorder(text, mine=text)
    _slurm_from(monkeypatch, runner)
    _crab(monkeypatch, "jobs", "--mine", "--json")

    assert json.loads(capsys.readouterr().out)["visibility"] == "mine"
    assert runner.calls == [SQUEUE_MINE_CMD]


def test_the_cli_prints_a_short_table_with_a_more_line(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = synth("cells23")
    _slurm_from(monkeypatch, runner)
    _crab(monkeypatch, "jobs")

    lines = capsys.readouterr().out.splitlines()
    data = gather(synth("cells23"))
    total = data["counts"]["running"] + data["counts"]["pending"]
    assert not lines[0].lstrip().startswith("{")
    assert f"running: {data['counts']['running']}" in lines[0]
    assert f"pending: {data['counts']['pending']}" in lines[0]
    assert lines[-1] == f"{total - 40} more"
    rows = [line for line in lines[:-1] if line.split() and line.split()[0][0].isdigit()]
    assert len(rows) == 40
    first = data["running"][0]
    assert first["id"] in rows[0] and first["user"] in rows[0] and first["name"] in rows[0]
    assert first["left"] in rows[0]


def test_the_cli_table_of_a_short_queue_has_no_more_line(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, synth("lab4"))
    _crab(monkeypatch, "jobs")

    out = capsys.readouterr().out
    assert "more" not in out
    assert "running:" in out


def test_the_cli_table_says_when_only_your_own_jobs_are_visible(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, synth("lab4", PRIVATE_CONFIG))
    _crab(monkeypatch, "jobs")

    assert "own jobs only" in capsys.readouterr().out


def test_the_cli_says_when_squeue_is_unavailable(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, Recorder(FileNotFoundError("squeue")))
    _crab(monkeypatch, "jobs")

    assert "queue unavailable: squeue is unavailable or failed." in capsys.readouterr().out


def test_the_cli_fails_on_an_unknown_preset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "jobs", "-p", "no-such-preset", "--json")

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert "no-such-preset" in json.loads(captured.out)["error"]
    assert "no-such-preset" in captured.err


def fixture_payloads() -> dict[str, dict[str, Any]]:
    """The committed queue fixtures as fresh `gather_jobs` output on the synthetic text."""
    lab = from_preset(
        {"scheduler": "local", "hosts": [f"lab{i:02d}:32" for i in range(1, 5)]}, "lab"
    )
    with patch(LOADER, return_value={"settings": lab}):
        lab_queue = gather(synth("lab4"), preset="lab")
    payloads = {"lab4.queue": lab_queue, "cells23.queue": gather(synth("cells23"))}
    shape = SHAPES["dfly"]
    with patch(LOADER, return_value=_loaded(preset_for(shape), "dfly")):
        payloads["dfly.queue"] = gather(synth("dfly"), preset="dfly")
    return payloads


@pytest.mark.parametrize("name", ["lab4.queue", "cells23.queue", "dfly.queue"])
def test_the_committed_fixtures_match_fresh_output(name: str) -> None:
    fresh = fixture_payloads()[name]
    path = FIXTURES / f"{name}.json"
    if os.environ.get("CRAB_UPDATE_FIXTURES") == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == fresh


def test_the_cells23_fixture_names_hosts_of_the_cells23_fabric() -> None:
    queue = json.loads((FIXTURES / "cells23.queue.json").read_text(encoding="utf-8"))
    fabric = json.loads((FIXTURES / "cells23.json").read_text(encoding="utf-8"))
    known = set(expand_hostlist(fabric["fabric"]["hosts"]))
    used = {host for job in queue["running"] for host in expand_hostlist(job["nodes"])}
    expected = {
        host
        for job in queue["pending"]
        if job["expected_nodes"]
        for host in expand_hostlist(job["expected_nodes"])
    }

    assert used and used <= known
    assert expected <= known


def test_the_config_is_read_once_an_hour_not_on_every_poll(tmp_path: Path) -> None:
    calls: list[list[str]] = []

    def run(cmd: list[str]) -> str:
        calls.append(cmd)
        return "PrivateData             = jobs\n" if cmd[0] == "scontrol" else ""

    answers = [contract.gather_jobs(runner=run, user="alice", data_dir=tmp_path) for _ in range(3)]

    assert [answer["visibility"] for answer in answers] == ["own", "own", "own"]
    assert [cmd[0] for cmd in calls] == ["squeue", "scontrol", "squeue", "squeue"]


def test_an_old_or_damaged_config_cache_is_read_again(tmp_path: Path) -> None:
    def run(cmd: list[str]) -> str:
        return "PrivateData = none\n" if cmd[0] == "scontrol" else ""

    cache = tmp_path / "slurm_config.json"
    for stale in (
        "not json",
        '{"host": "elsewhere", "read_at": 1e12, "lines": "PrivateData=jobs"}',
    ):
        cache.write_text(stale, encoding="utf-8")

        answer = contract.gather_jobs(runner=run, user="alice", data_dir=tmp_path)

        assert answer["visibility"] == "all"
