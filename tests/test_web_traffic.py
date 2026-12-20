"""`GET /api/remotes/{name}/traffic`: measured NIC traffic of the user's own jobs (live, never cached).

The transport is faked and answers `crab traffic` from the committed fixture. The in-flight
sharing tests hold the call open on events, so they are deterministic (same pattern as
`tests/test_web_queue.py`).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from conftest import REPO, auth_client  # noqa: E402
from crab.core.allocation.traffic import DEFAULT_INTERVAL_S, total_timeout_s
from crab.web.api.remotes import TRAFFIC_TIMEOUT_S, remote_traffic
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.errors import RemoteCommandError
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.profiles import Profile, ProfileStore

_FIXTURES = REPO / "src" / "crab" / "webui" / "tests" / "fixtures" / "fabric"
_TRAFFIC = (_FIXTURES / "cells23.traffic.json").read_text()
_UNAVAILABLE = (
    '{"schema": 2, "available": false, "note": "local cluster: no job network traffic is measured"}'
)
_OLD_CRAB_STDERR = (
    "usage: crab [-h] {run,info} ...\n"
    "crab: error: argument command: invalid choice: 'traffic' (choose from 'run', 'info')\n"
)
_PATH = "/api/remotes/cluster-a/traffic"


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class TrafficTransport(Transport):
    """Answers `crab traffic` from the fixture; every command and timeout is recorded."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.answer = CmdResult(0, _TRAFFIC, "")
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
        if "crab traffic" not in command:
            return CmdResult(0, "{}", "")
        if self.started is not None:
            self.started.set()
        if self.gate is not None:
            await self.gate.wait()
        return self.answer

    async def close(self) -> None:
        self._alive = False

    def traffic_calls(self) -> list[str]:
        return [c for c in self.calls if "crab traffic" in c]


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


