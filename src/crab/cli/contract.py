"""Machine-readable ``--json`` seam: the contract the web backend speaks to.

The web dashboard (laptop) never screen-scrapes human output: it calls these
``crab ... --json`` commands over SSH and parses the result. Keeping the seam
here, in the ``crab`` package on the cluster, means the engine and its security
logic stay authoritative: the laptop only consumes structured data.

Every gatherer:
* returns a plain ``dict``/``list`` (JSON-serialisable),
* takes explicit paths / an injectable command runner so it is unit-testable
  without a real cluster,
* degrades gracefully (missing files, unloadable wrappers, absent ``sinfo``)
  rather than raising: partial data beats a crash for an introspection call.

"""

from __future__ import annotations

import csv
import getpass
import glob
import hashlib
import importlib.util
import json
import os
import pwd
import re
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from crab import __version__, paths
from crab.cli.preset_marks import unset_marks
from crab.cli.presets import load_all_presets, preset_sources
from crab.core.allocation.fabric import (
    FABRIC_VERSION,
    Fabric,
    NodeProfile,
    fabric_from_facts,
    fabric_to_json,
    flat_fabric,
    with_access,
    with_layout_hint,
    with_physical,
)
from crab.core.allocation.facts import NodeMeasurements, fabric_facts
from crab.core.allocation.forecast import (
    FORECAST_VERSION,
    ForecastShape,
    forecast_argv,
    parse_test_only,
    refused_answer,
    shape_from_directives,
    shape_to_json,
    with_overrides,
)
from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist
from crab.core.allocation.job_usage import parse_energy, parse_sstat
from crab.core.allocation.node_detail import (
    NODE_FACTS_HIDDEN,
    PROBE_TIMEOUT_S,
    Documented,
    load_probes,
    local_node_detail,
    parse_node_line,
    short_name,
    slurm_node_detail,
    valid_host,
)
from crab.core.allocation.node_facts import NodeFactsHidden, is_denied, parse_sinfo_facts
from crab.core.allocation.node_kinds import kinds_from_sinfo, measurement_for
from crab.core.allocation.node_ports import profile_ports
from crab.core.allocation.pulse import PULSE_VERSION, parse_partitions, parse_sdiag
from crab.core.allocation.queue import (
    Queue,
    parse_squeue,
    private_data_hides_jobs,
    queue_to_json,
)
from crab.core.allocation.topology import (
    TopologyFacts,
    facts_from_switch_map,
    parse_slurm_topology,
    says_dragonfly,
)
from crab.core.allocation.traffic import (
    DEFAULT_INTERVAL_S,
    measure_jobs,
    read_admin_links,
    traffic_payload,
)
from crab.core.allocation.wiring import with_joins
from crab.core.execution.scheduler.base import CancelResult, Scheduler
from crab.core.execution.scheduler.local import LocalScheduler
from crab.core.execution.scheduler.local_state import route
from crab.core.execution.scheduler.slurm import (
    CapturedRunner,
    CommandRunner,
    SlurmScheduler,
    TimedRunner,
)
from crab.core.execution.settings import ExecutionSettings
from crab.core.execution.topology import to_json as topology_to_json
from crab.log import CrabLogger

# Bump on any breaking change to the shapes below. Reported by `crab info` so
# the backend can detect laptop<->cluster skew (ContractError).
CONTRACT_SCHEMA = 2

# Resolve the framework root the same way the rest of the package does.
_CRAB_ROOT = paths.crab_home()


def _crab_version() -> str:
    return __version__


# --------------------------------------------------------------------------- #
# info
# --------------------------------------------------------------------------- #
def _preset_settings(
    name: str, root: Path, *, allow_unset_marks: bool = False
) -> ExecutionSettings:
    """A preset's execution settings, parsed by the loader `crab run` uses, from `root`'s files.

    A preset with an unset `<YOUR_...>` mark is refused unless `allow_unset_marks` (listing only).

    Raises:
        KeyError: no such preset.
        ValueError: a presets file is invalid.
        OSError: a presets file or hostfile cannot be read.
    """
    # Imported when called: the orchestrator pulls in the receipts memory and is not needed by
    # the other gatherers.
    from crab.cli.orchestrator import load_environment_config

    config = load_environment_config(name, root, allow_unset_marks=allow_unset_marks)
    settings: ExecutionSettings = config["settings"]
    return settings


def _error_text(error: Exception) -> str:
    """The message of a preset error (a KeyError would quote it)."""
    return str(error.args[0]) if isinstance(error, KeyError) and error.args else str(error)


def _fabric_digest(settings: ExecutionSettings) -> str | None:
    """A short digest of the preset parts that shape `crab fabric`, or None when it has none.

    A client that caches the fabric compares it to see that the preset's description changed
    (a new `fabric_physical`, another `topology`, other switch names) without running the verb.
    """
    parts = (
        settings.topology,
        settings.switches,
        settings.fabric_levels,
        settings.fabric_hint,
        settings.fabric_torus_dims,
        settings.fabric_physical,
    )
    if all(part is None for part in parts):
        return None
    return hashlib.sha256(repr(parts).encode()).hexdigest()[:16]


def _notes(body: Any) -> list[str]:
    """The string items of a preset's `notes` (anything else is dropped)."""
    notes = body.get("notes", []) if isinstance(body, dict) else []
    return [note for note in notes if isinstance(note, str)] if isinstance(notes, list) else []


def gather_info(crab_root: Path | None = None) -> dict[str, Any]:
    """Version handshake, install layout + available presets and where they come from.

    Each preset carries `scheduler`, `launcher` and `hosts` (names; empty under Slurm), `needs`
    (the `<YOUR_...>` values still unset, as labels; the preset is listed anyway) and `notes`. A
    preset that does not parse keeps its name, description, `needs` and `notes` and gets an `error`
    message instead. `presets_sources` lists the shared presets folders searched (`path`,
    `exists`), `presets_overrides` is the user's override directory, and `presets_error` holds the
    loader's message when the presets cannot be loaded at all (then `presets` is empty).
    """
    root = Path(crab_root) if crab_root else _CRAB_ROOT

    presets: list[dict[str, Any]] = []
    presets_error: str | None = None
    try:
        raw = load_all_presets(root)
        for name, body in raw.items():
            desc = body.get("description", "") if isinstance(body, dict) else ""
            entry: dict[str, Any] = {
                "name": name,
                "description": desc,
                "needs": unset_marks(body) if isinstance(body, dict) else [],
                "notes": _notes(body),
            }
            try:
                settings = _preset_settings(name, root, allow_unset_marks=True)
            except (KeyError, ValueError, OSError) as exc:
                entry["error"] = _error_text(exc)
            else:
                entry["scheduler"] = settings.scheduler
                entry["launcher"] = settings.launcher
                entry["hosts"] = [host.name for host in settings.hosts]
                digest = _fabric_digest(settings)
                if digest is not None:
                    entry["fabric_digest"] = digest
            presets.append(entry)
    except (OSError, ValueError) as exc:
        presets = []
        presets_error = str(exc)

    folders, overrides = preset_sources(root)
    info: dict[str, Any] = {
        "schema": CONTRACT_SCHEMA,
        "crab_version": _crab_version(),
        "crab_root": str(root),
        "layout": paths.layout(),
        "presets": sorted(presets, key=lambda p: p["name"]),
        "presets_sources": [{"path": str(f), "exists": f.is_dir()} for f in folders],
        "presets_overrides": str(overrides),
    }
    if presets_error is not None:
        info["presets_error"] = presets_error
    return info


