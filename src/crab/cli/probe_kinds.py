"""`crab probe --missing` and `--submit`: which hardware kinds of a cluster were measured, and
one short job per kind that was not (ADR-054).

The answers are printed as JSON for the dashboard (`schema` is `CONTRACT_SCHEMA`); nothing here
prints.
"""

from __future__ import annotations

import os
import shlex
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from crab.cli import contract
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_detail import CachedProbe, load_probes
from crab.core.allocation.node_facts import NodeFactsHidden
from crab.core.allocation.node_kinds import NodeKind, kinds_from_sinfo, measurement_for
from crab.core.allocation.queue import parse_squeue
from crab.core.execution.probe_jobs import (
    MINUTES,
    NAME_PREFIX,
    NoPartition,
    OpenPartitions,
    choose_partition,
    example_node,
    preset_partitions,
    probe_job_options,
)
from crab.core.execution.scheduler.slurm import CommandRunner, SlurmScheduler

_LOCAL_NOTE = "A local preset has no Slurm jobs: run `crab probe --save` on the machine itself."
_HIDDEN_NOTE = (
    "This cluster hides node details from users, so its hardware kinds are not known. "
    "`crab probe --save`, run inside a job, saves the node it runs on."
)


@dataclass(frozen=True)
class _Preset:
    sbatch: tuple[str, ...]
    header: tuple[str, ...]
    local: bool


@dataclass(frozen=True)
class _Cluster:
    """What the three reads said: the kinds, the open partitions and the queued probe jobs."""

    kinds: list[NodeKind]
    open: OpenPartitions | None
    queued: dict[str, str]


def _load_preset(name: str | None, crab_root: Path) -> _Preset:
    """Raises: KeyError, ValueError, OSError from the preset loader."""
    if name is None:
        return _Preset((), (), False)
    from crab.cli.orchestrator import load_environment_config

    config = load_environment_config(name, crab_root)
    return _Preset(
        tuple(str(item) for item in config["sbatch"]),
        tuple(str(item) for item in config["header"]),
        config["settings"].scheduler == "local",
    )


def _open_partitions(text: str | None) -> OpenPartitions | None:
    if text is None:
        return None
    names: set[str] = set()
    nodes: set[str] = set()
    default: str | None = None
    for line in text.splitlines():
        partition, _, hostlist = line.strip().partition("|")
        if not partition:
            continue
        name = partition.rstrip("*")
        names.add(name)
        if partition.endswith("*"):
            default = name
        try:
            nodes.update(expand_hostlist(hostlist))
        except ValueError:
            continue
    return OpenPartitions(frozenset(names), default, frozenset(nodes))


def _queued(scheduler: SlurmScheduler, user: str) -> dict[str, str]:
    """The user's probe jobs in the queue: kind id -> job id."""
    text = scheduler.queue_text(user) if user else None
    if text is None:
        return {}
    queue = parse_squeue(text, user)
    return {
        job.name.removeprefix(NAME_PREFIX): job.id
        for job in (*queue.running, *queue.pending)
        if job.name.startswith(NAME_PREFIX)
    }


def _read_cluster(scheduler: SlurmScheduler, user: str) -> _Cluster | str:
    """The cluster's kinds, or the sentence that says why they cannot be read."""
    try:
        text = scheduler.node_facts_text()
    except NodeFactsHidden:
        return _HIDDEN_NOTE
    kinds = kinds_from_sinfo(text or "")
    if not kinds:
        return "sinfo is unavailable or printed no nodes."
    return _Cluster(
        kinds, _open_partitions(scheduler.partition_nodes_text()), _queued(scheduler, user)
    )


def _kind_json(kind: NodeKind, cluster: _Cluster, probes: Sequence[CachedProbe]) -> dict[str, Any]:
    found = measurement_for(kind, probes)
    node, idle = example_node(kind, cluster.open)
    job = cluster.queued.get(kind.id)
    state = "measured" if found is not None else "queued" if job is not None else "missing"
    return {
        "id": kind.id,
        "key": kind.key,
        "cpus": kind.cpus,
        "memory_mb": kind.memory_mb,
        "gres": kind.gres,
        "gpus": kind.gpus,
        "gpu_type": kind.gpu_type,
        "features": list(kind.features),
        "partitions": list(kind.partitions),
        "nodes": len(kind.hosts),
        "state": state,
        "measured": None
        if found is None
        else {
            "host": found.probe.host,
            "probed_at": found.probe.probed_at,
            "other_features": found.other_features,
        },
        "job": job,
        "example": node,
        "example_idle": idle,
    }


