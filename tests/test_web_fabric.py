"""Fabric routes: /api/remotes/{name}/fabric and /fabric/state.

No real SSH: a command-aware fake transport answers from the real `crab fabric` outputs kept in
the frontend fixtures.
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from conftest import REPO, auth_client  # noqa: E402
from crab.web.api.remotes import remote_fabric_state
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.errors import RemoteCommandError
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.cache import LocalCache
from crab.web.store.profiles import Profile, ProfileStore

_FIXTURES = REPO / "src" / "crab" / "webui" / "tests" / "fixtures" / "fabric"
_STATIC = (_FIXTURES / "cells23.json").read_text()
_STATE = (_FIXTURES / "cells23.state.json").read_text()
_UNAVAILABLE = (
    '{"schema": 2, "available": false, "note": "sinfo is unavailable or printed no nodes."}'
)
_OLD_CRAB_STDERR = (
    "usage: crab [-h] {run,info} ...\n"
    "crab: error: argument command: invalid choice: 'fabric' (choose from 'run', 'info')\n"
)


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class FabricTransport(Transport):
    """Answers `crab fabric` from the fixtures; every command and timeout is recorded."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.static = CmdResult(0, _STATIC, "")
        self.state = CmdResult(0, _STATE, "")
        # Set both to hold a state call: `state_started` is set when it begins, and it
        # returns once `state_gate` is set.
        self.state_started: asyncio.Event | None = None
        self.state_gate: asyncio.Event | None = None
        # What `crab info --json` answers (the connect check reads the CRAB version from it).
        self.info = "{}"

    @property
    def alive(self) -> bool:
        return self._alive

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        self.calls.append(command)
        self.timeouts.append(timeout)
        if "fabric" not in command:
            return CmdResult(0, self.info if " info " in command else "{}", "")
        if "--state" in command:
            if self.state_started is not None:
                self.state_started.set()
            if self.state_gate is not None:
                await self.state_gate.wait()
            return self.state
        return self.static

    async def close(self) -> None:
        self._alive = False

    def fabric_calls(self, state: bool) -> list[str]:
        return [c for c in self.calls if "fabric" in c and ("--state" in c) is state]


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


