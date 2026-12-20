"""`GET /api/remotes/{name}/queue`: the cluster's running and pending jobs (live, never cached).

The transport is faked and answers `crab jobs` from the committed fixture. The in-flight sharing
tests hold the call open on events, so they are deterministic (same pattern as
`tests/test_web_fabric.py`).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from conftest import REPO, auth_client  # noqa: E402
from crab.web.api.remotes import remote_queue
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.errors import RemoteCommandError
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.profiles import Profile, ProfileStore

_FIXTURES = REPO / "src" / "crab" / "webui" / "tests" / "fixtures" / "fabric"
_QUEUE = (_FIXTURES / "cells23.queue.json").read_text()
_UNAVAILABLE = '{"schema": 2, "available": false, "note": "local cluster: no queue"}'
_OLD_CRAB_STDERR = (
    "usage: crab [-h] {run,info} ...\n"
    "crab: error: argument command: invalid choice: 'jobs' (choose from 'run', 'info')\n"
)
_PATH = "/api/remotes/cluster-a/queue"


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class QueueTransport(Transport):
    """Answers `crab jobs` from the fixture; every command and timeout is recorded."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.answer = CmdResult(0, _QUEUE, "")
        # Set both to hold a call: `started` is set when it begins, and it returns once
        # `gate` is set.
        self.started: asyncio.Event | None = None
        self.gate: asyncio.Event | None = None

    @property
    def alive(self) -> bool:
        return self._alive

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        self.calls.append(command)
        self.timeouts.append(timeout)
        if "crab jobs" not in command:
            return CmdResult(0, "{}", "")
        if self.started is not None:
            self.started.set()
        if self.gate is not None:
            await self.gate.wait()
        return self.answer

    async def close(self) -> None:
        self._alive = False

    def queue_calls(self) -> list[str]:
        return [c for c in self.calls if "crab jobs" in c]


def _profile(preset: str | None = "cluster-a") -> Profile:
    return Profile(
        name="cluster-a",
        host="login.cluster.example.org",
        user="researcher",
        auth="agent",
        hostkey_policy="insecure",
        remote_crab="~/CRAB",
        preset=preset,
    )


