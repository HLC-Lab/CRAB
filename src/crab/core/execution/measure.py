"""Measures the hardware a job runs on that no saved probe describes yet (ADR-054).

Before the first app of a Slurm job starts, one node of each unmeasured hardware kind runs
`crab probe --json` as a step of the job; the answer goes to the probe cache the dashboard reads.
It costs a run a few seconds once per kind and never fails it.
"""

from __future__ import annotations

import subprocess
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from crab.core.allocation.node_detail import PROBE_ARGV, load_probes, parse_probe, save_probe
from crab.core.allocation.node_kinds import kinds_from_sinfo, measurement_for
from crab.core.config_checks import parse_bool
from crab.log import CrabLogger

# `global_options.measure_nodes: false` turns the measurement off.
MEASURE_KEY = "measure_nodes"
# One probe's limit, enforced on the node by `timeout`, so no step outlives it.
STEP_S = 20
# No further probe starts after this many seconds.
BUDGET_S = 30.0
SINFO_S = 5.0


class MeasureScheduler(Protocol):
    """What the measurement needs from the scheduler (`SlurmScheduler` has both)."""

    def node_lines(self, hosts: Sequence[str], timeout: float) -> str | None: ...

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str: ...


def gpus_held(environ: Mapping[str, str]) -> int:
    """The GPUs the job was given on a node, as Slurm tells the batch script; 0 when none."""
    count = environ.get("SLURM_GPUS_ON_NODE", "")
    if count.isdigit():
        return int(count)
    return len([item for item in environ.get("SLURM_JOB_GPUS", "").split(",") if item])


def _sees_every_gpu(node: Mapping[str, Any]) -> bool:
    """Whether `nvidia-smi` described every NVIDIA GPU: a job may be given only some of them."""
    gpus = [g for g in node.get("gpus") or [] if g.get("vendor") == "nvidia"]
    return len(node.get("gpu_info") or []) >= len(gpus)


def _measure(scheduler: MeasureScheduler, job: str, host: str) -> tuple[dict[str, Any] | None, str]:
    """The probe answer of `host`, or None and why not."""
    argv = ["timeout", "-k", "2", str(STEP_S), *PROBE_ARGV]
    try:
        text = scheduler.probe_via_job(job, host, argv, STEP_S + 5)
    except (OSError, subprocess.SubprocessError):
        return None, f"the probe failed or took more than {STEP_S} s"
    probe = parse_probe(text)
    if probe is None:
        return None, "the probe gave no answer"
    if not _sees_every_gpu(probe["node"]):
        return None, "this job does not see all of its GPUs"
    return probe, ""


def measure_job_nodes(
    nodes: Sequence[str],
    job: str,
    scheduler: MeasureScheduler,
    data_root: Path,
    gpus: int,
    clock: Callable[[], float] = time.monotonic,
) -> str | None:
    """Probe one node of each hardware kind among `nodes` with no saved probe.

    A kind with more GPUs than the job's `gpus` per node is left alone: its probe could not
    describe them, and every such job would try again.

    Returns the one line to log, or None when there was nothing to measure.

    Raises:
        OSError, ValueError: the probe cache cannot be written.
    """
    start = clock()
    text = scheduler.node_lines(nodes, SINFO_S)
    probes = load_probes(data_root)
    saved: list[str] = []
    failed: list[str] = []
    for kind in kinds_from_sinfo(text or ""):
        if kind.gpus > gpus or measurement_for(kind, probes) is not None:
            continue
        host = kind.hosts[0]
        if clock() - start >= BUDGET_S:
            failed.append(f"{host} (no time left)")
            continue
        probe, why = _measure(scheduler, job, host)
        if probe is None:
            failed.append(f"{host} ({why})")
            continue
        moment = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        save_probe(data_root, host, probe, moment, kind.key)
        saved.append(host)
    parts = []
    if saved:
        parts.append(f"saved the hardware of {', '.join(saved)} for the dashboard")
    if failed:
        parts.append(f"not measured: {', '.join(failed)}")
    return f"Node probe: {'; '.join(parts)}" if parts else None


def measure_in_job(
    global_opts: Mapping[str, Any],
    nodes: Sequence[str],
    scheduler: MeasureScheduler,
    data_root: Path,
    environ: Mapping[str, str],
    log: CrabLogger,
) -> None:
    """The worker's call: measure inside the running Slurm job, unless the config turns it off.

    Never raises: a picture of the machine is not worth a failed run.
    """
    job = environ.get("SLURM_JOB_ID")
    if not job or not nodes:
        return
    try:
        if not parse_bool(global_opts.get(MEASURE_KEY, True), MEASURE_KEY):
            return
        line = measure_job_nodes(nodes, job, scheduler, data_root, gpus_held(environ))
    except Exception as error:
        log.warning(f"Node probe skipped: {error}")
        return
    if line:
        log.info(line)
