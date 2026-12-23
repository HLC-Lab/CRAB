"""``/api/remotes``: manage cluster profiles and live connections.

Connecting opens (or reuses) the SSH/local transport and checks for CRAB with
``crab info --json``, so the UI gets the remote's version and presets in one
round-trip. A missing CRAB is reported as ``crab_installed: false`` (an expected
state that the UI turns into a guided install), not an error: only a real
SSH/auth/connection failure surfaces as the error envelope.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Any, TypeVar

from fastapi import APIRouter, Request
from pydantic import BaseModel, ValidationError

from crab.cli.progress import stage
from crab.core.allocation.forecast import ForecastShape, forecast_argv, with_overrides
from crab.core.allocation.node_detail import PROBE_TIMEOUT_S, valid_host
from crab.core.allocation.traffic import DEFAULT_INTERVAL_S, total_timeout_s
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CONNECT_TIMEOUT_S, CmdResult, Transport
from crab.web.errors import (
    ConflictError,
    ContractError,
    CrabOutdatedError,
    InputError,
    RemoteCommandError,
    RemoteConnectionError,
)
from crab.web.models.fabric import FabricAnswer, FabricStateAnswer, NodeDetailAnswer
from crab.web.models.layout_preview import LayoutPreviewAnswer, LayoutPreviewRequest
from crab.web.models.pulse import ForecastAnswer, PulseAnswer
from crab.web.models.queue import QueueAnswer
from crab.web.models.traffic import TrafficAnswer
from crab.web.progress import watching
from crab.web.queue_delta import QueueSnapshots
from crab.web.remoteops.bootstrap import DETECT_TIMEOUT_S, DetectResult, detect
from crab.web.remoteops.crab_cli import (
    RemotePath,
    build_crab_command,
    check_schema,
    output_tail,
    parse_crab_json,
    run_crab_json,
)
from crab.web.remoteops.transfer import stage_config
from crab.web.store.cache import LocalCache
from crab.web.store.profiles import Profile, ProfileStore, duplicate_name_message

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/remotes", tags=["remotes"])


class ConnectRequest(BaseModel):
    password: str | None = None


def _store(request: Request) -> ProfileStore:
    return ProfileStore(request.app.state.settings)


def _manager(request: Request) -> ConnectionManager:
    manager = getattr(request.app.state, "manager", None)
    if manager is None:
        raise RemoteConnectionError("Connection manager is not initialised.")
    return manager


class StageOut(BaseModel):
    """One slow step of an operation: elapsed time is `now - started_at`, never sent."""

    stage: str
    label: str
    waiting_for: str
    started_at: float
    timeout_s: float | None = None


class ProgressResponse(BaseModel):
    now: float
    stages: list[StageOut]


class RemoteListItem(Profile):
    """A profile annotated with its live connection state."""

    connected: bool = False


@router.get("")
async def list_remotes(request: Request) -> list[RemoteListItem]:
    manager = getattr(request.app.state, "manager", None)
    return [
        RemoteListItem(
            **profile.model_dump(),
            connected=bool(manager and manager.is_connected(profile.name)),
        )
        for profile in _store(request).list()
    ]


@router.post("", status_code=201)
async def add_remote(profile: Profile, request: Request) -> Profile:
    return _store(request).add(profile)


@router.put("/{name}")
async def update_remote(name: str, profile: Profile, request: Request) -> Profile:
    store = _store(request)
    if profile.name != name:
        # Renaming: the new name must be free, and any live connection is keyed
        # by the old name: close it so it can't linger unreachable.
        if any(p.name == profile.name for p in store.list()):
            raise ConflictError(duplicate_name_message(profile.name))
        updated = store.update(name, profile)
        manager = getattr(request.app.state, "manager", None)
        if manager:
            await manager.disconnect(name)
        return updated
    return store.update(name, profile)


@router.delete("/{name}", status_code=204)
async def remove_remote(name: str, request: Request) -> None:
    manager = getattr(request.app.state, "manager", None)
    if manager:
        await manager.disconnect(name)
    _store(request).remove(name)


@router.post("/{name}/connect")
async def connect_remote(name: str, request: Request, body: ConnectRequest | None = None) -> dict:
    profile = _store(request).get(name)
    manager = _manager(request)
    password = body.password if body else None
    with watching(request, name):
        transport = await _open_transport(manager, profile, password)
        # `detect` returns gracefully when CRAB is absent (no exception, no warning
        # log); a real connection drop/timeout still raises. Then the transport is
        # closed, so the cluster is not left listed as connected while nothing works.
        result = await _check_crab(manager, name, transport, profile)
    manager.set_crab_version(name, (result.info or {}).get("crab_version"))
    manager.set_fabric_digests(name, result.info)
    return {
        "connected": True,
        "info": result.info,
        "crab_installed": result.installed,
        "reason": result.reason,
        "skew": result.skew,
    }


async def _open_transport(
    manager: ConnectionManager, profile: Profile, password: str | None
) -> Transport:
    """Open (or reuse) the transport; an SSH profile shows the connection as a stage."""
    if profile.is_local():
        return await manager.connect(profile, password=password)
    where = f"{profile.host}:{profile.port}"
    with stage(
        "ssh-connect",
        "Connecting to the cluster",
        f"the login node ({where}) to accept the connection and your credentials",
        CONNECT_TIMEOUT_S,
    ):
        return await manager.connect(profile, password=password)


async def _check_crab(
    manager: ConnectionManager, name: str, transport: Transport, profile: Profile
) -> DetectResult:
    try:
        with stage(
            "crab-check",
            "Checking CRAB on the cluster",
            "`crab info --json` to report CRAB's version and presets",
            DETECT_TIMEOUT_S,
        ):
            return await detect(transport, profile)
    except Exception:
        try:
            await manager.disconnect(name)
        except Exception:
            logger.warning("Closing the transport of '%s' failed after a failed check.", name)
        raise


@router.get("/{name}/progress")
async def remote_progress(name: str, request: Request) -> ProgressResponse:
    """The slow steps running now for this remote, and the server clock to read them against.

    An unknown name or an idle remote answers an empty list. The UI polls this while a connect,
    install or other slow call is in flight.
    """
    board = request.app.state.progress
    return ProgressResponse(
        now=board.now(),
        stages=[StageOut(**asdict(s)) for s in board.snapshot(name)],
    )


@router.post("/{name}/disconnect", status_code=204)
async def disconnect_remote(name: str, request: Request) -> None:
    manager = getattr(request.app.state, "manager", None)
    if manager:
        await manager.disconnect(name)


def _live_transport(name: str, request: Request) -> Transport:
    """The remote's existing live transport, or a clean error if not connected.

    Uses the already-open connection (no implicit reconnect) so introspection
    calls require the user to have connected the cluster first.
    """
    transport = _manager(request).get(name)
    if transport is None:
        raise RemoteConnectionError(
            f"'{name}' is not connected. Connect the cluster first, then retry."
        )
    return transport


@router.get("/{name}/benchmarks")
async def remote_benchmarks(name: str, request: Request) -> dict:
    """`crab list-benchmarks --json` on the connected cluster (for the wrapper picker).

    Introspection runs every wrapper module on the login node, so allow a generous
    timeout; the contract degrades unloadable wrappers gracefully rather than failing.
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    with (
        watching(request, name),
        stage(
            "benchmarks",
            "Listing the benchmarks",
            "`crab list-benchmarks --json` to load every wrapper module",
            90.0,
        ),
    ):
        return await run_crab_json(transport, profile, ["list-benchmarks", "--json"], timeout=90.0)


