"""The worker's free measurement of unmeasured hardware kinds (`core.execution.measure`)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from crab.core.allocation.node_detail import load_probes, save_probe
from crab.core.execution import measure
from crab.core.execution.measure import gpus_held, measure_in_job, measure_job_nodes

SINFO = (
    "node0001|cpu|(null)|64|256000|batch*|allocated\n"
    "node0002|cpu|(null)|64|256000|batch*|allocated\n"
    "node0003|gpu|gpu:4|128|512000|batch*|allocated\n"
)
NODES = ["node0001", "node0002", "node0003"]
GPU = {"vendor": "nvidia"}


def answer(node: dict[str, Any]) -> str:
    return json.dumps({"node": node, "topology": {}, "warnings": []})


class Scheduler:
    def __init__(self, probes: dict[str, str | Exception], sinfo: str | None = SINFO) -> None:
        self.probes, self.sinfo = probes, sinfo
        self.calls: list[tuple[str, str, list[str], float]] = []

    def node_lines(self, hosts: Any, timeout: float) -> str | None:
        return self.sinfo

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str:
        self.calls.append((job, host, argv, timeout))
        result = self.probes[host]
        if isinstance(result, Exception):
            raise result
        return result


class Log:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def info(self, line: str) -> None:
        self.lines.append(line)

    warning = info


def test_one_node_per_unmeasured_kind_is_probed_and_saved(tmp_path: Path) -> None:
    scheduler = Scheduler(
        {
            "node0001": answer({"hostname": "node0001", "gpus": []}),
            "node0003": answer({"hostname": "node0003", "gpus": [GPU], "gpu_info": [{}]}),
        }
    )
    line = measure_job_nodes(NODES, "7", scheduler, tmp_path, 4)
    assert line == "Node probe: saved the hardware of node0001, node0003 for the dashboard"
    assert [(job, host) for job, host, _, _ in scheduler.calls] == [
        ("7", "node0001"),
        ("7", "node0003"),
    ]
    _, _, argv, timeout = scheduler.calls[0]
    assert argv[:4] == ["timeout", "-k", "2", str(measure.STEP_S)]
    assert argv[-2:] == ["probe", "--json"] and timeout > measure.STEP_S
    keys = {entry.host: entry.profile_key for entry in load_probes(tmp_path)}
    assert keys == {"node0001": "64|256000|(null)|cpu", "node0003": "128|512000|gpu:4|gpu"}


def test_a_job_without_the_gpus_leaves_gpu_kinds_alone(tmp_path: Path) -> None:
    scheduler = Scheduler({"node0001": answer({"hostname": "node0001", "gpus": []})})
    measure_job_nodes(NODES, "7", scheduler, tmp_path, 1)
    assert [host for _, host, _, _ in scheduler.calls] == ["node0001"]
    assert gpus_held({"SLURM_GPUS_ON_NODE": "4"}) == 4
    assert gpus_held({"SLURM_JOB_GPUS": "0,1"}) == 2
    assert gpus_held({}) == 0


def test_measured_kinds_run_nothing_and_log_nothing(tmp_path: Path) -> None:
    for host, key in (("node0009", "64|256000|(null)|cpu"), ("node0008", "128|512000|gpu:4|gpu")):
        save_probe(tmp_path, host, {"node": {}}, "2026-03-01T10:00:00Z", key)
    scheduler = Scheduler({})
    assert measure_job_nodes(NODES, "7", scheduler, tmp_path, 4) is None
    assert scheduler.calls == []


def test_failures_are_named_and_save_nothing(tmp_path: Path) -> None:
    scheduler = Scheduler(
        {
            "node0001": subprocess.TimeoutExpired("srun", 25),
            # Two GPUs on the node, the job was given one.
            "node0003": answer({"hostname": "node0003", "gpus": [GPU, GPU], "gpu_info": [{}]}),
        }
    )
    line = measure_job_nodes(NODES, "7", scheduler, tmp_path, 4)
    assert line == (
        "Node probe: not measured: node0001 (the probe failed or took more than 20 s), "
        "node0003 (this job does not see all of its GPUs)"
    )
    assert load_probes(tmp_path) == []


def test_no_probe_starts_after_the_budget(tmp_path: Path) -> None:
    times = iter([0.0, 1.0, 100.0])
    scheduler = Scheduler({"node0001": "not json"})
    line = measure_job_nodes(NODES, "7", scheduler, tmp_path, 4, clock=lambda: next(times))
    assert line is not None and "node0003 (no time left)" in line
    assert [host for _, host, _, _ in scheduler.calls] == ["node0001"]


def test_an_unreadable_sinfo_measures_nothing(tmp_path: Path) -> None:
    assert measure_job_nodes(NODES, "7", Scheduler({}, None), tmp_path, 4) is None


def test_the_worker_call_is_off_outside_slurm_and_with_the_key_false(tmp_path: Path) -> None:
    scheduler, log = Scheduler({}), Log()
    measure_in_job({}, NODES, scheduler, tmp_path, {}, log)  # type: ignore[arg-type]
    measure_in_job(
        {"measure_nodes": False},
        NODES,
        scheduler,
        tmp_path,
        {"SLURM_JOB_ID": "7"},
        log,  # type: ignore[arg-type]
    )
    assert scheduler.calls == [] and log.lines == []


def test_the_worker_call_never_raises(tmp_path: Path) -> None:
    log = Log()
    scheduler = Scheduler({"node0001": KeyError("boom")})
    measure_in_job({}, NODES, scheduler, tmp_path, {"SLURM_JOB_ID": "7"}, log)  # type: ignore[arg-type]
    assert len(log.lines) == 1 and log.lines[0].startswith("Node probe skipped")
