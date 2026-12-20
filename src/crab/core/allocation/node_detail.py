"""One node in detail: its Slurm profile, its preset topology and the richest probe available.

`crab fabric --node HOST --json` answers with what Slurm says about the node (CPUs, memory, GRES,
features, partitions, state), the preset's declared `topology` block, and a `crab probe --json`
node: LIVE through the user's own running job on that node when there is one, else the newest
cached probe of that node, else the newest cached probe of another node with the same hardware
profile. It never submits a job. Every part says where it came from (`sources`) and the probe
says when it was taken (`probed_at`); a fallback says why in `notes`.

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
from crab.core.allocation.node_facts import SINFO_FIELDS, parse_sinfo_facts, state_bucket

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

_HOST = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
_IPV4 = re.compile(r"[0-9]+(\.[0-9]+){3}")
# Names a local preset uses for the machine CRAB runs on.
_LOOPBACK = ("localhost", "127.0.0.1", "::1")
_ERROR_TAIL_CHARS = 200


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
        return "|".join(
            [str(self.cpus), str(self.memory_mb), self.gres, ",".join(sorted(self.features))]
        )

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


def find_profile_probe(data_root: Path, key: str, exclude_host: str) -> CachedProbe | None:
    """The newest cached probe of another node with the same profile key, or None."""
    folder = Path(data_root) / "probes"
    try:
        paths = sorted(folder.glob("*.json"))
    except OSError:
        return None
    best: tuple[datetime, CachedProbe] | None = None
    for path in paths:
        entry = _read_cached(path)
        if entry is None or entry.profile_key != key or entry.host == short_name(exclude_host):
            continue
        moment = _moment(entry.probed_at)
        if moment is not None and (best is None or moment > best[0]):
            best = (moment, entry)
    return best[1] if best is not None else None


# --------------------------------------------------------------------------- #
# the answer
# --------------------------------------------------------------------------- #
class NodeScheduler(Protocol):
    """What the Slurm path needs from the scheduler (`SlurmScheduler` has all three)."""

    def node_line(self, host: str) -> str | None: ...

    def own_job_on(self, host: str, user: str) -> NodeJob | None: ...

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str: ...


def _unavailable(host: str, reason: str, schema: int) -> dict[str, Any]:
    return _answer(schema, host, False, notes=[reason])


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
) -> dict[str, Any]:
    return {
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


def _parse_probe(text: str) -> dict[str, Any] | None:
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
            probe = _parse_probe(text)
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
        notes.append("No probe of this node, or of a node with the same hardware, is cached.")
        return _Probed(None, None, None, notes)
    if source == SOURCE_CACHE_PROFILE:
        notes.append(
            f"No probe of this node is cached: showing the probe of {cached.host}, "
            "which has the same hardware profile."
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
) -> dict[str, Any]:
    """The node detail on a Slurm cluster: sinfo, the preset topology, and the best probe.

    The live probe runs `crab probe --json` through the user's own running job on the node
    (`srun --overlap`); without such a job, or when it fails, the cached probe stands in.
    Never raises on a scheduler or probe failure.
    """
    text = scheduler.node_line(host)
    if text is None:
        return _unavailable(host, f"sinfo is unavailable or failed for node {host}.", schema)
    line = parse_node_line(host, text)
    if line is None:
        return _unavailable(host, f"Slurm has no node named {host}.", schema)
    job: NodeJob | None = None
    skip_reason = f"You have no running job on {host}, so there is no live probe."
    if not user:
        skip_reason = f"The login name is unknown, cannot look for your job on {host}."
    else:
        try:
            job = scheduler.own_job_on(host, user)
        except (OSError, subprocess.SubprocessError):
            skip_reason = f"squeue failed, cannot look for your job on {host}."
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
    return _answer(
        schema,
        host,
        True,
        state=line.state,
        profile=line.profile_json(),
        job=job,
        topology=topology,
        probe=probed.node,
        profile_source=SOURCE_SLURM,
        probe_source=probed.source,
        probed_at=probed.probed_at,
        notes=probed.notes,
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
) -> dict[str, Any]:
    """The node detail of a local preset: the profile comes from its hosts, no Slurm call runs.

    `hosts` maps each host of the preset to its cores and `gpus` is the GPU count of the preset's
    topology. A live probe runs only when `host` is this machine (`localhost`, `127.0.0.1`, `::1`, or `this_host` by short
    name); any other host answers from the cache.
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
    return _answer(
        schema,
        host,
        True,
        profile=profile,
        topology=topology,
        probe=probed.node,
        profile_source=SOURCE_PRESET,
        probe_source=probed.source,
        probed_at=probed.probed_at,
        notes=probed.notes,
    )