@router.get("/{name}/nodes")
async def remote_nodes(name: str, request: Request) -> dict:
    """`crab nodes --json` on the connected cluster (informational partition list)."""
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    return await run_crab_json(transport, profile, ["nodes", "--json"], timeout=30.0)


# --------------------------------------------------------------------------- #
# fabric: the cluster's switch tree (cached on the laptop) and its node states (live)
# --------------------------------------------------------------------------- #
FABRIC_TIMEOUT_S = 60.0
FABRIC_STATE_TIMEOUT_S = 30.0
_FABRIC_CACHE_SCOPE = "fabric"
QUEUE_TIMEOUT_S = 30.0
# `crab fabric --node` runs sinfo, squeue and, with an own job, one srun that may take up to
# PROBE_TIMEOUT_S: the call must outlast it.
NODE_DETAIL_TIMEOUT_S = PROBE_TIMEOUT_S + 60.0
# `crab traffic` runs one srun step per own job (at most 16, four at a time): the call must outlast
# the CLI's own bound.
TRAFFIC_TIMEOUT_S = total_timeout_s(DEFAULT_INTERVAL_S) + 60.0


def _fabric_args(preset: str | None, state: bool) -> list[str]:
    args = ["fabric", "--state", "--json"] if state else ["fabric", "--json"]
    if preset:
        args += ["--preset", preset]
    return args