def gather_probe_kinds(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    data_dir: Path | None = None,
    user: str | None = None,
) -> dict[str, Any]:
    """The answer of ``crab probe --missing --json``.

    ``{"schema", "available": true, "kinds": [...], "missing": n}``: one entry per hardware kind,
    with `state` "measured" (`measured` says on which node and when; `other_features` when only a
    node of the same CPUs, memory and GRES was), "queued" (`job` is the probe job waiting or
    running) or "missing", and `example`, a node to measure (idle when `example_idle`; null when
    every node of the kind is closed to you or down). `missing` counts the "missing" entries.

    ``available: false`` with a note for a local preset, a cluster that hides node details or a
    failing `sinfo`; ``{"schema", "error"}`` for a preset that does not load.
    """
    root = Path(crab_root) if crab_root else contract._CRAB_ROOT
    try:
        settings = _load_preset(preset, root)
    except (KeyError, ValueError, OSError) as exc:
        return {"schema": contract.CONTRACT_SCHEMA, "error": contract._error_text(exc)}
    if settings.local:
        return contract._fabric_unavailable(_LOCAL_NOTE)
    scheduler = contract._slurm_scheduler(runner)
    cluster = _read_cluster(scheduler, user if user is not None else contract._login_user())
    if isinstance(cluster, str):
        return contract._fabric_unavailable(cluster)
    data = Path(data_dir) if data_dir is not None else contract.data_root()
    probes = load_probes(data)
    kinds = [_kind_json(kind, cluster, probes) for kind in cluster.kinds]
    return {
        "schema": contract.CONTRACT_SCHEMA,
        "available": True,
        "kinds": kinds,
        "missing": sum(k["state"] == "missing" for k in kinds),
    }


def _command() -> str:
    return shlex.join([sys.executable, "-m", "crab", "probe", "--json", "--save"])