def _client(tmp_path: Path, transport: FabricTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


def test_fabric_routes_require_connection(tmp_path: Path):
    with _client(tmp_path, FabricTransport()) as client:
        client.post("/api/remotes", json=_profile().model_dump())
        for path in ("/api/remotes/cluster-a/fabric", "/api/remotes/cluster-a/fabric/state"):
            resp = client.get(path)
            assert resp.status_code == 502
            assert resp.json()["code"] == "connection_error"


def test_fabric_unknown_profile_404(tmp_path: Path):
    with _client(tmp_path, FabricTransport()) as client:
        assert client.get("/api/remotes/ghost/fabric").status_code == 404
        assert client.get("/api/remotes/ghost/fabric/state").status_code == 404


def test_fabric_runs_command_with_preset_and_returns_payload(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get("/api/remotes/cluster-a/fabric")

    assert resp.status_code == 200
    body = resp.json()
    expected = json.loads(_STATIC)
    assert body["schema"] == expected["schema"]
    assert body["scheduler"] == "slurm"
    assert body["fabric"] == expected["fabric"]
    assert body["from_cache"] is False
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\+00:00|Z)", body["cached_at"])
    calls = transport.fabric_calls(state=False)
    assert len(calls) == 1
    assert "crab fabric --json --preset cluster-a" in calls[0]
    assert "--state" not in calls[0]


def test_fabric_without_preset_omits_the_flag(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        assert client.get("/api/remotes/cluster-a/fabric").status_code == 200
    (call,) = transport.fabric_calls(state=False)
    assert "crab fabric --json" in call
    assert "--preset" not in call


def test_fabric_second_call_is_served_from_cache_and_refresh_reruns(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        first = client.get("/api/remotes/cluster-a/fabric").json()
        second = client.get("/api/remotes/cluster-a/fabric").json()
        assert len(transport.fabric_calls(state=False)) == 1
        assert second["from_cache"] is True
        assert second["cached_at"] == first["cached_at"]
        assert second["fabric"] == first["fabric"]

        refreshed = client.get("/api/remotes/cluster-a/fabric?refresh=1").json()
        assert len(transport.fabric_calls(state=False)) == 2
        assert refreshed["from_cache"] is False

        # The refresh rewrote the cache: the next plain call is a hit again, with no new command.
        again = client.get("/api/remotes/cluster-a/fabric").json()
        assert again["from_cache"] is True
        assert again["cached_at"] == refreshed["cached_at"]
        assert len(transport.fabric_calls(state=False)) == 2


def _info(version: str) -> str:
    return json.dumps({"schema": 2, "crab_version": version})


def test_fabric_cache_is_served_while_the_cluster_crab_is_unchanged(tmp_path: Path):
    transport = FabricTransport()
    transport.info = _info("1.8.0")
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        # Connecting again to the same CRAB keeps the entry.
        assert client.post("/api/remotes/cluster-a/connect").status_code == 200
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True
    assert len(transport.fabric_calls(state=False)) == 1


def test_fabric_cache_from_another_crab_version_is_a_miss(tmp_path: Path):
    transport = FabricTransport()
    transport.info = _info("1.8.0")
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True

        # The cluster's CRAB is upgraded: the next connect reports the new version.
        transport.info = _info("1.8.1")
        assert client.post("/api/remotes/cluster-a/connect").status_code == 200
        fresh = client.get("/api/remotes/cluster-a/fabric").json()
        assert fresh["from_cache"] is False
        assert len(transport.fabric_calls(state=False)) == 2

        # The rewrite carries the new version: the next call is a hit again.
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True
    assert len(transport.fabric_calls(state=False)) == 2


def test_fabric_cache_entry_without_a_version_is_a_miss_once_the_cluster_reports_one(
    tmp_path: Path,
):
    transport = FabricTransport()
    transport.info = _info("1.8.0")
    _write_cache_entry(tmp_path, _entry(_GOOD))
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
    assert len(transport.fabric_calls(state=False)) == 1


def _info_with_digest(digest: str | None) -> str:
    preset: dict = {"name": "cluster-a", "description": "x"}
    if digest is not None:
        preset["fabric_digest"] = digest
    return json.dumps({"schema": 2, "crab_version": "1.8.0", "presets": [preset]})


def test_fabric_cache_is_a_miss_once_the_preset_description_changed(tmp_path: Path):
    transport = FabricTransport()
    transport.info = _info_with_digest("aaa")
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True

        # The preset gained or changed its documented network: the next connect reports a new digest.
        transport.info = _info_with_digest("bbb")
        assert client.post("/api/remotes/cluster-a/connect").status_code == 200
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        # The rewrite carries the new digest: a hit again.
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True
    assert len(transport.fabric_calls(state=False)) == 2


def test_fabric_cache_written_before_the_digest_existed_is_a_miss(tmp_path: Path):
    transport = FabricTransport()
    transport.info = _info_with_digest(None)
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True
        # The cluster now reports a documented network: the old entry has no digest.
        transport.info = _info_with_digest("aaa")
        client.post("/api/remotes/cluster-a/connect")
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False


def test_fabric_cache_key_includes_the_preset(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset="cluster-a")
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is False
        assert client.get("/api/remotes/cluster-a/fabric").json()["from_cache"] is True

        changed = _profile(preset="other")
        assert client.put("/api/remotes/cluster-a", json=changed.model_dump()).status_code == 200
        client.post("/api/remotes/cluster-a/connect")
        resp = client.get("/api/remotes/cluster-a/fabric").json()
        assert resp["from_cache"] is False
    calls = transport.fabric_calls(state=False)
    assert len(calls) == 2
    assert "--preset other" in calls[1]


def test_fabric_static_call_uses_a_60_second_timeout(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get("/api/remotes/cluster-a/fabric")
    idx = next(i for i, c in enumerate(transport.calls) if "fabric" in c)
    assert transport.timeouts[idx] == 60.0


def test_fabric_state_runs_every_call_and_is_never_cached(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        first = client.get("/api/remotes/cluster-a/fabric/state")
        second = client.get("/api/remotes/cluster-a/fabric/state")

    assert first.status_code == 200 and second.status_code == 200
    expected = json.loads(_STATE)
    body = first.json()
    assert body["schema"] == expected["schema"]
    assert body["fabric_version"] == expected["fabric_version"]
    assert body["states"] == expected["states"]
    assert body["taken_at"] == expected["taken_at"]
    assert "from_cache" not in body
    calls = transport.fabric_calls(state=True)
    assert len(calls) == 2
    assert all("crab fabric --state --json --preset cluster-a" in c for c in calls)


def _async_request(tmp_path: Path, transport: FabricTransport, preset: str | None = "cluster-a"):
    """A request-like object over a real app, plus the connected profile, for async route calls."""
    app = create_app(_settings(tmp_path))
    profile = _profile(preset)
    ProfileStore(app.state.settings).add(profile)
    return app, SimpleNamespace(app=app), profile


async def _settle() -> None:
    """Let every ready task run to its next wait."""
    for _ in range(5):
        await asyncio.sleep(0)


def _connect(app, transport: FabricTransport, profile: Profile) -> None:
    async def connector(profile, password):
        return transport

    app.state.manager = ConnectionManager(connector=connector)
    asyncio.run(app.state.manager.connect(profile))


def test_fabric_state_one_in_flight_request_per_remote(tmp_path: Path):
    transport = FabricTransport()
    app, request, profile = _async_request(tmp_path, transport)
    _connect(app, transport, profile)

    async def scenario():
        transport.state_started, transport.state_gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await transport.state_started.wait()
        second = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await _settle()  # the second caller is now waiting on the shared request
        assert len(transport.fabric_calls(state=True)) == 1
        transport.state_gate.set()
        return await asyncio.gather(first, second)

    first, second = asyncio.run(scenario())
    assert first == second
    assert first.states == json.loads(_STATE)["states"]
    assert len(transport.fabric_calls(state=True)) == 1


def test_fabric_state_shared_request_failure_reaches_both_callers_then_recovers(tmp_path: Path):
    transport = FabricTransport()
    transport.state = CmdResult(1, "", "boom")
    app, request, profile = _async_request(tmp_path, transport)
    _connect(app, transport, profile)

    async def scenario():
        transport.state_started, transport.state_gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await transport.state_started.wait()
        second = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await _settle()
        transport.state_gate.set()
        failed = await asyncio.gather(first, second, return_exceptions=True)
        await _settle()
        assert app.state.fabric_state_inflight == {}
        transport.state = CmdResult(0, _STATE, "")
        recovered = await remote_fabric_state("cluster-a", request)
        return failed, recovered

    failed, recovered = asyncio.run(scenario())
    assert all(isinstance(exc, RemoteCommandError) for exc in failed)
    assert len(transport.fabric_calls(state=True)) == 2  # one shared failing call, one fresh
    assert recovered.states == json.loads(_STATE)["states"]


def test_fabric_state_cancelled_first_caller_does_not_stop_the_second(tmp_path: Path):
    transport = FabricTransport()
    app, request, profile = _async_request(tmp_path, transport)
    _connect(app, transport, profile)

    async def scenario():
        transport.state_started, transport.state_gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await transport.state_started.wait()
        second = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await _settle()
        first.cancel()
        await _settle()
        assert first.cancelled()
        transport.state_gate.set()
        answer = await second
        await _settle()
        assert app.state.fabric_state_inflight == {}
        return answer

    answer = asyncio.run(scenario())
    assert answer.states == json.loads(_STATE)["states"]
    assert len(transport.fabric_calls(state=True)) == 1


def test_fabric_state_in_flight_key_includes_the_preset(tmp_path: Path):
    transport = FabricTransport()
    app, request, profile = _async_request(tmp_path, transport)
    _connect(app, transport, profile)

    async def scenario():
        transport.state_started, transport.state_gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await transport.state_started.wait()
        # The profile's preset changes while the first request runs: a different request.
        ProfileStore(app.state.settings).update("cluster-a", _profile("other"))
        second = asyncio.create_task(remote_fabric_state("cluster-a", request))
        await _settle()
        assert len(transport.fabric_calls(state=True)) == 2
        transport.state_gate.set()
        await asyncio.gather(first, second)

    asyncio.run(scenario())
    first_call, second_call = transport.fabric_calls(state=True)
    assert "--preset cluster-a" in first_call
    assert "--preset other" in second_call


def test_fabric_unavailable_passes_through_as_200(tmp_path: Path):
    transport = FabricTransport()
    transport.static = CmdResult(0, _UNAVAILABLE, "")
    transport.state = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        static = client.get("/api/remotes/cluster-a/fabric")
        state = client.get("/api/remotes/cluster-a/fabric/state")

    assert static.status_code == 200
    assert static.json()["available"] is False
    assert static.json()["note"] == "sinfo is unavailable or printed no nodes."
    assert static.json().get("fabric") is None
    assert static.json()["from_cache"] is False
    assert state.status_code == 200
    assert state.json()["available"] is False
    assert state.json()["note"] == "sinfo is unavailable or printed no nodes."


def test_fabric_unavailable_is_not_cached(tmp_path: Path):
    transport = FabricTransport()
    transport.static = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get("/api/remotes/cluster-a/fabric")
        transport.static = CmdResult(0, _STATIC, "")
        again = client.get("/api/remotes/cluster-a/fabric").json()
    assert again["from_cache"] is False
    assert again["fabric"] is not None
    assert len(transport.fabric_calls(state=False)) == 2


def test_fabric_error_answer_becomes_the_remote_error_envelope(tmp_path: Path):
    transport = FabricTransport()
    error = '{"schema": 2, "error": "unknown preset \'nope\'"}'
    transport.static = CmdResult(0, error, "")
    transport.state = CmdResult(0, error, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        for path in ("/api/remotes/cluster-a/fabric", "/api/remotes/cluster-a/fabric/state"):
            resp = client.get(path)
            assert resp.status_code == 502
            body = resp.json()
            assert body["code"] == "remote_command_error"
            assert "unknown preset 'nope'" in body["message"] + (body.get("detail") or "")


def test_fabric_old_cluster_crab_gets_the_outdated_answer(tmp_path: Path):
    transport = FabricTransport()
    old = CmdResult(2, "", _OLD_CRAB_STDERR)
    transport.static = old
    transport.state = old
    with _client(tmp_path, transport) as client:
        _connected(client)
        for path in ("/api/remotes/cluster-a/fabric", "/api/remotes/cluster-a/fabric/state"):
            resp = client.get(path)
            assert resp.status_code == 409
            body = resp.json()
            assert body["code"] == "crab_outdated"
            assert "older than the dashboard" in body["message"]
            assert "crab fabric" in body["message"]
            assert "crab update" in body["message"]


def test_fabric_other_command_failure_stays_a_remote_command_error(tmp_path: Path):
    transport = FabricTransport()
    transport.static = CmdResult(1, "", "Traceback: boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get("/api/remotes/cluster-a/fabric")
    assert resp.status_code == 502
    assert resp.json()["code"] == "remote_command_error"


_GOOD = json.loads(_STATIC)


def _write_cache_entry(tmp_path: Path, content: str) -> Path:
    """Put raw text where the fabric cache of remote `cluster-a` / preset `cluster-a` lives."""
    path = LocalCache(_settings(tmp_path))._path("fabric", "cluster-a@cluster-a")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    return path


def _entry(data: object, fetched_at: str | None = "2020-01-01T00:00:00+00:00") -> str:
    entry: dict = {"data": data}
    if fetched_at is not None:
        entry["fetched_at"] = fetched_at
    return json.dumps(entry)


def _unusable_entries() -> dict[str, str]:
    return {
        "bad shape": _entry({"schema": 2, "scheduler": "slurm", "fabric": {"bad": 1}}),
        "no fabric and not unavailable": _entry(
            {"schema": 2, "scheduler": "slurm", "fabric": None}
        ),
        "other schema": _entry({**_GOOD, "schema": 1}),
        "newer schema": _entry({**_GOOD, "schema": 99}),
        "corrupt json": "{not json",
        "not an object": "[1, 2]",
        "data not an object": _entry([1, 2]),
        "missing fetched_at": _entry(_GOOD, fetched_at=None),
    }


def test_fabric_unusable_cache_entry_is_a_miss_and_is_rewritten(tmp_path: Path):
    for label, content in _unusable_entries().items():
        folder = tmp_path / label.replace(" ", "_")
        transport = FabricTransport()
        path = _write_cache_entry(folder, content)
        with _client(folder, transport) as client:
            _connected(client)
            resp = client.get("/api/remotes/cluster-a/fabric")
        assert resp.status_code == 200, label
        assert resp.json()["from_cache"] is False, label
        assert resp.json()["fabric"] == _GOOD["fabric"], label
        assert len(transport.fabric_calls(state=False)) == 1, label
        rewritten = json.loads(path.read_text())
        assert rewritten["data"] == _GOOD, label
        assert rewritten["fetched_at"] != "2020-01-01T00:00:00+00:00", label


def test_fabric_good_cache_entry_written_by_hand_is_served(tmp_path: Path):
    transport = FabricTransport()
    _write_cache_entry(tmp_path, _entry(_GOOD))
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get("/api/remotes/cluster-a/fabric").json()
    assert body["from_cache"] is True
    assert body["cached_at"] == "2020-01-01T00:00:00+00:00"
    assert transport.fabric_calls(state=False) == []


def test_fabric_unavailable_live_keeps_the_cached_tree_with_the_live_note(tmp_path: Path):
    transport = FabricTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        first = client.get("/api/remotes/cluster-a/fabric").json()
        transport.static = CmdResult(0, _UNAVAILABLE, "")
        again = client.get("/api/remotes/cluster-a/fabric?refresh=1")

    assert again.status_code == 200
    body = again.json()
    assert len(transport.fabric_calls(state=False)) == 2  # the live call did run
    assert body["from_cache"] is True
    assert body["cached_at"] == first["cached_at"]
    assert body["fabric"] == first["fabric"]
    assert body["note"] == "sinfo is unavailable or printed no nodes."
    # The cache still holds the good fabric.
    entry = LocalCache(_settings(tmp_path)).read("fabric", "cluster-a@cluster-a")
    assert entry is not None and entry["data"]["fabric"] == first["fabric"]


def test_fabric_unavailable_live_without_a_cached_fabric_passes_through(tmp_path: Path):
    transport = FabricTransport()
    transport.static = CmdResult(0, _UNAVAILABLE, "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get("/api/remotes/cluster-a/fabric?refresh=1").json()
    assert body["from_cache"] is False
    assert body["available"] is False
    assert body["fabric"] is None
    assert body["note"] == "sinfo is unavailable or printed no nodes."