async def _run_verb(
    transport: Transport, profile: Profile, verb: str, args: list[str], timeout: float
) -> dict[str, Any]:
    """Run ``crab <verb> …`` and return its answer dict, or a typed error.

    An old cluster CRAB without the verb exits 2 with an argparse "invalid choice" message: that
    is `CrabOutdatedError`, said in words. A ``{"error": …}`` answer (an unknown preset) is a
    `RemoteCommandError`. `available: false` answers are returned as they are.
    """
    result = await transport.run(build_crab_command(profile, args), timeout=timeout)
    stderr = result.stderr or ""
    if not result.ok and result.rc == 2 and f"invalid choice: '{verb}'" in stderr:
        raise CrabOutdatedError(
            f"This cluster's CRAB is older than the dashboard and has no `crab {verb}`. "
            "Run crab update on the cluster, then reconnect.",
            detail=output_tail(result),
        )
    if not result.ok and result.rc == 2 and "unrecognized arguments" in stderr:
        raise CrabOutdatedError(
            f"This cluster's CRAB is older than the dashboard and does not know every option "
            f"the dashboard uses with `crab {verb}`. Run crab update on the cluster, then reconnect.",
            detail=output_tail(result),
        )
    parsed = parse_crab_json(args, result)
    check_schema(parsed)
    if not isinstance(parsed, dict):
        raise ContractError(
            f"The cluster's `crab {verb}` answer is not a JSON object.",
            detail=f"{type(parsed).__name__}",
        )
    if "error" in parsed:
        raise RemoteCommandError(
            f"`crab {' '.join(args)}` failed on the cluster: {parsed['error']}",
            detail=str(parsed["error"]),
        )
    return parsed


async def _run_fabric(
    transport: Transport, profile: Profile, args: list[str], timeout: float
) -> dict[str, Any]:
    """Run ``crab fabric …`` (see `_run_verb`)."""
    return await _run_verb(transport, profile, "fabric", args, timeout)


