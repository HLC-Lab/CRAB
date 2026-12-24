"""One node in detail: its Slurm profile, its preset topology and the richest probe available.

`crab fabric --node HOST --json` answers with what Slurm says about the node (CPUs, memory, GRES,
features, partitions, state), the preset's declared `topology` block, and a `crab probe --json`
node: LIVE through the user's own running job on that node when there is one, else the newest
cached probe of that node, else the newest cached probe of another node with the same hardware
profile. It never submits a job. Every part says where it came from (`sources`) and the probe
says when it was taken (`probed_at`); a fallback says why in `notes`.

A cluster can hide node details from users (Slurm `PrivateData=nodes`: `sinfo` is refused). The
profile then comes from the probe, and only a node with the user's own running job (or a cached
probe) can be described; the answer says so in `node_facts` and `notes`.

This module holds the assembly and the probe cache; the commands run through the injected
scheduler (`NodeScheduler`) or runner, so it does no IO of its own besides the cache files.
The cache is `<data root>/probes/<host>.json`, one file per node:
``{"cache_version", "host", "probed_at", "profile_key", "probe"}`` where `probe` is the whole
`crab probe --json` answer.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, Protocol

from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_facts import (
    SINFO_FIELDS,
    NodeFactsHidden,
    parse_sinfo_facts,
    state_bucket,
)
from crab.core.execution.topology import parse_core_list

NODE_DETAIL_VERSION = 1
CACHE_VERSION = 1
PROBE_TIMEOUT_S = 60.0
# What runs on the node: this interpreter's `crab probe --json`.
PROBE_ARGV = [sys.executable, "-m", "crab", "probe", "--json"]

SOURCE_SLURM = "slurm"
SOURCE_PRESET = "preset"
SOURCE_LIVE = "probe-live"
SOURCE_CACHE_HOST = "probe-cache-host"
SOURCE_CACHE_PROFILE = "probe-cache-profile"
# Another node with the same CPUs, memory and GRES, tagged with other features.
SOURCE_CACHE_HARDWARE = "probe-cache-hardware"
SOURCE_DOCUMENTED = "documented"
DOCUMENTED_NOTE = (
    "This comes from the site's documentation. Nobody has measured a node of this kind yet: "
    "`crab probe --submit` on the cluster measures one."
)

# Finds the preset's documented `topology` (JSON) for the node, or None. Called only when no
# probe, live or cached, answered; it may run `scontrol show topology` to find the node's leaf.
Documented = Callable[[], dict[str, Any] | None]

_HOST = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
_IPV4 = re.compile(r"[0-9]+(\.[0-9]+){3}")
# Names a local preset uses for the machine CRAB runs on.
_LOOPBACK = ("localhost", "127.0.0.1", "::1")
_ERROR_TAIL_CHARS = 200

# What a note calls a description that does not fit the node it was written for.
_PRESET_DESCRIPTION = "The preset's node description"
_LEAF_DESCRIPTION = "The documented description of this node's leaf"
# Hardware threads per core a CPU count may differ by when a description gives only one number.
_SMT = (1, 2, 4)

# `node_facts` value of an answer on a cluster that hides node details from users.
NODE_FACTS_HIDDEN = "hidden"
_HIDDEN = "This cluster hides node details from users"
_NO_JOB, _NO_USER, _NO_SQUEUE = "no-job", "no-user", "squeue"


def profile_key(
    cpus: int | None, memory_mb: int | None, gres: str, features: tuple[str, ...]
) -> str:
    """The key a saved probe carries (`gres` is Slurm's raw text)."""
    return "|".join([str(cpus), str(memory_mb), gres, ",".join(sorted(features))])


def hardware_part(key: str) -> str | None:
    """The CPUs, memory and GRES of a profile key, without the features; None when CPUs or
    memory are unknown, as two unknowns are not the same hardware."""
    parts = key.split("|")
    if len(parts) != 4 or "None" in parts[:2]:
        return None
    return "|".join(parts[:3])


def valid_host(host: str) -> bool:
    """Whether `host` is one plain node name (no hostlist syntax, no leading dash, no slash)."""
    return _HOST.fullmatch(host) is not None


def short_name(host: str) -> str:
    """The host name up to its first dot, which is how Slurm names a node (an IPv4 address stays whole)."""
    return host if _IPV4.fullmatch(host) else host.split(".")[0]


@dataclass(frozen=True)
class NodeJob:
    """A running job of the current user on the node."""

    id: str
    user: str
    name: str

    def to_json(self) -> dict[str, str]:
        return {"id": self.id, "name": self.name, "user": self.user}


@dataclass(frozen=True)
class NodeLine:
    """What `sinfo -N -n HOST` says about one node.

    `state` is a state bucket (see `node_facts.STATE_BUCKETS`); `gres` is the raw GRES text.
    """

    host: str
    state: str
    cpus: int | None
    memory_mb: int | None
    gres: str
    gpus: int
    gpu_type: str | None
    features: tuple[str, ...]
    partitions: tuple[str, ...]

    def profile_key(self) -> str:
        """CPUs, memory, GRES and features: two nodes with the same key are the same hardware."""
        return profile_key(self.cpus, self.memory_mb, self.gres, self.features)

    def profile_json(self) -> dict[str, Any]:
        return {
            "cpus": self.cpus,
            "memory_mb": self.memory_mb,
            "gres": self.gres,
            "gpus": self.gpus,
            "gpu_type": self.gpu_type,
            "features": list(self.features),
            "partitions": list(self.partitions),
        }


def parse_node_line(host: str, text: str) -> NodeLine | None:
    """The node's facts from `sinfo -N -n HOST -h -o %N|%f|%G|%c|%m|%P|%T` output, or None.

    One line per partition the node is in: the hardware and state of the first line win and the
    partitions are merged. Lines for other nodes or with too few fields are skipped; None when
    no line names `host`.
    """
    lines: list[str] = []
    gres = ""
    state = ""
    for line in text.splitlines():
        fields = line.split("|")
        if len(fields) < SINFO_FIELDS:
            continue
        try:
            names = expand_hostlist(fields[0].strip())
        except ValueError:
            continue
        if host not in names:
            continue
        if not lines:
            gres = fields[2].strip()
            state = state_bucket(fields[6])
        lines.append(line)
    if not lines:
        return None
    facts = parse_sinfo_facts("\n".join(lines))
    if not facts.profiles:
        return None
    profile = facts.profiles[0]
    return NodeLine(
        host=host,
        state=state,
        cpus=profile.cpus,
        memory_mb=profile.memory_mb,
        gres=gres,
        gpus=profile.gpus,
        gpu_type=profile.gpu_type,
        features=profile.features,
        partitions=profile.partitions,
    )


# --------------------------------------------------------------------------- #
# the probe cache
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class CachedProbe:
    """A probe saved earlier: the whole `crab probe --json` answer, the node and the time."""

    host: str
    probed_at: str
    profile_key: str | None
    probe: dict[str, Any]


def probe_cache_path(data_root: Path, host: str) -> Path:
    """`<data root>/probes/<short host name>.json`."""
    return Path(data_root) / "probes" / f"{short_name(host)}.json"


def save_probe(
    data_root: Path,
    host: str,
    probe: Mapping[str, Any],
    probed_at: str,
    profile_key: str | None,
) -> Path:
    """Write the probe answer to the host's cache file (atomically); return the path.

    Raises:
        ValueError: `host` is not a plain host name (it would name a file outside the cache).
        OSError: the folder or file cannot be written.
    """
    if not valid_host(host):
        raise ValueError(f"{host!r} is not a host name.")
    path = probe_cache_path(data_root, host)
    path.parent.mkdir(parents=True, exist_ok=True)
    entry = {
        "cache_version": CACHE_VERSION,
        "host": short_name(host),
        "probed_at": probed_at,
        "profile_key": profile_key,
        "probe": dict(probe),
    }
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_text(json.dumps(entry, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def _moment(text: str) -> datetime | None:
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def _read_cached(path: Path) -> CachedProbe | None:
    """A cache file as an entry, or None unless it is whole: any damage is a miss."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("cache_version") != CACHE_VERSION:
        return None
    host, probed_at, key, probe = (
        data.get("host"),
        data.get("probed_at"),
        data.get("profile_key"),
        data.get("probe"),
    )
    if not isinstance(host, str) or not isinstance(probed_at, str) or _moment(probed_at) is None:
        return None
    if not isinstance(probe, dict) or not isinstance(probe.get("node"), dict):
        return None
    return CachedProbe(host, probed_at, key if isinstance(key, str) else None, probe)


def load_probe(data_root: Path, host: str) -> CachedProbe | None:
    """The cached probe of this node, or None."""
    return _read_cached(probe_cache_path(data_root, host))


def load_probes(data_root: Path) -> list[CachedProbe]:
    """Every whole entry of the probe cache, newest first."""
    folder = Path(data_root) / "probes"
    try:
        paths = sorted(folder.glob("*.json"))
    except OSError:
        return []
    entries = [entry for path in paths if (entry := _read_cached(path)) is not None]
    return sorted(
        entries,
        key=lambda e: datetime.fromisoformat(e.probed_at.replace("Z", "+00:00")),
        reverse=True,
    )


def find_profile_probe(data_root: Path, key: str, exclude_host: str) -> CachedProbe | None:
    """The newest cached probe of another node with the same profile key, or None."""
    host = short_name(exclude_host)
    return next(
        (e for e in load_probes(data_root) if e.profile_key == key and e.host != host), None
    )


def find_hardware_probe(data_root: Path, key: str, exclude_host: str) -> CachedProbe | None:
    """The newest cached probe of another node with the same CPUs, memory and GRES, or None."""
    host, hardware = short_name(exclude_host), hardware_part(key)
    if hardware is None:
        return None
    return next(
        (
            e
            for e in load_probes(data_root)
            if e.host != host
            and e.profile_key is not None
            and hardware_part(e.profile_key) == hardware
        ),
        None,
    )


# --------------------------------------------------------------------------- #
# the answer
# --------------------------------------------------------------------------- #
class NodeScheduler(Protocol):
    """What the Slurm path needs from the scheduler (`SlurmScheduler` has all three)."""

    def node_line(self, host: str) -> str | None:
        """The sinfo text of the node, None when unreadable; `NodeFactsHidden` when denied."""
        ...

    def own_job_on(self, host: str, user: str) -> NodeJob | None: ...

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str: ...


def _unavailable(host: str, reason: str, schema: int) -> dict[str, Any]:
    return _answer(schema, host, False, notes=[reason])


def _skip_reason(host: str, why: str) -> str:
    """Why no live probe runs on the node, in the words of the visible-facts answer."""
    if why == _NO_USER:
        return f"The login name is unknown, cannot look for your job on {host}."
    if why == _NO_SQUEUE:
        return f"squeue failed, cannot look for your job on {host}."
    return f"You have no running job on {host}, so there is no live probe."


def _own_job(scheduler: NodeScheduler, host: str, user: str) -> tuple[NodeJob | None, str]:
    """The user's running job on the node, or None with why: no job, no login name, squeue failed."""
    if not user:
        return None, _NO_USER
    try:
        job = scheduler.own_job_on(host, user)
    except (OSError, subprocess.SubprocessError):
        return None, _NO_SQUEUE
    return (job, "") if job is not None else (None, _NO_JOB)


def _answer(
    schema: int,
    host: str,
    available: bool,
    *,
    state: str | None = None,
    profile: dict[str, Any] | None = None,
    job: NodeJob | None = None,
    topology: dict[str, Any] | None = None,
    probe: dict[str, Any] | None = None,
    profile_source: str | None = None,
    probe_source: str | None = None,
    probed_at: str | None = None,
    notes: list[str] | None = None,
    node_facts: str | None = None,
) -> dict[str, Any]:
    answer: dict[str, Any] = {
        "schema": schema,
        "node_detail_version": NODE_DETAIL_VERSION,
        "host": host,
        "available": available,
        "state": state,
        "profile": profile,
        "job": job.to_json() if job is not None else None,
        "topology": topology,
        "probe": probe,
        "sources": {"profile": profile_source, "probe": probe_source},
        "probed_at": probed_at,
        "notes": notes if notes is not None else [],
    }
    if node_facts is not None:
        answer["node_facts"] = node_facts
    return answer


def _error_reason(error: Exception, timeout: float) -> str:
    """One short line on why a probe run failed."""
    if isinstance(error, subprocess.TimeoutExpired):
        return f"it did not answer in {timeout:g} s"
    if isinstance(error, subprocess.CalledProcessError):
        stderr = error.stderr if isinstance(error.stderr, str) else ""
        tail = stderr.strip().splitlines()[-1:] or [""]
        text = f"it exited with status {error.returncode}"
        return f"{text}: {tail[0][:_ERROR_TAIL_CHARS]}" if tail[0] else text
    return f"{type(error).__name__}: {error}"[:_ERROR_TAIL_CHARS]


def parse_probe(text: str) -> dict[str, Any] | None:
    """The `crab probe --json` answer in `text`, or None unless it holds a node."""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if isinstance(data, dict) and isinstance(data.get("node"), dict):
        return data
    return None


def _probe_notes(probe: Mapping[str, Any]) -> list[str]:
    warnings = probe.get("warnings")
    if not isinstance(warnings, list):
        return []
    return [f"The probe warned: {warning}" for warning in warnings if isinstance(warning, str)]


@dataclass(frozen=True)
class _Probed:
    """The probe part of an answer."""

    node: dict[str, Any] | None
    source: str | None
    probed_at: str | None
    notes: list[str]


def _live_or_cached(
    data_root: Path,
    host: str,
    profile_key: str | None,
    taken_at: str,
    run_live: Callable[[], str] | None,
    skip_reason: str,
    failure_prefix: str,
    timeout: float,
) -> _Probed:
    """Try the live probe (`run_live`, None when there is no way to run one), else the cache."""
    notes: list[str] = []
    if run_live is None:
        notes.append(skip_reason)
    else:
        try:
            text = run_live()
        except (OSError, subprocess.SubprocessError) as error:
            notes.append(f"{failure_prefix} failed: {_error_reason(error, timeout)}.")
        else:
            probe = parse_probe(text)
            if probe is None:
                notes.append(f"{failure_prefix} failed: its answer was not a crab probe result.")
            else:
                try:
                    save_probe(data_root, host, probe, taken_at, profile_key)
                except (OSError, ValueError):
                    notes.append("The live probe could not be saved to the cache.")
                return _Probed(probe["node"], SOURCE_LIVE, taken_at, notes + _probe_notes(probe))
    cached = load_probe(data_root, host)
    source = SOURCE_CACHE_HOST
    if cached is None and profile_key is not None:
        cached = find_profile_probe(data_root, profile_key, host)
        source = SOURCE_CACHE_PROFILE
        if cached is None:
            cached = find_hardware_probe(data_root, profile_key, host)
            source = SOURCE_CACHE_HARDWARE
    if cached is None:
        notes.append("No probe of this node, or of a node with the same hardware, is cached.")
        return _Probed(None, None, None, notes)
    if source == SOURCE_CACHE_PROFILE:
        notes.append(
            f"No probe of this node is cached: showing the probe of {cached.host}, "
            "which has the same hardware profile."
        )
    if source == SOURCE_CACHE_HARDWARE:
        notes.append(
            f"No probe of this node is cached: showing the probe of {cached.host}, which has the "
            "same CPUs, memory and GRES but other features."
        )
    return _Probed(
        cached.probe["node"], source, cached.probed_at, notes + _probe_notes(cached.probe)
    )


def slurm_node_detail(
    host: str,
    scheduler: NodeScheduler,
    data_root: Path,
    topology: dict[str, Any] | None,
    taken_at: str,
    schema: int,
    user: str,
    timeout: float = PROBE_TIMEOUT_S,
    documented: Documented | None = None,
) -> dict[str, Any]:
    """The node detail on a Slurm cluster: sinfo, the preset topology, and the best probe.

    The live probe runs `crab probe --json` through the user's own running job on the node
    (`srun --overlap`); without such a job, or when it fails, the cached probe stands in.
    With no probe at all, `documented` (the preset's documented topology for the node's leaf)
    answers, marked ``documented``. Never raises on a scheduler or probe failure. When the
    scheduler says the site hides node details (`NodeFactsHidden`) the answer comes from a probe
    (or the documented topology) alone and carries ``node_facts: "hidden"``.
    """
    try:
        text = scheduler.node_line(host)
    except NodeFactsHidden:
        return _hidden_node_detail(
            host, scheduler, data_root, topology, taken_at, schema, user, timeout, documented
        )
    if text is None:
        return _unavailable(host, f"sinfo is unavailable or failed for node {host}.", schema)
    line = parse_node_line(host, text)
    if line is None:
        return _unavailable(host, f"Slurm has no node named {host}.", schema)
    job, why = _own_job(scheduler, host, user)
    skip_reason = _skip_reason(host, why)
    run_live: Callable[[], str] | None = None
    if job is not None:
        run_live = partial(scheduler.probe_via_job, job.id, host, PROBE_ARGV, timeout)
    probed = _live_or_cached(
        data_root,
        host,
        line.profile_key(),
        taken_at,
        run_live,
        skip_reason,
        f"The live probe through your job {job.id if job is not None else ''}",
        timeout,
    )
    probe_source, notes = probed.source, probed.notes
    profile = line.profile_json()
    topology, misfit = _fitting(topology, profile, _PRESET_DESCRIPTION, "Slurm lists")
    if probed.node is None and documented is not None:
        doc, doc_misfit = _fitting(documented(), profile, _LEAF_DESCRIPTION, "Slurm lists")
        misfit += doc_misfit
        if doc is not None:
            topology, probe_source, notes = doc, SOURCE_DOCUMENTED, [*notes, DOCUMENTED_NOTE]
    if topology is None:  # a description that fits replaced the other: nothing to explain
        notes = [*notes, *misfit]
    return _answer(
        schema,
        host,
        True,
        state=line.state,
        profile=profile,
        job=job,
        topology=topology,
        probe=probed.node,
        profile_source=SOURCE_SLURM,
        probe_source=probe_source,
        probed_at=probed.probed_at,
        notes=notes,
    )


def _profile_from_probe(node: Mapping[str, Any]) -> dict[str, Any]:
    """The profile of a node as its probe shows it (logical CPUs, memory, GPUs); None where unknown.

    There is no GRES text, feature or partition: only the scheduler knows them.
    """
    cpus: int | None = None
    cpu = node.get("cpu")
    if isinstance(cpu, dict):
        sockets, cores = cpu.get("sockets"), cpu.get("cores_per_socket")
        threads = cpu.get("threads_per_core")
        if _is_count(sockets) and _is_count(cores):
            cpus = sockets * cores * (threads if _is_count(threads) else 1)
    memory_mb: int | None = None
    memory = node.get("memory")
    if isinstance(memory, dict) and _is_count(memory.get("total_kb")):
        memory_mb = memory["total_kb"] // 1024
    gpus = node.get("gpus")
    return {
        "cpus": cpus,
        "memory_mb": memory_mb,
        "gres": None,
        "gpus": len(gpus) if isinstance(gpus, list) else 0,
        "gpu_type": _gpu_type(node.get("gpu_info")),
        "features": [],
        "partitions": [],
    }


def _is_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _gpu_type(info: Any) -> str | None:
    """A GPU type in the style of GRES (``h100``) from the first GPU's product name, or None."""
    if not isinstance(info, list) or not info or not isinstance(info[0], dict):
        return None
    name = info[0].get("name")
    if not isinstance(name, str):
        return None
    words = name.split()
    if words and words[0].upper() in ("NVIDIA", "AMD", "INTEL"):
        words = words[1:]
    return "_".join(words).lower() or None


def _cores_listed(topology: Mapping[str, Any], key: str) -> int | None:
    """How many cores the `numa` or `physical` core lists of a topology hold, or None."""
    domains = topology.get(key)
    if not isinstance(domains, dict) or not domains:
        return None
    try:
        return sum(len(parse_core_list(cores, key)) for cores in domains.values())
    except ValueError:
        return None


def _cpu_counts(topology: Mapping[str, Any]) -> set[int]:
    """The CPU numbers Slurm may give for the described node; empty when it describes no CPU.

    Slurm counts hardware threads or physical cores, as the site configured it. When the
    description has only one of the two, the other may differ from it by the threads per core
    (1, 2 or 4).
    """
    cpu = topology.get("cpu")
    cpu = cpu if isinstance(cpu, dict) else {}
    sockets, cores = cpu.get("sockets"), cpu.get("cores_per_socket")
    threads = cpu.get("threads_per_core")
    logical = _cores_listed(topology, "numa")
    physical = _cores_listed(topology, "physical")
    if _is_count(sockets) and _is_count(cores):
        physical = physical or sockets * cores
        if logical is None and _is_count(threads):
            logical = sockets * cores * threads
    if logical is not None and physical is not None:
        return {logical, physical}
    if logical is not None:
        return {logical // smt for smt in _SMT if logical % smt == 0}
    return {physical * smt for smt in _SMT} if physical is not None else set()


def _fitting(
    topology: dict[str, Any] | None, facts: Mapping[str, Any], what: str, who: str
) -> tuple[dict[str, Any] | None, list[str]]:
    """The described node if it can be this one, else None and a note saying why.

    A preset's description is written for one kind of node: on a node of another kind it would
    show GPUs and cores that are not there. `facts` is the node's profile (`cpus`, `gpus`), as
    `who` reports it; a fact nobody gave contradicts nothing.
    """
    if topology is None:
        return None, []
    cpus, gpus, listed = facts.get("cpus"), facts.get("gpus"), topology.get("gpus")
    reason: str | None = None
    if gpus is not None and isinstance(listed, list) and len(listed) != gpus:
        reason = f"it has {len(listed)} GPUs and {who} {gpus}"
    else:
        counts = _cpu_counts(topology)
        if cpus is not None and counts and cpus not in counts:
            described = _cores_listed(topology, "numa") or max(counts)
            reason = f"it has {described} CPUs and {who} {cpus}"
    if reason is None:
        return topology, []
    return None, [f"{what} is not used: {reason}."]


def _profile_from_topology(topology: Mapping[str, Any]) -> dict[str, Any]:
    """The profile a documented topology implies: its GPU count, logical CPUs and memory.

    The CPUs are the NUMA cores, else the `cpu` block's sockets times cores times threads; the
    memory and the GPU type come from the `memory` and `gpu_info` blocks when it has them.
    """
    gpus = topology.get("gpus")
    numa = topology.get("numa")
    cpus: int | None = None
    if isinstance(numa, dict) and numa:
        try:
            cpus = sum(len(parse_core_list(cores, "numa")) for cores in numa.values())
        except ValueError:
            cpus = None
    cpu = topology.get("cpu")
    if cpus is None and isinstance(cpu, dict):
        sockets, cores = cpu.get("sockets"), cpu.get("cores_per_socket")
        threads = cpu.get("threads_per_core")
        if _is_count(sockets) and _is_count(cores):
            cpus = sockets * cores * (threads if _is_count(threads) else 1)
    memory = topology.get("memory")
    memory_mb: int | None = None
    if isinstance(memory, dict) and _is_count(memory.get("total_kb")):
        memory_mb = memory["total_kb"] // 1024
    return {
        "cpus": cpus,
        "memory_mb": memory_mb,
        "gres": None,
        "gpus": len(gpus) if isinstance(gpus, list) else 0,
        "gpu_type": _gpu_type(topology.get("gpu_info")),
        "features": [],
        "partitions": [],
    }


def _documented_hidden(
    schema: int,
    host: str,
    topology: dict[str, Any],
    state: str | None,
    job: NodeJob | None,
    notes: list[str],
) -> dict[str, Any]:
    """The answer for a hidden node with no probe: the preset's documented topology stands in.

    The profile is what that topology implies (GPU count, logical CPUs), and both sources say
    ``documented``: nothing was measured on this node.
    """
    return _answer(
        schema,
        host,
        True,
        state=state,
        profile=_profile_from_topology(topology),
        job=job,
        topology=topology,
        profile_source=SOURCE_DOCUMENTED,
        probe_source=SOURCE_DOCUMENTED,
        notes=[*notes, DOCUMENTED_NOTE],
        node_facts=NODE_FACTS_HIDDEN,
    )


def _hidden_node_detail(
    host: str,
    scheduler: NodeScheduler,
    data_root: Path,
    topology: dict[str, Any] | None,
    taken_at: str,
    schema: int,
    user: str,
    timeout: float,
    documented: Documented | None = None,
) -> dict[str, Any]:
    """The node detail on a cluster that hides node details: everything comes from a probe.

    With the user's own running job on the node the live probe runs through it, the state is
    "allocated" and the profile is the probe's. Without one, the cached probe of this node is
    all there is; with neither, the preset's documented topology answers when it describes the
    node's leaf (`documented`), else the answer is `available: false`.
    """
    job, why = _own_job(scheduler, host, user)
    if job is None:
        cached = load_probe(data_root, host)
        if cached is None:
            reason = {
                _NO_USER: f"the login name is unknown, so CRAB cannot look for your job on {host}.",
                _NO_SQUEUE: f"squeue failed, so CRAB cannot look for your job on {host}.",
            }.get(why, f"you have no running job on {host} to probe it.")
            doc = documented() if documented is not None else None
            if doc is not None:
                return _documented_hidden(
                    schema, host, doc, None, None, [f"{_HIDDEN}, and {reason}"]
                )
            return _answer(
                schema,
                host,
                False,
                notes=[f"{_HIDDEN}, and {reason}"],
                node_facts=NODE_FACTS_HIDDEN,
            )
        node = cached.probe["node"]
        profile = _profile_from_probe(node)
        topology, misfit = _fitting(topology, profile, _PRESET_DESCRIPTION, "its probe shows")
        notes = [
            f"{_HIDDEN}: these facts come from a cached probe, taken at {cached.probed_at}.",
            *_probe_notes(cached.probe),
            *misfit,
        ]
        return _answer(
            schema,
            host,
            True,
            profile=profile,
            topology=topology,
            probe=node,
            profile_source=SOURCE_CACHE_HOST,
            probe_source=SOURCE_CACHE_HOST,
            probed_at=cached.probed_at,
            notes=notes,
            node_facts=NODE_FACTS_HIDDEN,
        )
    probed = _live_or_cached(
        data_root,
        host,
        None,
        taken_at,
        partial(scheduler.probe_via_job, job.id, host, PROBE_ARGV, timeout),
        _skip_reason(host, why),
        f"The live probe through your job {job.id}",
        timeout,
    )
    if probed.node is None:
        notes = [f"{_HIDDEN}, and the probe in your job gave nothing.", *probed.notes]
        doc = documented() if documented is not None else None
        if doc is not None:
            return _documented_hidden(schema, host, doc, "allocated", job, notes)
        return _answer(
            schema,
            host,
            False,
            state="allocated",
            job=job,
            notes=notes,
            node_facts=NODE_FACTS_HIDDEN,
        )
    if probed.source == SOURCE_LIVE:
        lead = f"{_HIDDEN}: these facts come from the probe in your job."
    else:
        lead = f"{_HIDDEN}: these facts come from a cached probe, taken at {probed.probed_at}."
    profile = _profile_from_probe(probed.node)
    topology, misfit = _fitting(topology, profile, _PRESET_DESCRIPTION, "its probe shows")
    return _answer(
        schema,
        host,
        True,
        state="allocated",
        profile=profile,
        job=job,
        topology=topology,
        probe=probed.node,
        profile_source=probed.source,
        probe_source=probed.source,
        probed_at=probed.probed_at,
        notes=[lead, *probed.notes, *misfit],
        node_facts=NODE_FACTS_HIDDEN,
    )


def local_node_detail(
    host: str,
    hosts: Mapping[str, int | None],
    gpus: int,
    this_host: str,
    run_probe: Callable[[list[str], float], str],
    data_root: Path,
    topology: dict[str, Any] | None,
    taken_at: str,
    schema: int,
    timeout: float = PROBE_TIMEOUT_S,
    documented: Documented | None = None,
) -> dict[str, Any]:
    """The node detail of a local preset: the profile comes from its hosts, no Slurm call runs.

    `hosts` maps each host of the preset to its cores and `gpus` is the GPU count of the preset's
    topology. A live probe runs only when `host` is this machine (`localhost`, `127.0.0.1`, `::1`, or `this_host` by short
    name); any other host answers from the cache. With no probe at all, `documented` (the
    preset's documented topology) answers, marked ``documented``.
    """
    if host not in hosts:
        return _unavailable(host, f"The preset has no host named {host}.", schema)
    cores = hosts[host]
    profile = {
        "cpus": cores,
        "memory_mb": None,
        "gres": None,
        "gpus": gpus,
        "gpu_type": None,
        "features": [],
        "partitions": [],
    }
    is_here = host in _LOOPBACK or short_name(host) == short_name(this_host)
    run_live: Callable[[], str] | None = (
        partial(run_probe, PROBE_ARGV, timeout) if is_here else None
    )
    probed = _live_or_cached(
        data_root,
        host,
        None,
        taken_at,
        run_live,
        f"{host} is not this machine, so there is no live probe.",
        "The live probe",
        timeout,
    )
    probe_source, notes = probed.source, probed.notes
    if probed.node is None and documented is not None:
        doc = documented()
        if doc is not None:
            topology, probe_source, notes = doc, SOURCE_DOCUMENTED, [*notes, DOCUMENTED_NOTE]
    return _answer(
        schema,
        host,
        True,
        profile=profile,
        topology=topology,
        probe=probed.node,
        profile_source=SOURCE_PRESET,
        probe_source=probe_source,
        probed_at=probed.probed_at,
        notes=notes,
    )
