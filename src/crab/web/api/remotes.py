"""``/api/remotes``: manage cluster profiles and live connections.

Connecting opens (or reuses) the SSH/local transport and checks for CRAB with
``crab info --json``, so the UI gets the remote's version and presets in one
round-trip. A missing CRAB is reported as ``crab_installed: false`` (an expected
state that the UI turns into a guided install), not an error: only a real
SSH/auth/connection failure surfaces as the error envelope.
"""

from __future__ import annotations

import logging
from dataclasses import asdict

from fastapi import APIRouter, Request
from pydantic import BaseModel

from crab.cli.progress import stage
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CONNECT_TIMEOUT_S, Transport
from crab.web.errors import ConflictError, RemoteConnectionError
from crab.web.progress import watching
from crab.web.remoteops.bootstrap import DETECT_TIMEOUT_S, DetectResult, detect
from crab.web.remoteops.crab_cli import run_crab_json
from crab.web.store.profiles import Profile, ProfileStore, duplicate_name_message

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/remotes", tags=["remotes"])


# The profile fields an open connection depends on; the others are read again by every command.
_CONNECTION_FIELDS = ("transport", "host", "port", "user", "auth", "key_path", "hostkey_policy")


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
    manager = getattr(request.app.state, "manager", None)
    if profile.name != name:
        # Renaming: the new name must be free, and any live connection is keyed
        # by the old name: close it so it can't linger unreachable.
        if any(p.name == profile.name for p in store.list()):
            raise ConflictError(duplicate_name_message(profile.name))
        updated = store.update(name, profile)
        if manager:
            await manager.disconnect(name)
        return updated
    before = store.get(name)
    updated = store.update(name, profile)
    # `connect` reuses a live connection by name, so one to the old host must not stay open.
    if manager and any(getattr(before, f) != getattr(updated, f) for f in _CONNECTION_FIELDS):
        await manager.disconnect(name)
    return updated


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
            await manager.discard(name, transport)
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