def _fabric_answer(payload: dict[str, Any], cached_at: str, from_cache: bool) -> FabricAnswer:
    try:
        return FabricAnswer.model_validate(
            {**payload, "cached_at": cached_at, "from_cache": from_cache}
        )
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab fabric` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


def _cached_fabric(
    cache: LocalCache,
    key: str,
    crab_version: str | None = None,
    fabric_digest: str | None = None,
) -> FabricAnswer | None:
    """The cached static fabric as an answer, or None unless the entry is whole and usable.

    A missing, corrupt, non-object, schema-mismatched, `fetched_at`-less or model-failing entry
    (or one that holds no fabric) is a miss: the caller fetches live and rewrites it. So is an
    entry written by another CRAB version than the one the cluster runs now (`crab_version`), as an
    upgrade may change the tree the cluster reports. And so is one built from another description
    of the preset (`fabric_digest`: its `fabric_physical`, `topology` and other fabric parts), which
    includes an entry written before the digest existed.
    """
    entry = cache.read(_FABRIC_CACHE_SCOPE, key)
    if not isinstance(entry, dict):
        return None
    if entry.get("crab_version") != crab_version:
        return None
    if entry.get("fabric_digest") != fabric_digest:
        return None
    data, fetched_at = entry.get("data"), entry.get("fetched_at")
    if not isinstance(data, dict) or not isinstance(fetched_at, str):
        return None
    try:
        check_schema(data)
        answer = FabricAnswer.model_validate({**data, "cached_at": fetched_at, "from_cache": True})
    except (CrabOutdatedError, ValidationError):
        return None
    return answer if answer.fabric is not None else None


def _store_fabric(
    cache: LocalCache,
    key: str,
    payload: dict[str, Any],
    crab_version: str | None = None,
    fabric_digest: str | None = None,
) -> str:
    """Write the static fabric to the cache with the cluster's CRAB version; return the time it
    was fetched (ISO UTC)."""
    try:
        cache.write(
            _FABRIC_CACHE_SCOPE,
            key,
            payload,
            crab_version=crab_version,
            fabric_digest=fabric_digest,
        )
    except OSError:
        logger.warning("Could not cache the fabric of '%s'.", key)
    else:
        entry = cache.read(_FABRIC_CACHE_SCOPE, key)
        if entry is not None and "fetched_at" in entry:
            return str(entry["fetched_at"])
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@router.get("/{name}/fabric", response_model=FabricAnswer)
async def remote_fabric(name: str, request: Request, refresh: bool = False) -> FabricAnswer:
    """`crab fabric --json` on the connected cluster: the switch tree and node profiles.

    Cached on the laptop per remote and preset: a call is served from the cache unless
    `refresh` is set (or the cache is empty). The cluster is authoritative: `cached_at` says how
    old the copy is. An unusable cache entry is a miss. An `available: false` answer is never
    cached: it is returned as it is, or, when the cache holds a good fabric, that fabric with the
    live note (`from_cache: true`).
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    cache = LocalCache(request.app.state.settings)
    key = f"{name}@{profile.preset or ''}"
    manager = _manager(request)
    crab_version = manager.crab_version(name)
    digest = manager.fabric_digest(name, profile.preset)
    if not refresh:
        cached = await asyncio.to_thread(_cached_fabric, cache, key, crab_version, digest)
        if cached is not None:
            return cached
    with (
        watching(request, name),
        stage(
            "fabric",
            "Reading the cluster's switch tree",
            "`crab fabric --json` to read the switch tree and node profiles",
            FABRIC_TIMEOUT_S,
        ),
    ):
        payload = await _run_fabric(
            transport, profile, _fabric_args(profile.preset, state=False), FABRIC_TIMEOUT_S
        )
    if payload.get("fabric") is None:
        # Not available now: keep a good cached tree and say why it may be stale.
        cached = await asyncio.to_thread(_cached_fabric, cache, key, crab_version, digest)
        if cached is not None:
            return cached.model_copy(update={"note": payload.get("note")})
        return _fabric_answer(
            payload, datetime.now(timezone.utc).isoformat(timespec="seconds"), False
        )
    fetched_at = await asyncio.to_thread(_store_fabric, cache, key, payload, crab_version, digest)
    return _fabric_answer(payload, fetched_at, from_cache=False)


_InflightKey = tuple[str, str | None]
_Key = TypeVar("_Key")


def _state_inflight(request: Request) -> dict[_InflightKey, asyncio.Future[dict[str, Any]]]:
    """The state requests running now, by (remote name, preset): one per remote and preset."""
    state = request.app.state
    if not hasattr(state, "fabric_state_inflight"):
        state.fabric_state_inflight = {}
    inflight: dict[_InflightKey, asyncio.Future[dict[str, Any]]] = state.fabric_state_inflight
    return inflight


def _discard_inflight(
    inflight: dict[_Key, asyncio.Future[dict[str, Any]]],
    key: _Key,
    task: asyncio.Future[Any],
) -> None:
    if inflight.get(key) is task:
        del inflight[key]
    if not task.cancelled():
        task.exception()  # mark a failure as seen when every caller has gone


@router.get("/{name}/fabric/state", response_model=FabricStateAnswer)
async def remote_fabric_state(name: str, request: Request) -> FabricStateAnswer:
    """`crab fabric --state --json`: node states as a hostlist per state. Never cached.

    Callers that arrive while a request for the same remote and preset is running share its answer, so
    the cluster sees one `sinfo` at a time however often the UI polls.
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    inflight = _state_inflight(request)
    key = (name, profile.preset)
    task = inflight.get(key)
    if task is None:
        task = asyncio.ensure_future(
            _run_fabric(
                transport,
                profile,
                _fabric_args(profile.preset, state=True),
                FABRIC_STATE_TIMEOUT_S,
            )
        )
        inflight[key] = task
        task.add_done_callback(lambda done: _discard_inflight(inflight, key, done))
    payload = await asyncio.shield(task)
    try:
        return FabricStateAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab fabric --state` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


# --------------------------------------------------------------------------- #
# node detail: one node's profile, preset topology and best probe (live, never cached here)
# --------------------------------------------------------------------------- #
_NodeKey = tuple[str, str | None, str]


def _node_args(preset: str | None, host: str) -> list[str]:
    args = ["fabric", "--node", host, "--json"]
    if preset:
        args += ["--preset", preset]
    return args