# --------------------------------------------------------------------------- #
# history (metadata.csv registries)
# --------------------------------------------------------------------------- #
# Column order written by ExperimentRunner._write_to_registry.
_HISTORY_COLUMNS = (
    "job_name",
    "experiment_name",
    "timestamp",
    "numnodes",
    "ppn",
    "apps_list",
    "status",
    "tags",
    "relative_path",
    "total_runs",
    "failed_runs",
    "seed",
)


def gather_history(data_root: Path | None = None, system: str | None = None) -> dict[str, Any]:
    """Past experiments parsed from per-system ``metadata.csv`` files.

    Args:
        data_root: the ``data/`` directory (default: ``<crab_root>/data``).
        system: limit to one system (subdir); otherwise scan all.
    """
    root = Path(data_root) if data_root else _CRAB_ROOT / "data"
    systems: Iterable[Path]
    if system:
        systems = [root / system]
    elif root.is_dir():
        systems = sorted(p for p in root.iterdir() if p.is_dir())
    else:
        systems = []

    rows: list[dict[str, Any]] = []
    for sys_dir in systems:
        registry = sys_dir / "metadata.csv"
        if not registry.is_file():
            continue
        try:
            with open(registry, newline="", encoding="utf-8", errors="replace") as fh:
                for row in csv.DictReader(fh):
                    entry = {k: (row.get(k) or "").strip() for k in _HISTORY_COLUMNS}
                    entry["system"] = sys_dir.name
                    if entry["relative_path"]:
                        entry["absolute_path"] = str((sys_dir / entry["relative_path"]).resolve())
                    else:
                        entry["absolute_path"] = str(sys_dir.resolve())
                    rows.append(entry)
        except OSError:
            continue

    return {"schema": CONTRACT_SCHEMA, "experiments": rows}


# --------------------------------------------------------------------------- #
# benchmarks (receipts) + wrappers (discovered .py files)
# --------------------------------------------------------------------------- #
def _gather_receipts(env_dir: Path) -> list[dict[str, Any]]:
    """The receipts in a folder. Raises ReceiptError for one that cannot be read or parsed."""
    from crab.setup.memory import read_receipt_file

    benchmarks: list[dict[str, Any]] = []
    for file in sorted(glob.glob(str(env_dir / "*.json"))):
        r = read_receipt_file(file)
        benchmarks.append(
            {
                "id": r.get("id", Path(file).stem),
                "type": r.get("type"),
                "target_arch": r.get("target_arch"),
                "binary_path": r.get("binary_path", ""),
                "launcher_override": r.get("launcher_override", ""),
                "hooks": r.get("hooks", {}),
            }
        )
    return benchmarks


def _wrappers_pkg_dir() -> Path | None:
    """Directory of the shared ``base`` module wrappers import (``from base import base``).

    Resolved from the installed ``crab.wrappers`` package so it works regardless
    of source/installed layout. Adding it to ``sys.path`` lets us introspect
    wrappers that subclass ``base``, mirroring how the engine loads them.
    """
    try:
        import crab.wrappers as _w

        return Path(_w.__file__).resolve().parent
    except Exception:
        return None


