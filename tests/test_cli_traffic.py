"""`crab traffic [-p PRESET] [--interval S] [--json]` and its hidden `--sample` mode.

`gather_traffic` runs through a real `SlurmScheduler` with recording runners (a real `srun` is
never called) and the patched preset loader; the CLI is run in-process like
`tests/test_cli_jobs.py`. `--sample` reads a sysfs tree built under `tmp_path`. The JSON fixture
`cells23.traffic.json` under `src/crab/webui/tests/fixtures/fabric/` is compared with fresh
output; `CRAB_UPDATE_FIXTURES=1` rewrites it. The preset key `fabric_counters` is tested at the
end.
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
from unittest.mock import patch

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.traffic import sample_argv, total_timeout_s
from crab.core.execution.nic_counters import NicReading
from crab.core.execution.scheduler import slurm
from crab.core.execution.settings import ExecutionSettings, from_preset
from fabric_synth import QUEUE_FORMAT, QUEUE_ME, SHAPES, squeue_text

LOADER = "crab.cli.orchestrator.load_environment_config"
FIXTURES = Path(__file__).resolve().parent.parent / "src/crab/webui/tests/fixtures/fabric"
FIXED_NOW = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
SQUEUE_CMD = ["squeue", "-h", "-t", "R,PD", "-o", "%A|" + QUEUE_FORMAT, "-u", QUEUE_ME]
GB = 1_250_000_000  # bytes per second at 10 Gb/s


def queue_line(job: str, nodes: str, count: int, state: str = "RUNNING") -> str:
    return f"{job}|{QUEUE_ME}|name|{state}|{count}|{nodes}|1:00|1:00:00|59:00|None|N/A|N/A|gpu|N/A"


class Squeue:
    """A Slurm runner that answers the one `squeue -u` call and records every call.

    `text` has the queue format; the answer puts each job's own id in front, as `%A|` does
    (these jobs are no array tasks, so `%A` equals `%i`).
    """

    def __init__(self, text: str | Exception) -> None:
        self.text = text
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        if cmd != SQUEUE_CMD:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(self.text, Exception):
            raise self.text
        return "\n".join(f"{line.split('|')[0]}|{line}" for line in self.text.splitlines())


class Srun:
    """A timed runner that answers each job's `srun` step from a function of its job and hosts."""

    def __init__(self, answers: dict[str, str | Exception]) -> None:
        self.answers = answers
        self.calls: list[tuple[list[str], float]] = []
        self._lock = threading.Lock()

    def __call__(self, cmd: list[str], timeout: float) -> str:
        with self._lock:
            self.calls.append((cmd, timeout))
        answer = self.answers[cmd[cmd.index("--jobid") + 1]]
        if isinstance(answer, Exception):
            raise answer
        return answer