def _node_inflight(request: Request) -> dict[_NodeKey, asyncio.Future[dict[str, Any]]]:
    """The node requests running now, by (remote name, preset, host): one per key."""
    state = request.app.state
    if not hasattr(state, "node_detail_inflight"):
        state.node_detail_inflight = {}
    inflight: dict[_NodeKey, asyncio.Future[dict[str, Any]]] = state.node_detail_inflight
    return inflight


@router.get("/{name}/fabric/node/{host}", response_model=NodeDetailAnswer)
async def remote_fabric_node(name: str, host: str, request: Request) -> NodeDetailAnswer:
    """`crab fabric --node HOST --json`: one node's Slurm profile, topology and best probe.

    The cluster does the work: with a running job of the user on the node it probes live through
    that job (never a new job), else it answers from its own probe cache. Never cached on the
    laptop. Callers that arrive while a request for the same remote, preset and host is running
    share its answer, so the cluster sees one probe at a time. `available: false` is returned
    as it is. A host name that is not a plain node name is refused before the cluster is asked.
    """
    profile = _store(request).get(name)
    if not valid_host(host):
        raise InputError(f"'{host}' is not a node name.")
    transport = _live_transport(name, request)
    inflight = _node_inflight(request)
    key = (name, profile.preset, host)
    task = inflight.get(key)
    if task is None:
        task = asyncio.ensure_future(
            _run_verb(
                transport,
                profile,
                "fabric",
                _node_args(profile.preset, host),
                NODE_DETAIL_TIMEOUT_S,
            )
        )
        inflight[key] = task
        task.add_done_callback(lambda done: _discard_inflight(inflight, key, done))
    with (
        watching(request, name),
        stage(
            "fabric-node",
            f"Reading node {host}",
            "`crab fabric --node` to read the node and probe it through your own job",
            NODE_DETAIL_TIMEOUT_S,
        ),
    ):
        payload = await asyncio.shield(task)
    try:
        return NodeDetailAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab fabric --node` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


# --------------------------------------------------------------------------- #
# queue: the cluster's running and pending jobs (live, never cached)
# --------------------------------------------------------------------------- #
_QueueKey = tuple[str, str | None, bool, bool]


def _queue_args(preset: str | None, mine: bool, usage: bool = False) -> list[str]:
    args = ["jobs", "--json"]
    if mine:
        args.append("--mine")
    if usage:
        args.append("--usage")
    if preset:
        args += ["--preset", preset]
    return args


def _queue_inflight(request: Request) -> dict[_QueueKey, asyncio.Future[dict[str, Any]]]:
    """The queue requests running now, by (remote name, preset, mine, usage): one per key."""
    state = request.app.state
    if not hasattr(state, "queue_inflight"):
        state.queue_inflight = {}
    inflight: dict[_QueueKey, asyncio.Future[dict[str, Any]]] = state.queue_inflight
    return inflight


@router.get("/{name}/queue", response_model=QueueAnswer)
async def remote_queue(
    name: str,
    request: Request,
    mine: bool = False,
    usage: bool = False,
    since: str | None = None,
) -> QueueAnswer:
    """`crab jobs --json` on the connected cluster: running and pending jobs. Never cached.

    `mine` asks for the user's own jobs only. `usage` adds the live CPU and memory (`sstat`) and
    the energy (`sacct`) of the user's own running jobs, where the site lets them be read. Callers
    that arrive while a request for the same remote, preset, `mine` and `usage` is running share
    its answer, so the cluster sees one `squeue` at a time however often the UI polls. An
    `available: false` answer is returned as it is. `since` is the `rev` of the answer the caller
    holds: a large queue is then sent as its differences only (see `web/queue_delta.py`).
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    inflight = _queue_inflight(request)
    key = (name, profile.preset, mine, usage)
    task = inflight.get(key)
    if task is None:
        task = asyncio.ensure_future(
            _run_verb(
                transport,
                profile,
                "jobs",
                _queue_args(profile.preset, mine, usage),
                QUEUE_TIMEOUT_S,
            )
        )
        inflight[key] = task
        task.add_done_callback(lambda done: _discard_inflight(inflight, key, done))
    payload = await asyncio.shield(task)
    snapshots: QueueSnapshots = request.app.state.queue_snapshots
    payload = await asyncio.to_thread(snapshots.answer, key, payload, since)
    try:
        return QueueAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab jobs` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