def _client(tmp_path: Path, transport: QueueTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


def test_queue_route_requires_connection(tmp_path: Path):
    with _client(tmp_path, QueueTransport()) as client:
        client.post("/api/remotes", json=_profile().model_dump())
        resp = client.get(_PATH)
        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"


def test_queue_unknown_profile_404(tmp_path: Path):
    with _client(tmp_path, QueueTransport()) as client:
        assert client.get("/api/remotes/ghost/queue").status_code == 404


def test_queue_runs_command_with_preset_and_returns_the_payload(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    body = resp.json()
    expected = json.loads(_QUEUE)
    assert body["schema"] == expected["schema"]
    assert body["queue_version"] == 1
    assert body["generated_at"] == expected["generated_at"]
    assert body["user"] == expected["user"]
    assert body["visibility"] == "all"
    assert body["running"] == expected["running"]
    assert body["pending"] == expected["pending"]
    assert body["counts"] == expected["counts"]
    assert body["skipped"] == 0
    assert body.get("available") is None
    (call,) = transport.queue_calls()
    assert "crab jobs --json --preset cluster-a" in call
    assert "--mine" not in call


def test_queue_without_preset_omits_the_flag(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        assert client.get(_PATH).status_code == 200
    (call,) = transport.queue_calls()
    assert "--preset" not in call


def test_queue_mine_adds_the_flag(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get(_PATH, params={"mine": "true"}).status_code == 200
    (call,) = transport.queue_calls()
    assert "crab jobs --json --mine --preset cluster-a" in call


def test_queue_uses_a_30_second_timeout(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
    assert transport.timeouts[-1] == 30.0


def test_queue_runs_every_call_and_is_never_cached(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
        client.get(_PATH)
    assert len(transport.queue_calls()) == 2
    data_dir = tmp_path / "data"
    assert not data_dir.exists() or not any("queue" in p.name for p in data_dir.rglob("*"))
    cache_dir = tmp_path / "cfg"
    assert not cache_dir.exists() or not any("queue" in p.name for p in cache_dir.rglob("*"))


def _async_request(tmp_path: Path, preset: str | None = "cluster-a"):
    """A request-like object over a real app, plus the connected profile, for async route calls."""
    app = create_app(_settings(tmp_path))
    profile = _profile(preset)
    ProfileStore(app.state.settings).add(profile)
    return app, SimpleNamespace(app=app), profile


async def _settle() -> None:
    """Let every ready task run to its next wait."""
    for _ in range(5):
        await asyncio.sleep(0)


def _connect(app, transport: QueueTransport, profile: Profile) -> None:
    async def connector(profile, password):
        return transport

    app.state.manager = ConnectionManager(connector=connector)
    asyncio.run(app.state.manager.connect(profile))


def test_queue_one_in_flight_request_per_remote(tmp_path: Path):
    transport = QueueTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_queue("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_queue("cluster-a", request))
        await _settle()  # the second caller is now waiting on the shared request
        assert len(transport.queue_calls()) == 1
        transport.gate.set()
        return await asyncio.gather(first, second)

    first, second = asyncio.run(scenario())
    assert first == second
    assert first.counts.running == json.loads(_QUEUE)["counts"]["running"]
    assert len(transport.queue_calls()) == 1


def test_queue_shared_request_failure_reaches_both_callers_then_recovers(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(1, "", "boom")
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_queue("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_queue("cluster-a", request))
        await _settle()
        transport.gate.set()
        failed = await asyncio.gather(first, second, return_exceptions=True)
        await _settle()
        assert app.state.queue_inflight == {}
        transport.answer = CmdResult(0, _QUEUE, "")
        recovered = await remote_queue("cluster-a", request)
        return failed, recovered

    failed, recovered = asyncio.run(scenario())
    assert all(isinstance(exc, RemoteCommandError) for exc in failed)
    assert len(transport.queue_calls()) == 2  # one shared failing call, one fresh
    assert recovered.counts.running == json.loads(_QUEUE)["counts"]["running"]


def test_queue_cancelled_first_caller_does_not_stop_the_second(tmp_path: Path):
    transport = QueueTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_queue("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_queue("cluster-a", request))
        await _settle()
        first.cancel()
        await _settle()
        assert first.cancelled()
        transport.gate.set()
        answer = await second
        await _settle()
        assert app.state.queue_inflight == {}
        return answer

    answer = asyncio.run(scenario())
    assert answer.counts.running == json.loads(_QUEUE)["counts"]["running"]
    assert len(transport.queue_calls()) == 1


def test_queue_in_flight_key_includes_the_preset_and_mine(tmp_path: Path):
    transport = QueueTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_queue("cluster-a", request))
        await transport.started.wait()
        # The profile's preset changes while the first request runs: a different request.
        ProfileStore(app.state.settings).update("cluster-a", _profile("other"))
        second = asyncio.create_task(remote_queue("cluster-a", request))
        third = asyncio.create_task(remote_queue("cluster-a", request, mine=True))
        await _settle()
        assert len(transport.queue_calls()) == 3
        transport.gate.set()
        await asyncio.gather(first, second, third)

    asyncio.run(scenario())
    first_call, second_call, third_call = transport.queue_calls()
    assert "--preset cluster-a" in first_call
    assert "--preset other" in second_call
    assert "--mine" in third_call and "--preset other" in third_call


def test_queue_unavailable_passes_through_as_200(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is False
    assert body["note"] == "local cluster: no queue"
    assert body["running"] == [] and body["pending"] == []
    assert body.get("counts") is None


def test_queue_error_answer_becomes_the_remote_error_envelope(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "error": "unknown preset \'nope\'"}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 502
    body = resp.json()
    assert body["code"] == "remote_command_error"
    assert "unknown preset 'nope'" in body["message"] + (body.get("detail") or "")


def test_queue_old_cluster_crab_gets_the_outdated_answer(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(2, "", _OLD_CRAB_STDERR)
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == "crab_outdated"
    assert "older than the dashboard" in body["message"]
    assert "crab jobs" in body["message"]
    assert "crab update" in body["message"]


def test_queue_other_command_failure_stays_a_remote_command_error(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(1, "", "Traceback: boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "remote_command_error"


def test_queue_an_answer_of_the_wrong_shape_is_a_contract_error(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "queue_version": 1, "running": "none"}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_queue_a_newer_cluster_schema_is_the_outdated_answer(tmp_path: Path):
    transport = QueueTransport()
    transport.answer = CmdResult(0, '{"schema": 99, "queue_version": 1}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 409
    assert resp.json()["code"] == "crab_outdated"


def test_queue_a_version_other_than_1_is_a_contract_error(tmp_path: Path):
    transport = QueueTransport()
    answer = json.loads(_QUEUE)
    answer["queue_version"] = 2
    transport.answer = CmdResult(0, json.dumps(answer), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"