def _introspect_wrapper(path: Path, wrappers_root: Path) -> dict[str, Any]:
    """Best-effort metadata for one wrapper file.

    Wrappers are arbitrary user Python that may import siblings or the shared
    ``base`` module, so loading can fail. On failure we still return the file
    with ``loadable: false`` and the error, so the Author UI can list it.
    Class-level ``metadata`` is read without instantiating; ``benchmark_id``/
    ``bench_name`` are attempted in a guarded instantiation.
    """
    rel = str(path.relative_to(wrappers_root))
    entry: dict[str, Any] = {
        "file": path.name,
        "relpath": rel,
        "path": str(path),
        "group": rel.split(os.sep)[0] if os.sep in rel else "",
        "loadable": False,
        "benchmark_id": None,
        "bench_name": None,
        "metadata": [],
    }

    # Make the file's own dir (sibling imports) and the shared base package
    # importable, then clean up whatever we added.
    inject = [str(path.parent)]
    pkg = _wrappers_pkg_dir()
    if pkg is not None:
        inject.append(str(pkg))
    added = [d for d in inject if d not in sys.path]
    for d in added:
        sys.path.insert(0, d)
    mod_name = f"_crab_introspect_{path.stem}"
    try:
        spec = importlib.util.spec_from_file_location(mod_name, path)
        if spec is None or spec.loader is None:
            entry["error"] = "could not create import spec"
            return entry
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        app_cls = getattr(module, "app", None)
        if app_cls is None:
            entry["error"] = "no 'app' class"
            return entry

        entry["loadable"] = True
        meta = getattr(app_cls, "metadata", None)
        if isinstance(meta, list):
            entry["metadata"] = [
                {
                    "name": m.get("name"),
                    "unit": m.get("unit"),
                    "conv": bool(m.get("conv", False)),
                }
                for m in meta
                if isinstance(m, dict)
            ]
        # benchmark_id / bench_name often need an instance: guard it.
        try:
            inst = app_cls(0, False, "")
            bid = getattr(inst, "benchmark_id", None)
            entry["benchmark_id"] = bid if isinstance(bid, str) else None
            if hasattr(inst, "get_bench_name"):
                name = inst.get_bench_name()
                entry["bench_name"] = name if isinstance(name, str) else None
        except Exception:
            pass  # introspection-only; metadata already captured above
    except Exception as exc:  # any wrapper import error is non-fatal  # noqa: BLE001
        entry["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        sys.modules.pop(mod_name, None)
        for d in added:
            try:
                sys.path.remove(d)
            except ValueError:
                pass
    return entry


def gather_benchmarks(
    env_dir: Path | None = None, wrappers_dir: Path | None = None
) -> dict[str, Any]:
    """Installed benchmarks (receipts) + discovered wrapper files."""
    # Legacy receipts first, then local/receipts, so a local receipt wins (see setup/memory.py).
    env_dirs = (
        [Path(env_dir)]
        if env_dir
        else [_CRAB_ROOT / "config" / "environments", paths.local_path(_CRAB_ROOT, "receipts")]
    )
    if wrappers_dir:
        wdirs = [Path(wrappers_dir)]
    else:
        from crab.core import wrapper_paths

        # Same folders, same order as the engine's lookup; the first file with a relpath wins.
        wdirs = [Path(d) for d in wrapper_paths.wrapper_search_path()]

    by_id = {b["id"]: b for d in env_dirs if d.is_dir() for b in _gather_receipts(d)}
    benchmarks = [by_id[k] for k in sorted(by_id)]

    from crab.cli.wrappers_catalog import is_wrapper_relpath

    wrappers: list[dict[str, Any]] = []
    seen: set[str] = set()
    for wdir in wdirs:
        if not wdir.is_dir():
            continue
        for py in sorted(wdir.rglob("*.py")):
            if not is_wrapper_relpath(py.relative_to(wdir)):  # helpers, samples/, __pycache__
                continue
            rel = str(py.relative_to(wdir))
            if rel in seen:
                continue
            seen.add(rel)
            wrappers.append(_introspect_wrapper(py, wdir))

    return {"schema": CONTRACT_SCHEMA, "benchmarks": benchmarks, "wrappers": wrappers}


# --------------------------------------------------------------------------- #
# scheduler (Slurm commands run behind the Scheduler interface)
# --------------------------------------------------------------------------- #
def _slurm_scheduler(
    runner: CommandRunner | None,
    timed_runner: TimedRunner | None = None,
    captured_runner: CapturedRunner | None = None,
) -> SlurmScheduler:
    # A logger with no handlers writes nothing: stdout stays clean JSON.
    return SlurmScheduler(
        CrabLogger(),
        str(_CRAB_ROOT),
        runner=runner,
        timed_runner=timed_runner,
        captured_runner=captured_runner,
    )


# --------------------------------------------------------------------------- #
# nodes (sinfo)
# --------------------------------------------------------------------------- #
def gather_nodes(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
) -> dict[str, Any]:
    """Partitions and node tokens from ``sinfo``, or a local preset's hosts.

    Without `preset` (or with a Slurm one) the answer is the ``sinfo`` one, which degrades to
    ``available: false`` (with a note) when ``sinfo`` is missing or fails; a Slurm preset adds
    ``scheduler: "slurm"``. A local preset never runs ``sinfo``: it lists its hosts as
    ``hosts`` (``cores`` is null for a bare localhost) and their names as ``nodes``.

    A preset that is unknown or does not parse gives ``{"schema", "error"}``.
    """
    if preset is None:
        return {"schema": CONTRACT_SCHEMA, **_slurm_scheduler(runner).describe_nodes()}
    try:
        settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
    except (KeyError, ValueError, OSError) as exc:
        return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
    if settings.scheduler == "local":
        return {
            "schema": CONTRACT_SCHEMA,
            "available": True,
            "scheduler": "local",
            "partitions": [],
            "nodes": [host.name for host in settings.hosts],
            "hosts": [{"name": host.name, "cores": host.cores} for host in settings.hosts],
        }
    return {
        "schema": CONTRACT_SCHEMA,
        "scheduler": "slurm",
        **_slurm_scheduler(runner).describe_nodes(),
    }


# --------------------------------------------------------------------------- #
# slow facts of the cluster's configuration
# --------------------------------------------------------------------------- #
# `scontrol show config` is slow on a large cluster and changes with the administrators' hand
# only, while the queue is polled every 30 seconds by a new `crab` process each time.
_CONFIG_TTL_S = 3600
_CONFIG_CACHE = "slurm_config.json"
_CONFIG_LINE = re.compile(r"^\s*(?:PrivateData|TopologyParam)\s*=.*$", re.MULTILINE)


def _config_cache_dir(runner: CommandRunner | None, data_dir: Path | None) -> Path | None:
    """Where to keep the configuration lines: a caller with its own runner reads for itself."""
    if data_dir is not None:
        return Path(data_dir)
    return data_root() if runner is None else None


def _slurm_config(scheduler: SlurmScheduler, cache_dir: Path | None) -> str | None:
    """The lines of ``scontrol show config`` CRAB reads, or None when it cannot be read.

    A readable answer is kept for an hour in `cache_dir`, for this host only (a shared home may
    serve two clusters). A cache that cannot be read or written is ignored.
    """
    path = cache_dir / _CONFIG_CACHE if cache_dir is not None else None
    host = socket.gethostname()
    if path is not None:
        try:
            kept = json.loads(path.read_text(encoding="utf-8"))
            if kept["host"] == host and 0 <= time.time() - kept["read_at"] < _CONFIG_TTL_S:
                return str(kept["lines"])
        except (OSError, ValueError, KeyError, TypeError):
            pass
    text = scheduler.config_text()
    if text is None:
        return None
    lines = "\n".join(line.strip() for line in _CONFIG_LINE.findall(text))
    if path is not None:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
            temporary.write_text(
                json.dumps({"host": host, "read_at": time.time(), "lines": lines}),
                encoding="utf-8",
            )
            os.replace(temporary, path)
        except OSError:
            pass
    return lines


# --------------------------------------------------------------------------- #
# fabric (scontrol show topology + one grouped sinfo)
# --------------------------------------------------------------------------- #
def _fabric_unavailable(note: str) -> dict[str, Any]:
    return {"schema": CONTRACT_SCHEMA, "available": False, "note": note}


def _taken_at(now: Callable[[], datetime] | None) -> str:
    """The clock's time as ISO 8601 UTC with seconds, e.g. ``2026-01-01T00:00:00Z``."""
    moment = now() if now is not None else datetime.now(timezone.utc)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _local_profiles(settings: ExecutionSettings) -> tuple[NodeProfile, ...]:
    """One profile per distinct core count among a local preset's hosts, in host order.

    `gpus` is the number of GPUs in the preset's `topology` block (0 without one).
    """
    gpus = len(settings.topology.gpus) if settings.topology is not None else 0
    by_cores: dict[int | None, list[str]] = {}
    for host in settings.hosts:
        by_cores.setdefault(host.cores, []).append(host.name)
    return tuple(
        NodeProfile(
            id=f"p{index}",
            hosts=compress_hostlist(names),
            cpus=cores,
            memory_mb=None,
            gpus=gpus,
            gpu_type=None,
            features=(),
            partitions=(),
            source="preset",
        )
        for index, (cores, names) in enumerate(by_cores.items())
    )


def _unlisted_switch_hosts(
    switches: Mapping[str, str], profiles: Iterable[NodeProfile], lister: str
) -> list[str]:
    """A note when a switches map names hosts that no profile lists, else nothing.

    `lister` names who does not know them: "scheduler" or "preset".
    """
    known = {name for profile in profiles for name in expand_hostlist(profile.hosts)}
    extra = sum(1 for host in switches if host not in known)
    if not extra:
        return []
    hosts = "1 host" if extra == 1 else f"{extra} hosts"
    return [f"The switches map lists {hosts} that the {lister} does not list."]


_NO_ACCESS_UNKNOWN_NOTE = "Which nodes you may use is not known: a plain sinfo call failed."


def _open_hosts(text: str | None) -> list[str] | None:
    """The hosts of `sinfo -h -o %N` text, or None when there is none or it does not parse."""
    if text is None:
        return None
    try:
        return [host for line in text.split() for host in expand_hostlist(line)]
    except ValueError:
        return None


def _local_fabric(settings: ExecutionSettings) -> Fabric:
    """The fabric of a local preset: its hosts flat, or placed by its `switches` map."""
    profiles = _local_profiles(settings)
    if settings.switches:
        fabric = fabric_from_facts(
            facts_from_switch_map(dict(settings.switches)),
            profiles,
            settings.fabric_levels,
            "preset-switches",
            _unlisted_switch_hosts(settings.switches, profiles, "preset"),
        )
    else:
        fabric = flat_fabric([host.name for host in settings.hosts], profiles)
    # A local preset's hosts are the user's own; a switches map may name hosts it does not list.
    return with_access(fabric, [host.name for host in settings.hosts])


@dataclass(frozen=True)
class _SlurmFabric:
    """The fabric read from Slurm, or None with the note that says why there is none.

    `node_facts_hidden` is set when the site refuses `sinfo` to users (`PrivateData=nodes`).
    """

    fabric: Fabric | None
    node_facts_hidden: bool = False
    note: str = "sinfo is unavailable or printed no nodes."
    sinfo_text: str = ""


_HIDDEN_FABRIC_NOTE = (
    "This cluster hides node details from users (Slurm PrivateData=nodes): the map has the "
    "switch tree only. Partitions, GPUs and node states are unknown."
)
_HIDDEN_NO_TREE_NOTE = (
    "This cluster hides node details from users (Slurm PrivateData=nodes), and its switch tree "
    "could not be read either: there is nothing to map."
)
_HIDDEN_STATE_NOTE = "Only the nodes of your own jobs have a state: this cluster hides the others."
_HIDDEN_NO_QUEUE_NOTE = (
    "This cluster hides node details from users (Slurm PrivateData=nodes), and squeue failed: "
    "no node state is known."
)


def _slurm_fabric(runner: CommandRunner | None, settings: ExecutionSettings | None) -> _SlurmFabric:
    """The fabric from `scontrol` and `sinfo`; with no fabric, why.

    `sinfo` runs twice: once for every node's facts, once plain to learn which nodes are open
    to the user.

    The switch tree comes from `scontrol`, else from the preset's `switches` map, else the
    cluster is one flat group with a note. When `sinfo` is refused by the site's `PrivateData`
    the fabric is the switch tree alone, with one unknown profile.
    """
    scheduler = _slurm_scheduler(runner)
    topology_text = scheduler.topology_text()
    try:
        sinfo_text = scheduler.node_facts_text()
    except NodeFactsHidden:
        return _hidden_fabric(topology_text, settings)
    if sinfo_text is None:
        return _SlurmFabric(None)
    fabric = _fabric_from_texts(topology_text, sinfo_text, settings)
    if fabric is None:
        return _SlurmFabric(None)
    open_hosts = _open_hosts(scheduler.open_nodes_text())
    if open_hosts is None:
        fabric = replace(fabric, notes=fabric.notes + (_NO_ACCESS_UNKNOWN_NOTE,))
    return _SlurmFabric(with_access(fabric, open_hosts), sinfo_text=sinfo_text)


def _hidden_fabric(topology_text: str | None, settings: ExecutionSettings | None) -> _SlurmFabric:
    """The fabric of a cluster that hides node facts: the hosts of the switch tree, no hardware."""
    facts: TopologyFacts | None = None
    if topology_text is not None:
        try:
            facts = parse_slurm_topology(topology_text)
        except ValueError:
            facts = None
    if facts is None or not facts.chains:
        return _SlurmFabric(None, True, _HIDDEN_NO_TREE_NOTE)
    unknown = NodeProfile(
        id="p0",
        hosts=compress_hostlist(facts.chains),
        cpus=None,
        memory_mb=None,
        gpus=0,
        gpu_type=None,
        features=(),
        partitions=(),
        source="unknown",
    )
    level_names = settings.fabric_levels if settings is not None else None
    fabric = fabric_from_facts(facts, (unknown,), level_names, notes=[_HIDDEN_FABRIC_NOTE])
    return _SlurmFabric(fabric, True)


def _node_measurements(
    fabric: Fabric, local: bool, hidden: bool, sinfo_text: str, data: Path | None
) -> NodeMeasurements:
    """The node kinds of the cluster and the saved probe of each measured one (`data` None:
    a caller with its own runner and no data folder has no probes)."""
    probes = load_probes(data) if data is not None else []
    if hidden:
        return NodeMeasurements(None)
    if local:
        own = {}
        for profile in fabric.profiles:
            names = set(expand_hostlist(profile.hosts))
            entry = next((e for e in probes if e.host in names), None)
            if entry is not None:
                own[profile.id] = entry
        return NodeMeasurements(len(fabric.profiles), tuple(own.values()), own)
    kinds = kinds_from_sinfo(sinfo_text)
    measured = [measurement_for(kind, probes) for kind in kinds]
    by_profile = {}
    for profile in fabric.profiles:
        names = set(expand_hostlist(profile.hosts))
        # One profile may hold several kinds (GRES written two ways): a probe of the same key
        # wins over one of the same hardware.
        matches = [
            m
            for kind, m in zip(kinds, measured, strict=True)
            if m is not None and not names.isdisjoint(kind.hosts)
        ]
        if matches:
            by_profile[profile.id] = min(matches, key=lambda m: m.other_features).probe
    found = tuple(m.probe for m in measured if m is not None)
    return NodeMeasurements(len(kinds), found, by_profile)


def _fabric_from_texts(
    topology_text: str | None, sinfo_text: str, settings: ExecutionSettings | None
) -> Fabric | None:
    """The fabric from the two Slurm texts, or None when `sinfo` printed no node."""
    profiles = parse_sinfo_facts(sinfo_text).profiles
    if not profiles:
        return None
    level_names = settings.fabric_levels if settings is not None else None
    notes: list[str] = []
    facts: TopologyFacts | None = None
    if topology_text is not None:
        try:
            facts = parse_slurm_topology(topology_text)
        except ValueError as exc:
            notes.append(f"The scheduler's switch tree could not be read: {exc}")
        else:
            if facts.chains:
                return fabric_from_facts(facts, profiles, level_names)
    if not notes:
        notes.append("The scheduler printed no switch tree.")
    if settings is not None and settings.switches:
        notes.append("The preset's switches map stands in for it.")
        notes.extend(_unlisted_switch_hosts(settings.switches, profiles, "scheduler"))
        return fabric_from_facts(
            facts_from_switch_map(dict(settings.switches)),
            profiles,
            level_names,
            "preset-switches",
            notes,
        )
    return flat_fabric([], profiles, notes)  # the profiles hold every host


def _hidden_state(
    scheduler: SlurmScheduler, user: str, now: Callable[[], datetime] | None
) -> dict[str, Any]:
    """The node states of a cluster that hides them: only the nodes of the user's own jobs.

    Those nodes are "allocated"; every other host is absent (unknown). The answer is partial.
    """
    jobs = scheduler.own_running_jobs(user) if user else None
    if jobs is None:
        return _fabric_unavailable(_HIDDEN_NO_QUEUE_NOTE)
    busy: list[str] = []
    for job in jobs:
        try:
            busy.extend(expand_hostlist(job.nodes))
        except ValueError:
            continue
    return {
        "schema": CONTRACT_SCHEMA,
        "fabric_version": FABRIC_VERSION,
        "states": {"allocated": compress_hostlist(busy)} if busy else {},
        "taken_at": _taken_at(now),
        "partial": True,
        "node_facts": NODE_FACTS_HIDDEN,
        "note": _HIDDEN_STATE_NOTE,
    }


def gather_fabric(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    state: bool = False,
    now: Callable[[], datetime] | None = None,
    user: str | None = None,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """The cluster's switch tree and node profiles, or (`state`) its node states.

    Without `state` the answer is ``{"schema", "scheduler", "fabric"}`` where `fabric` is the
    fabric model as JSON, built from ``scontrol show topology`` and one grouped ``sinfo``; with
    no switch tree it falls back to the preset's `switches` map, then to one flat group. It
    degrades to ``available: false`` (with a note) when ``sinfo`` is missing or fails. A local
    preset never runs a Slurm command: its hosts are the fabric (flat, or placed by its
    `switches` map). The preset's `fabric_hint` and `fabric_torus_dims` (with
    `fabric_torus_wrap`) set the layout hint and the torus coordinates; torus dims too small for the hosts give an error answer. Without a
    hint, ``TopologyParam=dragonfly`` in Slurm's configuration gives the dragonfly one. `joins` and
    each group's `switch` are worked out last (`crab.core.allocation.wiring`).

    With `state` the answer is ``{"schema", "fabric_version", "states", "taken_at"}``: one
    ``sinfo`` call, a compressed hostlist per state bucket (empty buckets absent) and the time
    from `now` (UTC, seconds). A local preset has no states: ``states`` is empty, with a note.

    A cluster can hide node details from users (Slurm ``PrivateData=nodes``: ``sinfo`` is refused
    with "Access/permission denied"). The static answer is then built from ``scontrol show
    topology`` alone: every host has one unknown profile (no partition, GPUs or hardware), the
    answer carries ``"node_facts": "hidden"`` and a note, and when the tree is unreadable too it
    is ``available: false`` with a note naming both causes. The ``state`` answer then lists only
    the nodes of `user`'s own running jobs (login user by default) as "allocated", with
    ``"partial": true``, ``"node_facts": "hidden"`` and a note.

    A preset that is unknown or does not parse gives ``{"schema", "error"}``.
    """
    settings: ExecutionSettings | None = None
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
    is_local = settings is not None and settings.scheduler == "local"

    if state:
        if is_local:
            return {
                "schema": CONTRACT_SCHEMA,
                "fabric_version": FABRIC_VERSION,
                "states": {},
                "taken_at": _taken_at(now),
                "note": "A local preset has no node state.",
            }
        scheduler = _slurm_scheduler(runner)
        try:
            sinfo_text = scheduler.node_facts_text()
        except NodeFactsHidden:
            return _hidden_state(scheduler, user if user is not None else _login_user(), now)
        states = parse_sinfo_facts(sinfo_text).states if sinfo_text is not None else {}
        if not states:
            return _fabric_unavailable("sinfo is unavailable or printed no nodes.")
        return {
            "schema": CONTRACT_SCHEMA,
            "fabric_version": FABRIC_VERSION,
            "states": states,
            "taken_at": _taken_at(now),
        }

    scheduler_name = "local" if is_local else "slurm"
    hidden = False
    sinfo_text = ""
    hint_source = "preset" if settings is not None and settings.fabric_hint else None
    if settings is not None and is_local:
        fabric: Fabric | None = _local_fabric(settings)
    else:
        read = _slurm_fabric(runner, settings)
        fabric, hidden, sinfo_text = read.fabric, read.node_facts_hidden, read.sinfo_text
        if fabric is None:
            return _fabric_unavailable(read.note)
    if fabric is None:
        return _fabric_unavailable("sinfo is unavailable or printed no nodes.")
    if settings is not None:
        try:
            wrap = settings.fabric_torus_wrap
            fabric = with_layout_hint(
                fabric,
                settings.fabric_hint,
                settings.fabric_torus_dims,
                torus_wrap=True if wrap is None else wrap,
            )
        except ValueError as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
        fabric = with_physical(fabric, settings.fabric_physical)
    if fabric.source == "slurm-topology" and (settings is None or settings.fabric_hint is None):
        config = _slurm_config(_slurm_scheduler(runner), _config_cache_dir(runner, data_dir))
        if config is not None and says_dragonfly(config):
            fabric = with_layout_hint(fabric, "dragonfly", source="scheduler")
            hint_source = "scheduler"
    fabric = with_joins(fabric)
    answer: dict[str, Any] = {
        "schema": CONTRACT_SCHEMA,
        "scheduler": scheduler_name,
        "fabric": fabric_to_json(fabric),
    }
    # Beside the model, not part of its hash: a new measurement changes no wiring.
    nodes = _node_measurements(
        fabric, is_local, hidden, sinfo_text, _config_cache_dir(runner, data_dir)
    )
    ports = profile_ports(fabric, nodes.by_profile)
    for profile in answer["fabric"]["profiles"]:
        if profile["id"] in ports:
            profile["network_ports"] = ports[profile["id"]]
    answer["fabric"]["facts"] = fabric_facts(
        fabric, hint_source, nodes, hidden, is_local, bool(ports)
    )
    if hidden:
        answer["node_facts"] = NODE_FACTS_HIDDEN
    return answer


# --------------------------------------------------------------------------- #
# node detail (one node: its sinfo profile, preset topology and best probe)
# --------------------------------------------------------------------------- #
def data_root() -> Path:
    """The ``data/`` folder under the CRAB root: where experiment data and the probe cache live."""
    return _CRAB_ROOT / "data"


def node_profile_key(host: str, runner: CommandRunner | None = None) -> str | None:
    """The hardware profile key of a node from one ``sinfo`` call, or None when sinfo cannot say.

    Two nodes with the same key are the same hardware: a cached probe of one stands in for the other.
    """
    try:
        text = _slurm_scheduler(runner).node_line(host)
    except NodeFactsHidden:
        return None
    line = parse_node_line(host, text) if text else None
    return line.profile_key() if line is not None else None


def _run_local_probe(argv: list[str], timeout: float) -> str:
    """Run `argv` here and return its stdout (a local preset's live probe)."""
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=True).stdout


def gather_node_detail(
    host: str,
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    now: Callable[[], datetime] | None = None,
    data_dir: Path | None = None,
    timed_runner: TimedRunner | None = None,
    local_runner: Callable[[list[str], float], str] | None = None,
    this_host: str | None = None,
    user: str | None = None,
    timeout: float = PROBE_TIMEOUT_S,
) -> dict[str, Any]:
    """One node in detail: the answer of ``crab fabric --node HOST --json``.

    The answer is ``{"schema", "node_detail_version", "host", "available", "state", "profile",
    "job", "topology", "probe", "sources", "probed_at", "notes"}``; see
    `crab.core.allocation.node_detail`. On Slurm the profile and state come from one ``sinfo``,
    and the live probe runs through the user's own running job on the node (never a new job),
    falling back to the probe cache under ``<data>/probes``. A local preset takes the profile from
    its hosts and probes live only when `host` is this machine. `topology` is the preset's own
    `topology` block, or null; a block whose GPU or CPU numbers the node's facts contradict is
    left out with a note. With no probe at all, the documented `topology` of the node's leaf
    in the preset's `fabric_physical` answers instead, with source ``documented`` (one more
    ``scontrol show topology`` call on Slurm, to find the leaf).

    `data_dir` is the ``data/`` folder (default: ``<crab_root>/data``); `local_runner` and
    `timed_runner` run the local probe and ``srun``; `this_host` is this machine's name; `user` is
    the login name whose job to look for (default: the login user).

    On a cluster that hides node details from users (Slurm ``PrivateData=nodes``) the answer has
    ``"node_facts": "hidden"`` and its profile comes from the probe (see `slurm_node_detail`).

    A host that is not a plain node name, or a preset that is unknown or does not parse, gives
    ``{"schema", "error"}``.
    """
    if not valid_host(host):
        return {"schema": CONTRACT_SCHEMA, "error": f"{host!r} is not a node name."}
    settings: ExecutionSettings | None = None
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
    topology = (
        topology_to_json(settings.topology)
        if settings is not None and settings.topology is not None
        else None
    )
    taken_at = _taken_at(now)
    root = Path(data_dir) if data_dir is not None else data_root()
    scheduler = _slurm_scheduler(runner, timed_runner)
    documented = _documented_lookup(settings, host, scheduler)
    if settings is not None and settings.scheduler == "local":
        return local_node_detail(
            host,
            {entry.name: entry.cores for entry in settings.hosts},
            len(settings.topology.gpus) if settings.topology is not None else 0,
            this_host if this_host is not None else socket.gethostname(),
            local_runner if local_runner is not None else _run_local_probe,
            root,
            topology,
            taken_at,
            CONTRACT_SCHEMA,
            timeout,
            documented,
        )
    return slurm_node_detail(
        host,
        scheduler,
        root,
        topology,
        taken_at,
        CONTRACT_SCHEMA,
        user if user is not None else _login_user(),
        timeout,
        documented,
    )


def _documented_lookup(
    settings: ExecutionSettings | None, host: str, scheduler: SlurmScheduler
) -> Documented | None:
    """A lookup of the documented `topology` of the leaf `host` is under, or None to skip it.

    There is one only when the preset's `fabric_physical` has a kind with a `topology`. The
    lookup runs only when no probe answered; on Slurm it reads `scontrol show topology` once.
    """
    physical = settings.fabric_physical if settings is not None else None
    if settings is None or physical is None or not any(k.topology for k in physical.kinds):
        return None

    def lookup() -> dict[str, Any] | None:
        if settings.scheduler == "local":
            fabric: Fabric | None = _local_fabric(settings)
        else:
            text = scheduler.topology_text()
            try:
                facts = parse_slurm_topology(text) if text is not None else None
            except ValueError:
                facts = None
            fabric = fabric_from_facts(facts) if facts is not None and facts.chains else None
        if fabric is None:
            return None
        name = short_name(host)
        for group in fabric.groups:
            if group.level != 0 or name not in expand_hostlist(group.hosts):
                continue
            index = physical.kind_index(0, group.id, group.hosts)
            topology = physical.kinds[index].topology if index is not None else None
            return topology_to_json(topology) if topology is not None else None
        return None

    return lookup


# --------------------------------------------------------------------------- #
# jobs (the cluster queue: one squeue, one scontrol show config)
# --------------------------------------------------------------------------- #
def _login_user() -> str:
    """The login name of the user running CRAB: the password database first, then `getpass`.

    Empty text when neither knows it.
    """
    try:
        return pwd.getpwuid(os.getuid()).pw_name
    except (KeyError, OSError):
        pass
    try:
        return getpass.getuser()
    except (KeyError, OSError):
        return ""


def _queue_visibility(scheduler: SlurmScheduler, mine: bool, cache_dir: Path | None) -> str:
    """What the queue call could see: "mine", "own" (site hides other users' jobs), "all", "unknown"."""
    if mine:
        return "mine"
    config = _slurm_config(scheduler, cache_dir)
    hidden = private_data_hides_jobs(config) if config is not None else None
    if hidden is None:
        return "unknown"
    return "own" if hidden else "all"


def gather_jobs(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    mine: bool = False,
    user: str | None = None,
    now: Callable[[], datetime] | None = None,
    usage: bool = False,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """The cluster's running and pending jobs from one ``squeue`` call.

    The answer is ``{"schema", "queue_version", "generated_at", "user", "visibility", "running",
    "pending", "counts", "skipped"}``; see `crab.core.allocation.queue` for the job fields.
    `user` is the current user (the login user by default): it marks the jobs that are `mine`,
    and with `mine` it narrows the ``squeue`` call to that user (visibility ``"mine"``).
    Otherwise ``scontrol show config`` tells whether the site hides other users' jobs
    (``PrivateData`` lists `jobs`: visibility ``"own"``; unreadable: ``"unknown"``; else
    ``"all"``). The call is made once an hour and kept under `data_dir`, not on every poll.

    With `usage`, each of the user's own running jobs (at most 16) also gets ``usage`` (``steps``:
    ``step``, ``ave_cpu_s``, ``max_rss_bytes`` from ``sstat``) and ``energy_j`` (from ``sacct``).
    A read the site refuses or that prints nothing leaves its key out of that job.

    A missing or failing ``squeue`` gives ``available: false`` with a note, and a local preset
    (no Slurm) ``available: false`` too, without running any command. A preset that is unknown
    or does not parse gives ``{"schema", "error"}``.
    """
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
        if settings.scheduler == "local":
            return _fabric_unavailable("local cluster: no queue")
    current_user = user if user is not None else _login_user()
    if mine and not current_user:
        return _fabric_unavailable("cannot determine the login name")
    scheduler = _slurm_scheduler(runner)
    text = scheduler.queue_text(current_user if mine else None)
    if text is None:
        return _fabric_unavailable("squeue is unavailable or failed.")
    visibility = _queue_visibility(scheduler, mine, _config_cache_dir(runner, data_dir))
    queue = parse_squeue(text, current_user)
    payload = queue_to_json(queue, current_user, visibility, _taken_at(now))
    if usage:
        _add_usage(scheduler, queue, payload["running"])
    return {"schema": CONTRACT_SCHEMA, **payload}


_USAGE_JOB_LIMIT = 16


def _add_usage(scheduler: SlurmScheduler, queue: Queue, running: list[dict[str, Any]]) -> None:
    """Put `usage` and `energy_j` on the user's own running jobs of the payload, where readable.

    `sstat` and `sacct` run once per job. A site that refuses either, a missing command or an
    empty answer leaves that key out; the rest of the answer is unchanged.
    """
    by_id = {job["id"]: job for job in running}
    asked = 0
    for job in queue.running:
        if not job.mine or "+" in job.id or "[" in job.id or asked >= _USAGE_JOB_LIMIT:
            continue
        asked += 1
        entry = by_id[job.id]
        try:
            steps = parse_sstat(scheduler.job_usage_text(job.id))
        except (OSError, subprocess.SubprocessError):
            steps = []
        if steps:
            entry["usage"] = {"steps": steps}
        try:
            joules = parse_energy(scheduler.job_energy_text(job.id), job.id)
        except (OSError, subprocess.SubprocessError):
            joules = None
        if joules is not None:
            entry["energy_j"] = joules


# --------------------------------------------------------------------------- #
# pulse (sdiag + scontrol show partition) and forecast (sbatch --test-only)
# --------------------------------------------------------------------------- #
_FORECAST_TIMEOUT_S = 30.0


def _first_line(text: str | None) -> str:
    for line in (text or "").splitlines():
        if line.strip():
            return line.strip()
    return ""


def _read_reason(command: str, error: Exception) -> str:
    """One line that says why a read gave nothing: denied by the site, failed, slow or missing."""
    if isinstance(error, subprocess.CalledProcessError):
        if is_denied(error):
            return f"{command} was denied by the site (access/permission denied)"
        first = _first_line(error.stderr if isinstance(error.stderr, str) else None)
        return (
            f"{command} failed: {first}"
            if first
            else f"{command} exited with code {error.returncode}"
        )
    if isinstance(error, subprocess.TimeoutExpired):
        return f"{command} did not answer in time"
    return f"{command} is not available"


def gather_pulse(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    now: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """The machine's pulse: whole-machine job counters and each partition's totals.

    The answer is ``{"schema", "pulse_version", "taken_at", "pulse", "partitions", "reasons"}``:
    `pulse` is read from ``sdiag`` and `partitions` from ``scontrol show partition`` (see
    `crab.core.allocation.pulse`). The two parts are independent: one the site refuses, that is
    missing or that prints nothing is ``null``, with a one-line reason under its name in
    `reasons`. A local preset has no scheduler: ``available: false`` with a note, no command run.
    A preset that is unknown or does not parse gives ``{"schema", "error"}``.
    """
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
        if settings.scheduler == "local":
            return _fabric_unavailable("local cluster: no scheduler pulse")
    scheduler = _slurm_scheduler(runner)
    reasons: dict[str, str] = {}
    pulse: dict[str, Any] | None = None
    try:
        pulse = parse_sdiag(scheduler.sdiag_text())
        if pulse is None:
            reasons["pulse"] = "sdiag printed nothing readable"
    except (OSError, subprocess.SubprocessError) as exc:
        reasons["pulse"] = _read_reason("sdiag", exc)
    partitions: list[dict[str, Any]] | None = None
    try:
        partitions = parse_partitions(scheduler.partition_text()) or None
        if partitions is None:
            reasons["partitions"] = "scontrol show partition printed no partition"
    except (OSError, subprocess.SubprocessError) as exc:
        reasons["partitions"] = _read_reason("scontrol show partition", exc)
    return {
        "schema": CONTRACT_SCHEMA,
        "pulse_version": PULSE_VERSION,
        "taken_at": _taken_at(now),
        "pulse": pulse,
        "partitions": partitions,
        "reasons": reasons,
    }


def _forecast_shape(
    config: str | None, settings: ExecutionSettings | None, preset: str | None
) -> ForecastShape:
    """The shape a run config (with the preset's sbatch directives) or the preset alone gives.

    Raises:
        ValueError: the config cannot be read, is not a JSON object, or has no `global_options`.
    """
    if config is None:
        if preset is None:
            return ForecastShape()
        from crab.cli.orchestrator import load_environment_config

        sbatch = load_environment_config(preset)["sbatch"]
        return shape_from_directives(str(item) for item in sbatch)
    from crab.cli import validate

    loaded = validate._load_config(config)
    if isinstance(loaded, str):
        raise ValueError(loaded)
    options = loaded.get("global_options") if isinstance(loaded, dict) else None
    if not isinstance(options, dict):
        raise ValueError(f"{config}: the config has no global_options")
    if preset is not None:
        validate._preset_settings(loaded, preset)  # puts the preset's sbatch in `system_sbatch`
    lines = _slurm_scheduler(None).generate_header(options, "")
    return shape_from_directives(lines)


def gather_forecast(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    now: Callable[[], datetime] | None = None,
    captured_runner: CapturedRunner | None = None,
    config: str | None = None,
    nodes: int | None = None,
    gpus_per_node: int | None = None,
    time: str | None = None,
    qos: str | None = None,
    account: str | None = None,
    partition: str | None = None,
    exclusive: bool | None = None,
) -> dict[str, Any]:
    """Where and when a job shape would start, from ``sbatch --test-only``. Submits nothing.

    The shape is the run `config`'s (its ``global_options`` with the preset's sbatch directives,
    as ``crab run`` builds the header), or the preset's sbatch directives alone; the flags
    (`nodes`, `gpus_per_node`, `time`, `qos`, `account`, `partition`, `exclusive`) are put over
    it. The answer is ``{"schema", "forecast_version", "taken_at", "shape", "start", "nodes",
    "hostlist", "partition", "processors", "refused"}``: `start` is ISO 8601 with the cluster's
    offset, `nodes` the host names Slurm would pick, and `refused` is one line when Slurm
    refuses the request or cannot be asked (the other keys are then empty). A refusal is a normal
    answer. An unreadable config, a bad value or an unknown preset gives ``{"schema", "error"}``
    and runs nothing; a local preset gives ``available: false``.
    """
    settings: ExecutionSettings | None = None
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
        if settings.scheduler == "local":
            return _fabric_unavailable("local cluster: no forecast")
    try:
        shape = with_overrides(
            _forecast_shape(config, settings, preset),
            nodes=nodes,
            gpus_per_node=gpus_per_node,
            time=time,
            qos=qos,
            account=account,
            partition=partition,
            exclusive=exclusive,
        )
        argv = forecast_argv(shape)
    except (KeyError, ValueError, OSError) as exc:
        return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
    scheduler = _slurm_scheduler(runner, captured_runner=captured_runner)
    try:
        answer = parse_test_only(*scheduler.test_only(argv, _FORECAST_TIMEOUT_S))
    except subprocess.TimeoutExpired:
        answer = refused_answer("sbatch --test-only did not answer in time")
    except OSError:
        answer = refused_answer("sbatch is not available")
    return {
        "schema": CONTRACT_SCHEMA,
        "forecast_version": FORECAST_VERSION,
        "taken_at": _taken_at(now),
        "shape": shape_to_json(shape),
        **answer,
    }


# --------------------------------------------------------------------------- #
# traffic (the NIC counters of the nodes of the user's own running jobs)
# --------------------------------------------------------------------------- #
def gather_traffic(
    runner: CommandRunner | None = None,
    preset: str | None = None,
    crab_root: Path | None = None,
    interval_s: float = DEFAULT_INTERVAL_S,
    user: str | None = None,
    now: Callable[[], datetime] | None = None,
    timed_runner: TimedRunner | None = None,
) -> dict[str, Any]:
    """Measured network traffic: the answer of ``crab traffic --json``.

    On Slurm, one ``srun --overlap`` step runs inside each running job of `user` (the login user
    by default; at most 16 jobs, largest first, never a new job) and reads the NIC counters of
    every node of the job twice, `interval_s` seconds apart. The answer is ``{"schema",
    "traffic_version", "generated_at", "interval_s", "measured", "hosts", "links",
    "links_source", "links_generated_at", "links_stale", "failed", "skipped_jobs", "notes"}``; see
    `crab.core.allocation.traffic`. A user with no running job gets ``measured: false`` and a
    note, and no ``srun`` runs. When the preset sets `fabric_counters`, the admin file of
    per-link loads is read and passed through as `links`.

    A local preset has no jobs to measure: ``available: false`` with a note. A preset that is
    unknown or does not parse gives ``{"schema", "error"}``. `runner` runs ``squeue``,
    `timed_runner` runs ``srun``.
    """
    settings: ExecutionSettings | None = None
    if preset is not None:
        try:
            settings = _preset_settings(preset, Path(crab_root) if crab_root else _CRAB_ROOT)
        except (KeyError, ValueError, OSError) as exc:
            return {"schema": CONTRACT_SCHEMA, "error": _error_text(exc)}
        if settings.scheduler == "local":
            return _fabric_unavailable("local cluster: no job network traffic is measured")
    current_user = user if user is not None else _login_user()
    if not current_user:
        return _fabric_unavailable("cannot determine the login name")
    moment = now() if now is not None else datetime.now(timezone.utc)
    admin = (
        read_admin_links(settings.fabric_counters, moment)
        if settings is not None and settings.fabric_counters is not None
        else None
    )
    scheduler = _slurm_scheduler(runner, timed_runner)
    running = scheduler.own_running_jobs(current_user)
    notes: list[str] = []
    measurement = None
    if running is None:
        notes.append("No measurement: squeue is unavailable or failed.")
    elif not running:
        notes.append("No measurement: no running job of yours.")
    else:
        measurement = measure_jobs(scheduler, running, interval_s)
    return {
        "schema": CONTRACT_SCHEMA,
        **traffic_payload(_taken_at(lambda: moment), interval_s, measurement, admin, notes),
    }


# --------------------------------------------------------------------------- #
# status and cancel (`local-<n>` ids are local jobs, all-digit ids are Slurm jobs)
# --------------------------------------------------------------------------- #
def _job_dicts(scheduler: Scheduler, ids: list[str]) -> list[dict[str, Any]]:
    """The scheduler's job states as contract dicts, in input order."""
    jobs: list[dict[str, Any]] = []
    for status in scheduler.status(ids):
        job: dict[str, Any] = {"job_id": status.job_id, "state": status.state}
        if status.exit_code is not None:
            job["exit_code"] = status.exit_code
        job["source"] = status.source
        jobs.append(job)
    return jobs


def _unresolved_job(job_id: str, source: str, error: ValueError) -> dict[str, Any]:
    """A job the call could not resolve: UNKNOWN plus the reason, so the batch still answers."""
    return {"job_id": job_id, "state": "UNKNOWN", "source": source, "error": str(error)}


def gather_status(
    job_ids: list[str], runner: CommandRunner | None = None, crab_root: Path | None = None
) -> dict[str, Any]:
    """Current state of the given job ids.

    Each id is routed by its shape: `local-<n>` is resolved by the local scheduler (a preset with
    `scheduler: "local"`), all digits is asked of the Slurm scheduler (``squeue`` first, then
    ``sacct`` for ids not in the queue). A local id with no record reports ``state: "UNKNOWN"``.

    An id of any other shape, or a local record that cannot be used (written on another host,
    malformed), reports ``state: "UNKNOWN"`` with an additive ``error`` message (``source`` is
    ``"invalid"`` for a bad id, ``"local"`` for a bad record) rather than failing the whole call.
    """
    root = Path(crab_root) if crab_root else _CRAB_ROOT
    local = LocalScheduler(CrabLogger(), str(root))

    states: dict[str, dict[str, Any]] = {}
    slurm_ids: list[str] = []
    for jid in job_ids:
        try:
            kind = route(jid)
        except ValueError as exc:
            states[jid] = _unresolved_job(jid, "invalid", exc)
            continue
        if kind == "slurm":
            slurm_ids.append(jid)
            continue
        try:
            [states[jid]] = _job_dicts(local, [jid])
        except ValueError as exc:
            states[jid] = _unresolved_job(jid, "local", exc)
    if slurm_ids:
        for job in _job_dicts(_slurm_scheduler(runner), slurm_ids):
            states[job["job_id"]] = job

    return {"schema": CONTRACT_SCHEMA, "jobs": [states[j] for j in job_ids]}


def gather_cancel(
    job_id: str, runner: CommandRunner | None = None, crab_root: Path | None = None
) -> dict[str, Any]:
    """Cancel a job by id.

    A `local-<n>` id is cancelled locally (a preset with `scheduler: "local"`); an all-digit id
    goes through the real ``scancel`` path.

    A missing/already-terminal job, an id of any other shape and a local record that cannot be
    used (written on another host, malformed) report ``cancelled: false`` with a ``detail`` hint
    rather than raising, so the web backend can show it without treating "nothing to cancel" as
    a request failure. ``scancel`` is never run for an id that is not all digits.
    """
    root = Path(crab_root) if crab_root else _CRAB_ROOT
    try:
        if route(job_id) == "local":
            result = LocalScheduler(CrabLogger(), str(root)).cancel(job_id)
        else:
            result = _slurm_scheduler(runner).cancel(job_id)
    except ValueError as exc:
        result = CancelResult(False, str(exc))
    return {
        "schema": CONTRACT_SCHEMA,
        "job_id": job_id,
        "cancelled": result.cancelled,
        "detail": result.detail,
    }


# --------------------------------------------------------------------------- #
# logs (slurm_output.log / slurm_error.log in a job's data_dir)
# --------------------------------------------------------------------------- #
_LOG_FILENAMES = {"stdout": "slurm_output.log", "stderr": "slurm_error.log"}
_DEFAULT_LOG_MAX_BYTES = 200_000


def _read_log_tail(path: Path, max_bytes: int) -> dict[str, Any]:
    if not path.is_file():
        return {"path": str(path), "exists": False, "content": "", "truncated": False}
    size = path.stat().st_size
    truncated = size > max_bytes
    with open(path, "rb") as fh:
        if truncated:
            fh.seek(size - max_bytes)
        raw = fh.read()
    return {
        "path": str(path),
        "exists": True,
        "content": raw.decode("utf-8", "replace"),
        "truncated": truncated,
    }


def gather_logs(data_dir: str | Path, max_bytes: int = _DEFAULT_LOG_MAX_BYTES) -> dict[str, Any]:
    """Read a job's captured stdout/stderr from its data directory.

    The engine writes ``slurm_output.log``/``slurm_error.log`` directly into a
    job's data_dir (``core/engine.py``'s sbatch header sets ``--output``/
    ``--error`` to those exact paths), so this reads them by fixed name rather
    than deriving a naming convention. Each side is capped to its last
    ``max_bytes`` so a runaway log can't hang the request. A file that hasn't
    been written yet (job not started, or no stderr produced) reports
    ``exists: false`` rather than raising.
    """
    base = Path(data_dir)
    return {
        "schema": CONTRACT_SCHEMA,
        "data_dir": str(base),
        "stdout": _read_log_tail(base / _LOG_FILENAMES["stdout"], max_bytes),
        "stderr": _read_log_tail(base / _LOG_FILENAMES["stderr"], max_bytes),
    }


_RUN_RECORD_FILENAME = "crab_run.json"
_RUN_RECORD_MAX_BYTES = 4_000_000


def gather_layout_record(
    data_dir: str | Path, max_bytes: int = _RUN_RECORD_MAX_BYTES
) -> dict[str, Any]:
    """Read the ``layout`` record the engine saved in a job's ``crab_run.json``.

    ``layout`` is the record as written (``core/engine.py``'s ``_layout_record``), or None
    when there is nothing to show. A job folder without the file, or a file without a
    ``layout`` key, is normal (the job used no ``layout``) and gives ``note: None``. A file
    that is too big, cannot be read or is not a JSON object gives ``layout: None`` and a
    ``note`` saying why; none of these raises, so a caller can treat a missing placement as
    an ordinary answer.
    """
    base = Path(data_dir)
    path = base / _RUN_RECORD_FILENAME
    result: dict[str, Any] = {
        "schema": CONTRACT_SCHEMA,
        "data_dir": str(base),
        "layout": None,
        "note": None,
    }
    if not path.is_file():
        return result
    try:
        size = path.stat().st_size
        if size > max_bytes:
            result["note"] = f"{_RUN_RECORD_FILENAME} is {size} bytes, over the {max_bytes} limit"
            return result
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        result["note"] = f"{_RUN_RECORD_FILENAME} could not be read: {exc}"
        return result
    if not isinstance(record, dict):
        result["note"] = f"{_RUN_RECORD_FILENAME} is not a JSON object"
        return result
    layout = record.get("layout")
    if layout is None:
        return result
    if not isinstance(layout, dict):
        result["note"] = f"the layout in {_RUN_RECORD_FILENAME} is not a JSON object"
        return result
    result["layout"] = layout
    return result


def gather_experiment_logs(
    data_dir: str | Path, experiment_name: str, max_bytes: int = _DEFAULT_LOG_MAX_BYTES
) -> dict[str, Any]:
    """Read one experiment's per-app error logs from its directory.

    ``ExperimentRunner.execute`` writes ``error_app_<id>.log`` directly into the
    experiment's own directory (``<data_dir>/<experiment_name>``) whenever an
    app exits non-zero (``runner.py:344-350``): never on success. Unlike
    ``gather_logs``, a missing experiment directory raises rather than
    degrading gracefully: the caller always derives ``experiment_name`` from a
    real ``crab history`` row, so a missing directory means the wrong
    data_dir/name was passed, not "no errors yet": collapsing that into an
    empty list would silently hide the mistake.
    """
    exp_dir = Path(data_dir) / experiment_name
    if not exp_dir.is_dir():
        raise FileNotFoundError(
            f"No experiment directory named {experiment_name!r} under {data_dir}."
        )
    files = [
        {"app_id": p.stem.removeprefix("error_app_"), **_read_log_tail(p, max_bytes)}
        for p in sorted(exp_dir.glob("error_app_*.log"))
    ]
    return {"schema": CONTRACT_SCHEMA, "data_dir": str(exp_dir), "files": files}


# --------------------------------------------------------------------------- #
# output helper
# --------------------------------------------------------------------------- #
def emit(data: Any, as_json: bool, human: Callable[[Any], None]) -> None:
    """Print ``data`` as JSON (machine) or via ``human`` (terminal)."""
    if as_json:
        print(json.dumps(data, indent=2))
    else:
        human(data)