# --------------------------------------------------------------------------- #
# pulse: sdiag counters and partition totals (cached 60 s in memory)
# --------------------------------------------------------------------------- #
PULSE_TIMEOUT_S = 30.0
PULSE_TTL_S = 60.0
_PulseKey = tuple[str, str | None]


def _monotonic() -> float:
    """The clock the pulse cache ages by (a function, so tests can move it)."""
    return time.monotonic()


def _pulse_args(preset: str | None) -> list[str]:
    args = ["fabric", "--pulse", "--json"]
    if preset:
        args += ["--preset", preset]
    return args


def _pulse_inflight(request: Request) -> dict[_PulseKey, asyncio.Future[dict[str, Any]]]:
    """The pulse requests running now, by (remote name, preset): one per key."""
    state = request.app.state
    if not hasattr(state, "pulse_inflight"):
        state.pulse_inflight = {}
    inflight: dict[_PulseKey, asyncio.Future[dict[str, Any]]] = state.pulse_inflight
    return inflight


def _pulse_cache(request: Request) -> dict[_PulseKey, tuple[float, dict[str, Any]]]:
    """The last pulse answer of each (remote name, preset) with the time it was taken."""
    state = request.app.state
    if not hasattr(state, "pulse_cache"):
        state.pulse_cache = {}
    cache: dict[_PulseKey, tuple[float, dict[str, Any]]] = state.pulse_cache
    return cache


def _pulse_answer(payload: dict[str, Any]) -> PulseAnswer:
    try:
        return PulseAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab fabric --pulse` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


@router.get("/{name}/pulse", response_model=PulseAnswer)
async def remote_pulse(name: str, request: Request, refresh: bool = False) -> PulseAnswer:
    """`crab fabric --pulse --json`: whole-machine job counters and each partition's totals.

    What a plain user can read on a site that hides other users' jobs and the node state. The
    answer is kept in memory for 60 s (nothing is written to disk); `refresh` asks the cluster
    again. A part the site refuses is null in the answer, with its reason. Callers that arrive
    while a request for the same remote and preset is running share its answer. An
    `available: false` answer is returned as it is and not kept.
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    key = (name, profile.preset)
    cache = _pulse_cache(request)
    entry = cache.get(key)
    if not refresh and entry is not None and _monotonic() - entry[0] < PULSE_TTL_S:
        return _pulse_answer(entry[1])
    inflight = _pulse_inflight(request)
    task = inflight.get(key)
    if task is None:
        task = asyncio.ensure_future(
            _run_verb(transport, profile, "fabric", _pulse_args(profile.preset), PULSE_TIMEOUT_S)
        )
        inflight[key] = task
        task.add_done_callback(lambda done: _discard_inflight(inflight, key, done))
    payload = await asyncio.shield(task)
    answer = _pulse_answer(payload)
    if payload.get("available") is not False:
        cache[key] = (_monotonic(), payload)
    return answer


# --------------------------------------------------------------------------- #
# forecast: where and when a shape would start (sbatch --test-only; live, never cached)
# --------------------------------------------------------------------------- #
# The cluster's own bound on `sbatch --test-only` is 30 s: the call must outlast it.
FORECAST_TIMEOUT_S = 60.0


@router.get("/{name}/forecast", response_model=ForecastAnswer)
async def remote_forecast(
    name: str,
    request: Request,
    nodes: int | None = None,
    gpus_per_node: int | None = None,
    time: str | None = None,
    qos: str | None = None,
    account: str | None = None,
    partition: str | None = None,
    exclusive: bool = False,
) -> ForecastAnswer:
    """`crab fabric --forecast --json`: the start estimate and nodes Slurm would give a shape.

    The cluster runs `sbatch --test-only`, which submits nothing. The shape is the query: `nodes`,
    `gpus_per_node`, `time`, `qos`, `account`, `partition`, `exclusive`; the profile's preset adds
    its own sbatch directives. A value Slurm or the command line must not see is refused before the
    cluster is asked. A refusal by Slurm is a normal answer (`refused`). Never cached.
    """
    profile = _store(request).get(name)
    try:
        shape = with_overrides(
            ForecastShape(),
            nodes=nodes,
            gpus_per_node=gpus_per_node,
            time=time,
            qos=qos,
            account=account,
            partition=partition,
            exclusive=exclusive or None,
        )
        forecast_argv(shape)
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    transport = _live_transport(name, request)
    args = ["fabric", "--forecast", "--json"]
    for flag, value in (
        ("--nodes", nodes),
        ("--gpus-per-node", gpus_per_node),
        ("--time", time),
        ("--qos", qos),
        ("--account", account),
        ("--partition", partition),
    ):
        if value is not None:
            args += [flag, str(value)]
    if exclusive:
        args.append("--exclusive")
    if profile.preset:
        args += ["--preset", profile.preset]
    with (
        watching(request, name),
        stage(
            "forecast",
            "Asking Slurm for a start estimate",
            "`crab fabric --forecast` to run sbatch --test-only",
            FORECAST_TIMEOUT_S,
        ),
    ):
        payload = await _run_verb(transport, profile, "fabric", args, FORECAST_TIMEOUT_S)
    try:
        return ForecastAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab fabric --forecast` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