def _client(tmp_path: Path, transport: TrafficTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


def test_traffic_route_requires_connection(tmp_path: Path):
    with _client(tmp_path, TrafficTransport()) as client:
        client.post("/api/remotes", json=_profile().model_dump())
        resp = client.get(_PATH)
        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"


def test_traffic_unknown_profile_404(tmp_path: Path):
    with _client(tmp_path, TrafficTransport()) as client:
        assert client.get("/api/remotes/ghost/traffic").status_code == 404


def test_traffic_runs_command_with_preset_and_returns_the_payload(tmp_path: Path):
    transport = TrafficTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    body = resp.json()
    expected = json.loads(_TRAFFIC)
    assert body["schema"] == expected["schema"]
    assert body["traffic_version"] == 1
    assert body["generated_at"] == expected["generated_at"]
    assert body["interval_s"] == expected["interval_s"]
    assert body["measured"] is True
    assert body["hosts"] == expected["hosts"]
    assert body["links"] == expected["links"]
    assert body["links_source"] == "admin-file"
    assert body["links_generated_at"] == expected["links_generated_at"]
    assert body["links_stale"] is False
    assert body["failed"] == expected["failed"]
    assert body["skipped_jobs"] == 0
    assert body["notes"] == expected["notes"]
    assert body.get("available") is None
    (call,) = transport.traffic_calls()
    assert "crab traffic --json --preset cluster-a" in call


def test_traffic_without_preset_omits_the_flag(tmp_path: Path):
    transport = TrafficTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        assert client.get(_PATH).status_code == 200
    (call,) = transport.traffic_calls()
    assert "--preset" not in call


def test_traffic_timeout_outlasts_the_cli_bound(tmp_path: Path):
    transport = TrafficTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
    assert transport.timeouts[-1] == TRAFFIC_TIMEOUT_S
    assert TRAFFIC_TIMEOUT_S > total_timeout_s(DEFAULT_INTERVAL_S)


def test_traffic_runs_every_call_and_is_never_cached(tmp_path: Path):
    transport = TrafficTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
        client.get(_PATH)
    assert len(transport.traffic_calls()) == 2
    for folder in (tmp_path / "data", tmp_path / "cfg"):
        assert not folder.exists() or not any("traffic" in p.name for p in folder.rglob("*"))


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


def _connect(app, transport: TrafficTransport, profile: Profile) -> None:
    async def connector(profile, password):
        return transport

    app.state.manager = ConnectionManager(connector=connector)
    asyncio.run(app.state.manager.connect(profile))


def test_traffic_one_in_flight_request_per_remote(tmp_path: Path):
    transport = TrafficTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_traffic("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_traffic("cluster-a", request))
        await _settle()  # the second caller is now waiting on the shared request
        assert len(transport.traffic_calls()) == 1
        transport.gate.set()
        return await asyncio.gather(first, second)

    first, second = asyncio.run(scenario())
    assert first == second
    assert sorted(first.hosts) == sorted(json.loads(_TRAFFIC)["hosts"])
    assert len(transport.traffic_calls()) == 1


def test_traffic_shared_request_failure_reaches_both_callers_then_recovers(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(1, "", "boom")
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_traffic("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_traffic("cluster-a", request))
        await _settle()
        transport.gate.set()
        failed = await asyncio.gather(first, second, return_exceptions=True)
        await _settle()
        assert app.state.traffic_inflight == {}
        transport.answer = CmdResult(0, _TRAFFIC, "")
        recovered = await remote_traffic("cluster-a", request)
        return failed, recovered

    failed, recovered = asyncio.run(scenario())
    assert all(isinstance(exc, RemoteCommandError) for exc in failed)
    assert len(transport.traffic_calls()) == 2  # one shared failing call, one fresh
    assert recovered.measured is True


def test_traffic_cancelled_first_caller_does_not_stop_the_second(tmp_path: Path):
    transport = TrafficTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_traffic("cluster-a", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_traffic("cluster-a", request))
        await _settle()
        first.cancel()
        await _settle()
        assert first.cancelled()
        transport.gate.set()
        answer = await second
        await _settle()
        assert app.state.traffic_inflight == {}
        return answer

    answer = asyncio.run(scenario())
    assert answer.measured is True
    assert len(transport.traffic_calls()) == 1


def test_traffic_in_flight_key_includes_the_preset(tmp_path: Path):
    transport = TrafficTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_traffic("cluster-a", request))
        await transport.started.wait()
        # The profile's preset changes while the first request runs: a different request.
        ProfileStore(app.state.settings).update("cluster-a", _profile("other"))
        second = asyncio.create_task(remote_traffic("cluster-a", request))
        await _settle()
        assert len(transport.traffic_calls()) == 2
        transport.gate.set()
        await asyncio.gather(first, second)

    asyncio.run(scenario())
    first_call, second_call = transport.traffic_calls()
    assert "--preset cluster-a" in first_call
    assert "--preset other" in second_call


def test_traffic_unavailable_passes_through_as_200(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is False
    assert "no job network traffic" in body["note"]
    assert body["measured"] is False
    assert body["hosts"] == {} and body["links"] == []


def test_traffic_nothing_measured_is_a_normal_answer(tmp_path: Path):
    transport = TrafficTransport()
    answer = {
        **json.loads(_TRAFFIC),
        "measured": False,
        "hosts": {},
        "failed": [],
        "notes": ["No measurement: no running job of yours."],
    }
    transport.answer = CmdResult(0, json.dumps(answer), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    assert resp.json()["measured"] is False
    assert resp.json()["notes"] == ["No measurement: no running job of yours."]


def test_traffic_error_answer_becomes_the_remote_error_envelope(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "error": "unknown preset \'nope\'"}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 502
    body = resp.json()
    assert body["code"] == "remote_command_error"
    assert "unknown preset 'nope'" in body["message"] + (body.get("detail") or "")


def test_traffic_old_cluster_crab_gets_the_outdated_answer(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(2, "", _OLD_CRAB_STDERR)
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == "crab_outdated"
    assert "older than the dashboard" in body["message"]
    assert "crab traffic" in body["message"]
    assert "crab update" in body["message"]


def test_traffic_other_command_failure_stays_a_remote_command_error(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(1, "", "Traceback: boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "remote_command_error"


def test_traffic_an_answer_of_the_wrong_shape_is_a_contract_error(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "traffic_version": 1, "hosts": "none"}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_traffic_a_newer_cluster_schema_is_the_outdated_answer(tmp_path: Path):
    transport = TrafficTransport()
    transport.answer = CmdResult(0, '{"schema": 99, "traffic_version": 1}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 409
    assert resp.json()["code"] == "crab_outdated"


def test_traffic_a_version_other_than_1_is_a_contract_error(tmp_path: Path):
    transport = TrafficTransport()
    answer = json.loads(_TRAFFIC)
    answer["traffic_version"] = 2
    transport.answer = CmdResult(0, json.dumps(answer), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_traffic_shows_up_in_the_progress_board_while_it_runs(tmp_path: Path):
    transport = TrafficTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_traffic("cluster-a", request))
        await transport.started.wait()
        stages = app.state.progress.snapshot("cluster-a")
        transport.gate.set()
        await first
        return stages

    stages = asyncio.run(scenario())
    assert [stage.stage for stage in stages] == ["traffic"]
