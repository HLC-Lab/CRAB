"""`GET /api/remotes/{name}/fabric/node/{host}`: one node in detail (live, never cached here).

The transport is faked and answers `crab fabric --node` from the committed fixtures. The in-flight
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
from crab.core.allocation.node_detail import PROBE_TIMEOUT_S
from crab.web.api.remotes import NODE_DETAIL_TIMEOUT_S, remote_fabric_node
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.errors import InputError, RemoteCommandError
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.profiles import Profile, ProfileStore

_FIXTURES = REPO / "src" / "crab" / "webui" / "tests" / "fixtures" / "fabric"
_LIVE = (_FIXTURES / "node-live.json").read_text()
_CPU = (_FIXTURES / "node-cpu.json").read_text()
_NVSWITCH = (_FIXTURES / "node-nvswitch.json").read_text()
_UNAVAILABLE = json.dumps(
    {
        **json.loads(_CPU),
        "host": "ghost01",
        "available": False,
        "state": None,
        "profile": None,
        "sources": {"profile": None, "probe": None},
        "probed_at": None,
        "notes": ["Slurm has no node named ghost01."],
    }
)
_OLD_CRAB_STDERR = (
    "usage: crab [-h] {run,info} ...\n"
    "crab: error: argument command: invalid choice: 'fabric' (choose from 'run', 'info')\n"
)
_PATH = "/api/remotes/cluster-a/fabric/node/node0001"


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class NodeTransport(Transport):
    """Answers `crab fabric --node` from the live fixture; every command and timeout is recorded."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.answer = CmdResult(0, _LIVE, "")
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
        if "--node" not in command:
            return CmdResult(0, "{}", "")
        if self.started is not None:
            self.started.set()
        if self.gate is not None:
            await self.gate.wait()
        return self.answer

    async def close(self) -> None:
        self._alive = False

    def node_calls(self) -> list[str]:
        return [c for c in self.calls if "--node" in c]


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


def _client(tmp_path: Path, transport: NodeTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


def test_node_route_requires_connection(tmp_path: Path):
    with _client(tmp_path, NodeTransport()) as client:
        client.post("/api/remotes", json=_profile().model_dump())
        resp = client.get(_PATH)
        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"


def test_node_unknown_profile_404(tmp_path: Path):
    with _client(tmp_path, NodeTransport()) as client:
        assert client.get("/api/remotes/ghost/fabric/node/node0001").status_code == 404


def test_node_runs_the_command_with_host_and_preset_and_returns_the_payload(tmp_path: Path):
    transport = NodeTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 200
    body = resp.json()
    expected = json.loads(_LIVE)
    assert body["schema"] == expected["schema"]
    assert body["node_detail_version"] == 1
    assert body["host"] == "node0001" and body["available"] is True
    assert body["state"] == expected["state"]
    assert body["profile"] == expected["profile"]
    assert body["job"] == expected["job"]
    assert body["topology"] == expected["topology"]
    assert body["probe"] == expected["probe"]
    assert body["sources"] == {"profile": "slurm", "probe": "probe-live"}
    assert body["probed_at"] == expected["probed_at"]
    assert body["notes"] == expected["notes"]
    (call,) = transport.node_calls()
    assert "crab fabric --node node0001 --json --preset cluster-a" in call


def test_node_without_a_preset_omits_the_flag(tmp_path: Path):
    transport = NodeTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        assert client.get(_PATH).status_code == 200
    (call,) = transport.node_calls()
    assert "--preset" not in call


def test_node_timeout_is_above_the_srun_timeout(tmp_path: Path):
    transport = NodeTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
    assert transport.timeouts[-1] == NODE_DETAIL_TIMEOUT_S
    assert NODE_DETAIL_TIMEOUT_S > PROBE_TIMEOUT_S == 60.0


def test_node_answers_with_no_probe_and_a_null_topology(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, _CPU, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get("/api/remotes/cluster-a/fabric/node/cpu0001")

    assert resp.status_code == 200
    body = resp.json()
    assert body["probe"] is None and body["topology"] is None and body["job"] is None
    assert body["sources"] == {"profile": "slurm", "probe": None}
    assert body["profile"]["gpus"] == 0


def test_node_a_cached_probe_keeps_its_own_time(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, _NVSWITCH, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get("/api/remotes/cluster-a/fabric/node/node0101").json()

    assert body["sources"]["probe"] == "probe-cache-host"
    assert body["probed_at"] == json.loads(_NVSWITCH)["probed_at"]
    assert len(body["probe"]["gpus"]) == 8


def test_node_runs_every_call_and_never_caches_on_the_laptop(tmp_path: Path):
    transport = NodeTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(_PATH)
        client.get(_PATH)
    assert len(transport.node_calls()) == 2
    for folder in (tmp_path / "data", tmp_path / "cfg"):
        assert not folder.exists() or not any("node" in p.name for p in folder.rglob("*"))


def test_node_a_name_that_is_not_a_plain_host_is_refused_before_the_cluster(tmp_path: Path):
    transport = NodeTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        for bad in ("-n", "node[1-3]", "a,b"):
            resp = client.get(f"/api/remotes/cluster-a/fabric/node/{bad}")
            assert resp.status_code == 422, bad
            assert resp.json()["code"] == "input_error"
    assert transport.node_calls() == []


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


def _connect(app, transport: NodeTransport, profile: Profile) -> None:
    async def connector(profile, password):
        return transport

    app.state.manager = ConnectionManager(connector=connector)
    asyncio.run(app.state.manager.connect(profile))


def test_node_one_in_flight_request_per_remote_and_host(tmp_path: Path):
    transport = NodeTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        other = asyncio.create_task(remote_fabric_node("cluster-a", "node0002", request))
        await _settle()  # the second caller shares the first request; the other host has its own
        assert len(transport.node_calls()) == 2
        transport.gate.set()
        return await asyncio.gather(first, second, other)

    first, second, other = asyncio.run(scenario())
    assert first == second
    assert other.host == "node0001"  # the fake transport answers every host with the same fixture
    calls = transport.node_calls()
    assert sum("--node node0001" in c for c in calls) == 1
    assert sum("--node node0002" in c for c in calls) == 1


def test_node_shared_request_failure_reaches_both_callers_then_recovers(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(1, "", "boom")
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await _settle()
        transport.gate.set()
        failed = await asyncio.gather(first, second, return_exceptions=True)
        await _settle()
        assert app.state.node_detail_inflight == {}
        transport.answer = CmdResult(0, _LIVE, "")
        recovered = await remote_fabric_node("cluster-a", "node0001", request)
        return failed, recovered

    failed, recovered = asyncio.run(scenario())
    assert all(isinstance(exc, RemoteCommandError) for exc in failed)
    assert len(transport.node_calls()) == 2  # one shared failing call, one fresh
    assert recovered.sources.probe == "probe-live"


def test_node_cancelled_first_caller_does_not_stop_the_second(tmp_path: Path):
    transport = NodeTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await transport.started.wait()
        second = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await _settle()
        first.cancel()
        await _settle()
        assert first.cancelled()
        transport.gate.set()
        answer = await second
        await _settle()
        assert app.state.node_detail_inflight == {}
        return answer

    answer = asyncio.run(scenario())
    assert answer.host == "node0001"
    assert len(transport.node_calls()) == 1


def test_node_in_flight_key_includes_the_preset(tmp_path: Path):
    transport = NodeTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await transport.started.wait()
        ProfileStore(app.state.settings).update("cluster-a", _profile("other"))
        second = asyncio.create_task(remote_fabric_node("cluster-a", "node0001", request))
        await _settle()
        assert len(transport.node_calls()) == 2
        transport.gate.set()
        await asyncio.gather(first, second)

    asyncio.run(scenario())
    first_call, second_call = transport.node_calls()
    assert "--preset cluster-a" in first_call and "--preset other" in second_call


def test_node_a_bad_host_raises_the_input_error_before_any_call(tmp_path: Path):
    transport = NodeTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        try:
            await remote_fabric_node("cluster-a", "--bad", request)
        except InputError as exc:
            return exc

    assert isinstance(asyncio.run(scenario()), InputError)
    assert transport.node_calls() == []


def test_node_unavailable_passes_through_as_200(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get("/api/remotes/cluster-a/fabric/node/ghost01")

    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is False
    assert body["notes"] == ["Slurm has no node named ghost01."]
    assert body["probe"] is None and body["profile"] is None


def test_node_error_answer_becomes_the_remote_error_envelope(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "error": "unknown preset \'nope\'"}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 502
    body = resp.json()
    assert body["code"] == "remote_command_error"
    assert "unknown preset 'nope'" in body["message"] + (body.get("detail") or "")


def test_node_old_cluster_crab_gets_the_outdated_answer(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(2, "", _OLD_CRAB_STDERR)
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == "crab_outdated"
    assert "older than the dashboard" in body["message"]


def test_node_a_cluster_crab_that_knows_fabric_but_not_node_is_the_outdated_answer(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(2, "", "crab: error: unrecognized arguments: --node node0001\n")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)

    assert resp.status_code == 409
    assert resp.json()["code"] == "crab_outdated"
    assert "crab update" in resp.json()["message"]


def test_node_other_command_failure_stays_a_remote_command_error(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(1, "", "Traceback: boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "remote_command_error"


def test_node_an_answer_of_the_wrong_shape_is_a_contract_error(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, '{"schema": 2, "node_detail_version": 1, "notes": 5}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_node_a_newer_cluster_schema_is_the_outdated_answer(tmp_path: Path):
    transport = NodeTransport()
    transport.answer = CmdResult(0, '{"schema": 99, "node_detail_version": 1}', "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(_PATH)
    assert resp.status_code == 409
    assert resp.json()["code"] == "crab_outdated"