# --------------------------------------------------------------------------- #
# traffic: NIC counters of the user's own running jobs (live, never cached)
# --------------------------------------------------------------------------- #
_TrafficKey = tuple[str, str | None]


def _traffic_args(preset: str | None) -> list[str]:
    args = ["traffic", "--json"]
    if preset:
        args += ["--preset", preset]
    return args


def _traffic_inflight(request: Request) -> dict[_TrafficKey, asyncio.Future[dict[str, Any]]]:
    """The traffic requests running now, by (remote name, preset): one per key."""
    state = request.app.state
    if not hasattr(state, "traffic_inflight"):
        state.traffic_inflight = {}
    inflight: dict[_TrafficKey, asyncio.Future[dict[str, Any]]] = state.traffic_inflight
    return inflight


@router.get("/{name}/traffic", response_model=TrafficAnswer)
async def remote_traffic(name: str, request: Request) -> TrafficAnswer:
    """`crab traffic --json` on the connected cluster: measured NIC traffic. Never cached.

    The cluster reads the NIC counters of the nodes of the user's own running jobs (one
    `srun --overlap` step per job, never a new job) and passes on the admin link file the preset
    names. Callers that arrive while a request for the same remote and preset is running share its
    answer, so the cluster sees one measurement at a time however often the UI polls. An
    `available: false` answer, or one with `measured: false`, is returned as it is.
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    inflight = _traffic_inflight(request)
    key = (name, profile.preset)
    task = inflight.get(key)
    if task is None:
        task = asyncio.ensure_future(
            _run_verb(
                transport, profile, "traffic", _traffic_args(profile.preset), TRAFFIC_TIMEOUT_S
            )
        )
        inflight[key] = task
        task.add_done_callback(lambda done: _discard_inflight(inflight, key, done))
    with (
        watching(request, name),
        stage(
            "traffic",
            "Measuring network traffic",
            "`crab traffic` to read the NIC counters of your own running jobs",
            TRAFFIC_TIMEOUT_S,
        ),
    ):
        payload = await asyncio.shield(task)
    try:
        return TrafficAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab traffic` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


# --------------------------------------------------------------------------- #
# layout preview: `crab validate -p <preset> --json` on a draft config (live, never cached)
# --------------------------------------------------------------------------- #
_PreviewKey = tuple[str, str | None]
_PreviewInflight = dict[_PreviewKey, tuple[str, "asyncio.Future[dict[str, Any]]"]]

# The draft is staged under this fixed name and overwritten by every call, so no files pile up.
LAYOUT_PREVIEW_STAGE_NAME = "layout-preview"
LAYOUT_PREVIEW_TIMEOUT_S = FABRIC_TIMEOUT_S


def _validate_args(staged_path: str, preset: str | None) -> list[str]:
    args = ["validate", RemotePath(staged_path)]
    if preset:
        args += ["-p", preset]
    args.append("--json")
    return args


def _validate_payload(args: list[str], result: CmdResult) -> dict[str, Any]:
    """The JSON `crab validate --json` printed, whether it exited 0 or 1.

    Exit 1 means the config has errors and the report is still on stdout. Any other exit, or an
    exit 0 or 1 without JSON, is an error that carries the output tail.
    """
    stderr = result.stderr or ""
    if result.rc == 2 and "invalid choice: 'validate'" in stderr:
        raise CrabOutdatedError(
            "This cluster's CRAB is older than the dashboard and has no `crab validate`. "
            "Run crab update on the cluster, then reconnect.",
            detail=output_tail(result),
        )
    if result.rc == 2 and "unrecognized arguments" in stderr:
        raise CrabOutdatedError(
            "This cluster's CRAB is older than the dashboard and does not know every option "
            "the dashboard uses with `crab validate`. Run crab update on the cluster, then "
            "reconnect.",
            detail=output_tail(result),
        )
    if result.rc not in (0, 1):
        raise RemoteCommandError(
            f"`crab {' '.join(args)}` failed on the cluster (exit {result.rc}).",
            detail=output_tail(result),
        )
    try:
        parsed = parse_crab_json(args, CmdResult(0, result.stdout, result.stderr))
    except ContractError:
        if result.rc == 0:
            raise
        raise RemoteCommandError(
            f"`crab {' '.join(args)}` failed on the cluster (exit {result.rc}).",
            detail=output_tail(result),
        ) from None
    if not isinstance(parsed, dict):
        raise ContractError(
            "The cluster's `crab validate` answer is not a JSON object.",
            detail=f"{type(parsed).__name__}",
        )
    return parsed


async def _run_layout_preview(
    transport: Transport,
    profile: Profile,
    config: dict[str, Any],
    settings: Any,
) -> dict[str, Any]:
    """Stage the draft, run `crab validate` on it and return its report plus `checked_at`."""
    staged = await stage_config(
        transport, profile, config, LAYOUT_PREVIEW_STAGE_NAME, settings=settings
    )
    args = _validate_args(staged, profile.preset)
    result = await transport.run(
        build_crab_command(profile, args), timeout=LAYOUT_PREVIEW_TIMEOUT_S
    )
    payload = _validate_payload(args, result)
    return {**payload, "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}


def _preview_inflight(request: Request) -> _PreviewInflight:
    """The previews running now, by (remote name, preset): the body's hash and the running call."""
    state = request.app.state
    if not hasattr(state, "layout_preview_inflight"):
        state.layout_preview_inflight = {}
    inflight: _PreviewInflight = state.layout_preview_inflight
    return inflight