def submit_probes(
    preset: str,
    kinds: list[str] | None = None,
    dry_run: bool = False,
    runner: CommandRunner | None = None,
    crab_root: Path | None = None,
    data_dir: Path | None = None,
    user: str | None = None,
) -> dict[str, Any]:
    """The answer of ``crab probe --submit --json -p PRESET [--kind ID ...]``.

    One job per kind: one whole node for two minutes (`core.execution.probe_jobs`), written and
    submitted as CRAB submits a run (`SlurmScheduler`), its script and logs under
    ``<data>/probes/jobs/``. Without `kinds`, every "missing" kind of `gather_probe_kinds`; a
    named kind is measured even when it already was. A kind with a probe job in the queue, or with
    no node you may use, is skipped with a reason.

    ``{"schema", "dry_run", "jobs": [{"kind", "node", "partition", "job_id", "script"}],
    "skipped": [{"kind", "reason"}], "node_minutes"}``; `script` only on a dry run, which submits
    and writes nothing. ``{"schema", "error"}`` for a bad preset, an unknown kind or a cluster
    that cannot be read.
    """
    root = Path(crab_root) if crab_root else contract._CRAB_ROOT
    error: dict[str, Any] = {"schema": contract.CONTRACT_SCHEMA}
    try:
        settings = _load_preset(preset, root)
    except (KeyError, ValueError, OSError) as exc:
        return {**error, "error": contract._error_text(exc)}
    if settings.local:
        return {**error, "error": _LOCAL_NOTE}
    scheduler = contract._slurm_scheduler(runner)
    cluster = _read_cluster(scheduler, user if user is not None else contract._login_user())
    if isinstance(cluster, str):
        return {**error, "error": cluster}
    data = Path(data_dir) if data_dir is not None else contract.data_root()
    by_id = {kind.id: kind for kind in cluster.kinds}
    if kinds:
        unknown = [name for name in kinds if name not in by_id]
        if unknown:
            return {**error, "error": f"unknown kind {', '.join(unknown)}; see --missing"}
        targets = [by_id[name] for name in dict.fromkeys(kinds)]
    else:
        probes = load_probes(data)
        targets = [k for k in cluster.kinds if measurement_for(k, probes) is None]

    jobs: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    for kind in targets:
        node, _ = example_node(kind, cluster.open)
        if kind.id in cluster.queued:
            reason = f"job {cluster.queued[kind.id]} is already in the queue for it"
        elif node is None:
            reason = "every node of this kind is closed to you or down"
        else:
            reason = ""
        if reason or node is None:
            skipped.append({"kind": kind.id, "reason": reason})
            continue
        try:
            partition = choose_partition(
                kind, node, preset_partitions(settings.sbatch), cluster.open
            )
        except NoPartition as exc:
            skipped.append({"kind": kind.id, "reason": str(exc)})
            continue
        options = probe_job_options(kind, node, partition, settings.sbatch, settings.header)
        folder = data / "probes" / "jobs" / f"{kind.id}-{stamp}"
        job: dict[str, Any] = {"kind": kind.id, "node": node, "partition": partition}
        if dry_run:
            job["job_id"] = None
            job["script"] = scheduler.job_script(str(folder), options, 1, _command())
        else:
            try:
                os.makedirs(folder, exist_ok=True)
                job["job_id"] = scheduler.submit(str(folder), options, 1, _command())
            except (RuntimeError, OSError) as exc:
                skipped.append({"kind": kind.id, "reason": str(exc)})
                continue
        jobs.append(job)
    return {
        "schema": contract.CONTRACT_SCHEMA,
        "dry_run": dry_run,
        "jobs": jobs,
        "skipped": skipped,
        "node_minutes": len(jobs) * MINUTES,
    }


def _kind_text(kind: dict[str, Any]) -> str:
    memory = kind["memory_mb"]
    gpus = f", {kind['gpus']} x {kind['gpu_type'] or 'GPU'}" if kind["gpus"] else ""
    size = f"{memory // 1024} GB" if memory is not None else "? GB"
    return f"{kind['cpus'] or '?'} CPUs, {size}{gpus}"


def missing_human(answer: dict[str, Any]) -> None:
    """Print the `--missing` answer."""
    if "error" in answer or not answer.get("available"):
        print(f"crab probe: {answer.get('error') or answer.get('note')}", file=sys.stderr)
        return
    for kind in answer["kinds"]:
        if kind["state"] == "measured":
            found = kind["measured"]
            where = f"measured on {found['host']}, {found['probed_at']}"
            if found["other_features"]:
                where += " (same hardware, other features)"
        elif kind["state"] == "queued":
            where = f"job {kind['job']} in the queue"
        else:
            node = kind["example"]
            idle = " (idle)" if kind["example_idle"] else " (busy)"
            where = f"not measured; e.g. {node}{idle}" if node else "not measured; no usable node"
        print(f"{kind['id']}  {kind['nodes']} nodes  {_kind_text(kind)}  {where}")
    if answer["missing"]:
        print(f"{answer['missing']} kinds not measured: crab probe --submit -p PRESET")


def submit_human(answer: dict[str, Any]) -> None:
    """Print the `--submit` answer."""
    if "error" in answer:
        print(f"crab probe: {answer['error']}", file=sys.stderr)
        return
    for job in answer["jobs"]:
        partition = f", partition {job['partition']}" if job["partition"] else ""
        if answer["dry_run"]:
            print(f"# kind {job['kind']} on {job['node']}{partition}")
            print(job["script"])
        else:
            print(f"job {job['job_id']}: kind {job['kind']} on {job['node']}{partition}")
    for item in answer["skipped"]:
        print(f"skipped {item['kind']}: {item['reason']}")
    verb = "would take" if answer["dry_run"] else "take at most"
    print(f"{len(answer['jobs'])} jobs {verb} {answer['node_minutes']} node minutes")