def sample_text(
    host: str, gbps_out: int, wait: int = 0, nics: tuple[str, ...] = ("mlx5_0:1",)
) -> str:
    """The line `crab traffic --sample` prints on `host`: `gbps_out` Gb/s over a 1 s interval."""
    first = [NicReading(n, "infiniband", "InfiniBand", 0, 0, 0, False, None) for n in nics]
    second = [
        NicReading(n, "infiniband", "InfiniBand", GB * gbps_out // 10, GB // 10, wait, False, None)
        for n in nics
    ]
    return json.dumps(
        {
            "host": host,
            "interval_s": 2.0,
            "elapsed_s": 1.0,
            "first": [r.to_json() for r in first],
            "second": [r.to_json() for r in second],
        }
    )


def gather(runner: Squeue, srun: Srun | None, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("user", QUEUE_ME)
    kwargs.setdefault("now", lambda: FIXED_NOW)
    return contract.gather_traffic(runner=runner, timed_runner=srun, **kwargs)


def _loaded(preset: dict[str, Any], name: str = "lab") -> dict[str, ExecutionSettings]:
    return {"settings": from_preset(preset, name)}


# --------------------------------------------------------------------------- #
# gather_traffic on Slurm
# --------------------------------------------------------------------------- #
def test_two_jobs_make_two_overlap_steps_and_a_row_per_host() -> None:
    runner = Squeue(
        "\n".join(
            [
                queue_line("7001", "node[0001-0002]", 2),
                queue_line("7002", "node0009", 1),
                queue_line("7003", "", 4, state="PENDING"),
            ]
        )
    )
    srun = Srun(
        {
            "7001": sample_text("node0001", 10, wait=500) + "\n" + sample_text("node0002", 5),
            "7002": sample_text("node0009", 2),
        }
    )

    data = gather(runner, srun)

    assert data["schema"] == contract.CONTRACT_SCHEMA == 2
    assert data["traffic_version"] == 1
    assert data["generated_at"] == "2026-01-01T00:00:00Z"
    assert data["interval_s"] == 2.0
    assert data["measured"] is True
    assert runner.calls == [SQUEUE_CMD]
    argv = sample_argv(2.0)
    step = ["srun", "--overlap", "--time=1", "--kill-on-bad-exit=1"]
    expected = [
        [*step, "--jobid", "7001", "--ntasks-per-node=1", "-N", "2", *argv],
        [*step, "--jobid", "7002", "--ntasks-per-node=1", "-N", "1", *argv],
    ]
    assert sorted(cmd for cmd, _ in srun.calls) == expected
    assert {timeout for _, timeout in srun.calls} == {32.0}
    assert sorted(data["hosts"]) == ["node0001", "node0002", "node0009"]
    node1 = data["hosts"]["node0001"]
    assert node1["job"] == "7001"
    (nic,) = node1["nics"]
    assert nic["gbps_out"] == pytest.approx(10.0)
    assert nic["gbps_in"] == pytest.approx(1.0)
    assert nic["xmit_wait_per_s"] == 500
    assert data["hosts"]["node0002"]["nics"][0]["gbps_out"] == pytest.approx(5.0)
    assert data["links"] == [] and data["links_source"] is None
    assert data["failed"] == [] and data["skipped_jobs"] == 0 and data["notes"] == []


def test_an_array_task_runs_its_step_by_unique_id_and_a_het_job_is_noted() -> None:
    lines = [
        queue_line("7_3", "node0001", 1),
        queue_line("123+0", "node0002", 1),
        queue_line("123+1", "node0003", 1),
    ]
    uniques = ("7103", "123", "124")
    text = "\n".join(f"{unique}|{line}" for unique, line in zip(uniques, lines, strict=True))

    def squeue(cmd: list[str]) -> str:
        assert cmd == SQUEUE_CMD
        return text

    srun = Srun({"7103": sample_text("node0001", 4)})

    data = contract.gather_traffic(
        runner=squeue, timed_runner=srun, user=QUEUE_ME, now=lambda: FIXED_NOW
    )

    assert [cmd[cmd.index("--jobid") + 1] for cmd, _ in srun.calls] == ["7103"]
    assert sorted(data["hosts"]) == ["node0001"]
    assert data["hosts"]["node0001"]["job"] == "7103"
    assert data["failed"] == []
    assert data["notes"] == ["Heterogeneous jobs are not sampled (2 skipped)."]


def test_without_a_running_job_nothing_is_measured_and_no_srun_runs() -> None:
    runner = Squeue(queue_line("7003", "", 4, state="PENDING"))
    srun = Srun({})

    data = gather(runner, srun)

    assert data["measured"] is False
    assert data["hosts"] == {}
    assert any("no running job of yours" in note for note in data["notes"])
    assert srun.calls == []


def test_an_empty_queue_is_the_same_as_no_running_job() -> None:
    data = gather(Squeue(""), Srun({}))

    assert data["measured"] is False
    assert any("no running job of yours" in note for note in data["notes"])


def test_a_failing_squeue_says_so_and_still_answers() -> None:
    runner = Squeue(subprocess.CalledProcessError(1, ["squeue"]))

    data = gather(runner, Srun({}))

    assert data["measured"] is False
    assert any("squeue is unavailable" in note for note in data["notes"])


def test_a_job_whose_step_fails_is_listed_under_failed_and_the_others_stay() -> None:
    runner = Squeue(
        queue_line("7001", "node[0001-0002]", 2) + "\n" + queue_line("7002", "node0009", 1)
    )
    srun = Srun(
        {
            "7001": subprocess.TimeoutExpired(["srun"], 32.0),
            "7002": sample_text("node0009", 2),
        }
    )

    data = gather(runner, srun)

    assert data["measured"] is True
    assert sorted(data["hosts"]) == ["node0009"]
    assert [(f["host"], f["job"]) for f in data["failed"]] == [
        ("node0001", "7001"),
        ("node0002", "7001"),
    ]
    assert "did not answer in 32 s" in data["failed"][0]["reason"]


def test_only_sixteen_jobs_are_sampled_and_the_rest_counted() -> None:
    lines = [queue_line(str(7000 + n), f"node{n:04d}", 1) for n in range(1, 19)]
    runner = Squeue("\n".join(lines))
    srun = Srun({str(7000 + n): sample_text(f"node{n:04d}", 1) for n in range(1, 19)})

    data = gather(runner, srun)

    assert len(srun.calls) == 16
    assert data["skipped_jobs"] == 2


def test_the_interval_reaches_the_node_command_and_the_step_timeout() -> None:
    runner = Squeue(queue_line("7001", "node0001", 1))
    srun = Srun({"7001": sample_text("node0001", 1)})

    data = gather(runner, srun, interval_s=5.0)

    ((cmd, timeout),) = srun.calls
    assert cmd[-2:] == ["--interval", "5"]
    assert timeout == 35.0
    assert data["interval_s"] == 5.0


def test_the_squeue_call_uses_dash_u_with_the_user_and_never_dash_dash_me() -> None:
    runner = Squeue("")

    gather(runner, Srun({}), user=QUEUE_ME)

    assert "--me" not in runner.calls[0]
    assert runner.calls[0][-2:] == ["-u", QUEUE_ME]


def test_the_user_defaults_to_the_login_user(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(contract, "_login_user", lambda: QUEUE_ME)
    runner = Squeue("")

    data = contract.gather_traffic(runner=runner, now=lambda: FIXED_NOW)

    assert data["measured"] is False
    assert runner.calls == [SQUEUE_CMD]


def test_an_unknown_login_name_is_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(contract, "_login_user", lambda: "")

    data = contract.gather_traffic(runner=Squeue(""), now=lambda: FIXED_NOW)

    assert data["available"] is False
    assert "login name" in data["note"]


def test_the_web_timeout_bound_covers_sixteen_jobs() -> None:
    assert total_timeout_s(2.0) == 128.0


# --------------------------------------------------------------------------- #
# presets: local, unknown, and the admin file
# --------------------------------------------------------------------------- #
def test_a_local_preset_has_no_jobs_to_measure_and_runs_no_command() -> None:
    lab = from_preset({"scheduler": "local", "hosts": ["lab01:8"]}, "lab")
    runner = Squeue(AssertionError("no command may run"))

    with patch(LOADER, return_value={"settings": lab}):
        data = gather(runner, None, preset="lab")

    assert data["available"] is False
    assert "local" in data["note"]
    assert runner.calls == []


def test_an_unknown_preset_is_an_error_answer() -> None:
    data = contract.gather_traffic(preset="no-such-preset", user=QUEUE_ME)

    assert data["schema"] == 2
    assert "no-such-preset" in data["error"]


def admin_preset(path: Path) -> dict[str, ExecutionSettings]:
    return _loaded({"scheduler": "slurm", "fabric_counters": str(path)})


def write_admin(path: Path, minutes_ago: float, links: list[dict[str, Any]]) -> None:
    generated = (FIXED_NOW - timedelta(minutes=minutes_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")
    path.write_text(json.dumps({"generated_at": generated, "links": links}))


def test_the_admin_file_is_passed_through_even_with_no_job(tmp_path: Path) -> None:
    path = tmp_path / "links.json"
    write_admin(path, 1, [{"a": "sw0001", "b": "cell001", "load": 0.4, "xmit_wait": 9}])

    with patch(LOADER, return_value=admin_preset(path)):
        data = gather(Squeue(""), Srun({}), preset="lab")

    assert data["measured"] is False
    assert data["links"] == [{"a": "sw0001", "b": "cell001", "load": 0.4, "xmit_wait": 9}]
    assert data["links_source"] == "admin-file"
    assert data["links_stale"] is False
    assert data["links_generated_at"] == "2025-12-31T23:59:00Z"


def test_an_old_admin_file_is_stale(tmp_path: Path) -> None:
    path = tmp_path / "links.json"
    write_admin(path, 30, [{"a": "g1", "b": "g2", "load": 0.1}])

    with patch(LOADER, return_value=admin_preset(path)):
        data = gather(Squeue(""), Srun({}), preset="lab")

    assert data["links_stale"] is True
    assert len(data["links"]) == 1


def test_a_missing_admin_file_is_a_note(tmp_path: Path) -> None:
    with patch(LOADER, return_value=admin_preset(tmp_path / "gone.json")):
        data = gather(Squeue(""), Srun({}), preset="lab")

    assert data["links"] == [] and data["links_source"] is None
    assert any("cannot be read" in note for note in data["notes"])


def test_a_preset_without_fabric_counters_reads_no_file() -> None:
    with patch(LOADER, return_value=_loaded({"scheduler": "slurm"})):
        data = gather(Squeue(""), Srun({}), preset="lab")

    assert data["links_source"] is None
    assert data["links"] == []


# --------------------------------------------------------------------------- #
# the preset key
# --------------------------------------------------------------------------- #
def test_fabric_counters_is_a_path_string() -> None:
    settings = from_preset(
        {"scheduler": "slurm", "fabric_counters": " /srv/fabric/links.json "}, "p"
    )

    assert settings.fabric_counters == "/srv/fabric/links.json"
    assert from_preset({"scheduler": "slurm"}, "p").fabric_counters is None


@pytest.mark.parametrize("value", ["", "  ", 3, None, ["/x"], True])
def test_a_bad_fabric_counters_names_the_key(value: Any) -> None:
    with pytest.raises(ValueError) as error:
        from_preset({"scheduler": "slurm", "fabric_counters": value}, "p")

    assert str(error.value).startswith("preset 'p': fabric_counters:")


def test_a_local_preset_may_name_the_file_too() -> None:
    preset = {"scheduler": "local", "hosts": ["lab01:8"], "fabric_counters": "~/links.json"}

    assert from_preset(preset, "p").fabric_counters == "~/links.json"


# --------------------------------------------------------------------------- #
# the CLI
# --------------------------------------------------------------------------- #
def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def _slurm_from(monkeypatch: pytest.MonkeyPatch, runner: Squeue, srun: Srun) -> None:
    monkeypatch.setattr(slurm, "_default_runner", runner)
    monkeypatch.setattr(slurm, "_default_timed_runner", srun)
    monkeypatch.setattr(contract, "_login_user", lambda: QUEUE_ME)


def _one_job() -> tuple[Squeue, Srun]:
    return (
        Squeue(queue_line("7001", "node0001", 1)),
        Srun({"7001": sample_text("node0001", 10, wait=40)}),
    )


def test_the_cli_prints_compact_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, *_one_job())
    _crab(monkeypatch, "traffic", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    assert '": ' not in out
    data = json.loads(out)
    assert data["traffic_version"] == 1
    assert data["measured"] is True


def test_the_cli_interval_reaches_the_node_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner, srun = _one_job()
    _slurm_from(monkeypatch, runner, srun)
    _crab(monkeypatch, "traffic", "--json", "--interval", "0.5")

    assert json.loads(capsys.readouterr().out)["interval_s"] == 0.5
    assert srun.calls[0][0][-2:] == ["--interval", "0.5"]


@pytest.mark.parametrize("value", ["0", "0.01", "61", "-3", "nan", "inf", "soon"])
def test_the_cli_refuses_a_bad_interval(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], value: str
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "traffic", "--interval", value)

    assert exit_info.value.code == 2
    assert "invalid interval" in capsys.readouterr().err


def test_the_cli_table_shows_one_row_per_host_and_nic(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, *_one_job())
    _crab(monkeypatch, "traffic")

    out = capsys.readouterr().out
    assert "measured 1 nodes over 2 s" in out
    row = next(line for line in out.splitlines() if line.startswith("node0001"))
    assert row.split() == ["node0001", "mlx5_0:1", "10", "1", "40"]


def test_the_cli_says_when_there_is_no_running_job(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _slurm_from(monkeypatch, Squeue(""), Srun({}))
    _crab(monkeypatch, "traffic")

    out = capsys.readouterr().out
    assert "nothing measured" in out
    assert "no running job of yours" in out


def test_the_cli_says_when_a_local_preset_has_no_traffic(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    lab = from_preset({"scheduler": "local", "hosts": ["lab01:8"]}, "lab")
    _slurm_from(monkeypatch, Squeue(""), Srun({}))
    with patch(LOADER, return_value={"settings": lab}):
        _crab(monkeypatch, "traffic", "-p", "lab")

    assert "traffic unavailable: local cluster" in capsys.readouterr().out


def test_the_cli_fails_on_an_unknown_preset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "traffic", "-p", "no-such-preset", "--json")

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert "no-such-preset" in json.loads(captured.out)["error"]
    assert "no-such-preset" in captured.err


def ib_port(sysfs: Path, xmit: int) -> None:
    counters = sysfs / "class" / "infiniband" / "mlx5_0" / "ports" / "1" / "counters"
    counters.mkdir(parents=True, exist_ok=True)
    (counters / "port_xmit_data").write_text(f"{xmit}\n")
    (counters / "port_rcv_data").write_text("0\n")
    (counters / "port_xmit_wait").write_text("0\n")


def test_sample_mode_prints_one_json_line_with_both_readings(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ib_port(tmp_path, 100)
    monkeypatch.setenv("SLURMD_NODENAME", "node0042")
    # The counters move while the sample sleeps.
    monkeypatch.setattr("time.sleep", lambda seconds: ib_port(tmp_path, 300))

    _crab(monkeypatch, "traffic", "--sample", "--interval", "0.2", "--sysfs", str(tmp_path))

    out = capsys.readouterr().out
    assert out.count("\n") == 1
    sample = json.loads(out)
    assert sample["host"] == "node0042"
    assert sample["interval_s"] == 0.2
    assert sample["elapsed_s"] >= 0
    assert sample["first"][0]["name"] == "mlx5_0:1"
    assert sample["first"][0]["xmit_bytes"] == 400
    assert sample["second"][0]["xmit_bytes"] == 1200


def test_sample_mode_runs_no_slurm_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    monkeypatch.setattr(slurm, "_default_runner", Squeue(AssertionError("no squeue")))
    monkeypatch.setattr("time.sleep", lambda seconds: None)

    _crab(monkeypatch, "traffic", "--sample", "--sysfs", str(tmp_path))

    assert json.loads(capsys.readouterr().out)["first"] == []


def test_sample_is_hidden_from_the_help(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        _crab(monkeypatch, "traffic", "--help")

    out = capsys.readouterr().out
    assert "--interval" in out
    assert "--sample" not in out


# --------------------------------------------------------------------------- #
# the fixture
# --------------------------------------------------------------------------- #
_FIXTURE_JOBS = ("1000010", "1000261", "1000022")  # alice's jobs in cells23.queue.json
_FIXTURE_LINKS = [
    {"a": "sw0029", "b": "cell001", "load": 0.35, "xmit_wait": 120},
    {"a": "cell001", "b": "top", "load": 0.62, "xmit_wait": 880},
    {"a": "cell002", "b": "top", "load": 0.08, "xmit_wait": None},
    {"a": "cell023", "b": "top", "load": 0.91, "xmit_wait": 15400},
]


def _fixture_traffic(tmp_path: Path) -> dict[str, Any]:
    """`gather_traffic` on three of alice's jobs of the cells23 queue, one of them failing."""
    lines = [
        line
        for line in squeue_text(SHAPES["cells23"]).splitlines()
        if line.split("|")[0] in _FIXTURE_JOBS
    ]
    jobs = {line.split("|")[0]: expand_hostlist(line.split("|")[5]) for line in lines}
    answers: dict[str, str | Exception] = {}
    for job_id, hosts in jobs.items():
        if job_id == "1000022":
            answers[job_id] = subprocess.TimeoutExpired(["srun"], 32.0)
            continue
        answers[job_id] = "\n".join(
            sample_text(
                host,
                gbps_out=(index * 7 + len(host)) % 11 + 1,
                wait=(index * 331) % 900,
                nics=("mlx5_0:1", "mlx5_1:1"),
            )
            for index, host in enumerate(hosts)
        )
    path = tmp_path / "links.json"
    write_admin(path, 1, _FIXTURE_LINKS)
    with patch(LOADER, return_value=admin_preset(path)):
        return gather(Squeue("\n".join(lines)), Srun(answers), preset="cells23")


def test_the_committed_fixture_matches_fresh_output(tmp_path: Path) -> None:
    fresh = _fixture_traffic(tmp_path)
    path = FIXTURES / "cells23.traffic.json"
    if os.environ.get("CRAB_UPDATE_FIXTURES") == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == fresh


def test_the_cells23_fixture_names_hosts_of_the_cells23_queue_jobs_of_alice() -> None:
    traffic = json.loads((FIXTURES / "cells23.traffic.json").read_text(encoding="utf-8"))
    queue = json.loads((FIXTURES / "cells23.queue.json").read_text(encoding="utf-8"))
    mine = {
        host for job in queue["running"] if job["mine"] for host in expand_hostlist(job["nodes"])
    }

    named = set(traffic["hosts"]) | {entry["host"] for entry in traffic["failed"]}

    assert named and named <= mine
    assert traffic["failed"], "the fixture keeps one failing job for the UI to show"
    assert traffic["measured"] is True
    assert traffic["links_source"] == "admin-file"