def _discard_preview(
    inflight: _PreviewInflight, key: _PreviewKey, task: asyncio.Future[dict[str, Any]]
) -> None:
    entry = inflight.get(key)
    if entry is not None and entry[1] is task:
        del inflight[key]
    if not task.cancelled():
        task.exception()  # mark a failure as seen when every caller has gone


def _body_digest(config: dict[str, Any]) -> str:
    """A hash of the draft's canonical JSON (sorted keys, no spaces): same draft, same digest."""
    canonical = json.dumps(config, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@router.post("/{name}/layout-preview", response_model=LayoutPreviewAnswer)
async def remote_layout_preview(
    name: str, body: LayoutPreviewRequest, request: Request
) -> LayoutPreviewAnswer:
    """What `crab validate -p <preset> --json` says about a draft config on the connected cluster.

    The draft is staged on the cluster as `layout-preview.json` (overwritten by every call), then
    validated: `ok`, `errors`, `warnings` and `layout_pick` (the hosts the layout would get, or
    why not; null without a preset). A config with errors is a normal answer (`ok: false`). One
    preview runs at a time per remote and preset: a caller with the same draft shares the running
    call, a caller with another draft waits for it and then runs its own, so the staged file is
    never replaced while it is being validated. Never cached.
    """
    profile = _store(request).get(name)
    transport = _live_transport(name, request)
    inflight = _preview_inflight(request)
    key = (name, profile.preset)
    digest = _body_digest(body.config)
    task: asyncio.Future[dict[str, Any]]
    while True:
        entry = inflight.get(key)
        if entry is not None and entry[1].done():
            del inflight[key]  # finished, its cleanup callback has not run yet
            entry = None
        if entry is None:
            task = asyncio.ensure_future(
                _run_layout_preview(transport, profile, body.config, request.app.state.settings)
            )
            inflight[key] = (digest, task)
            task.add_done_callback(lambda done: _discard_preview(inflight, key, done))
            break
        if entry[0] == digest:
            task = entry[1]
            break
        await asyncio.wait([entry[1]])  # another draft is running: wait, its failure is not ours
    with (
        watching(request, name),
        stage(
            "layout-preview",
            "Checking the layout",
            "`crab validate` to pick nodes for the draft layout",
            LAYOUT_PREVIEW_TIMEOUT_S,
        ),
    ):
        payload = await asyncio.shield(task)
    try:
        return LayoutPreviewAnswer.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab validate` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc
