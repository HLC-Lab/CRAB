"""`/api/remotes/{name}/probe`: the hardware kinds and the confirmed submission of probe jobs."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from conftest import auth_client
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult
from crab.web.server import create_app
from test_web_fabric_node import NodeTransport, _connected, _profile, _settings

_PATH = "/api/remotes/cluster-a/probe"
KINDS = {
    "schema": 2,
    "available": True,
    "missing": 1,
    "kinds": [
        {
            "id": "0a1b2c3d",
            "key": "64|256000|(null)|cpu",
            "cpus": 64,
            "memory_mb": 256000,
            "nodes": 4,
            "state": "missing",
            "example": "node0001",
            "example_idle": True,
        }
    ],
}
SUBMITTED = {
    "schema": 2,
    "dry_run": False,
    "jobs": [{"kind": "0a1b2c3d", "node": "node0001", "partition": None, "job_id": "12"}],
    "skipped": [],
    "node_minutes": 2,
}


class ProbeTransport(NodeTransport):
    def __init__(self, answer: CmdResult) -> None:
        super().__init__()
        self.probe = answer

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        if " probe " not in command:
            return await super().run(command, timeout)
        self.calls.append(command)
        return self.probe

    def probe_calls(self) -> list[str]:
        return [c for c in self.calls if " probe " in c]


def ok(answer: object) -> ProbeTransport:
    return ProbeTransport(CmdResult(0, json.dumps(answer), ""))


def client(tmp_path: Path, transport: ProbeTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    return auth_client(
        create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    )


def test_kinds_come_from_crab_probe_missing_with_the_preset(tmp_path: Path) -> None:
    transport = ok(KINDS)
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.get(_PATH)
    assert answer.status_code == 200
    assert answer.json()["kinds"][0]["id"] == "0a1b2c3d" and answer.json()["missing"] == 1
    (call,) = transport.probe_calls()
    assert "probe --missing --json --preset cluster-a" in call


def test_nothing_is_submitted_without_a_confirmation(tmp_path: Path) -> None:
    transport = ok(SUBMITTED)
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.post(_PATH, json={})
    assert answer.status_code == 422 or answer.json()["code"] == "input_error"
    assert transport.probe_calls() == []


def test_a_confirmed_submit_names_the_kinds_and_returns_the_jobs(tmp_path: Path) -> None:
    transport = ok(SUBMITTED)
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.post(_PATH, json={"confirm": True, "kinds": ["0a1b2c3d"]})
    assert answer.json()["jobs"][0]["job_id"] == "12"
    (call,) = transport.probe_calls()
    assert "probe --submit --json --preset cluster-a --kind 0a1b2c3d" in call
    assert "--dry-run" not in call


def test_a_dry_run_needs_no_confirmation(tmp_path: Path) -> None:
    transport = ok({**SUBMITTED, "dry_run": True})
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.post(_PATH, json={"dry_run": True})
    assert answer.status_code == 200
    assert "--preset cluster-a --dry-run" in transport.probe_calls()[0]


def test_a_kind_that_is_not_an_id_never_reaches_the_cluster(tmp_path: Path) -> None:
    transport = ok(SUBMITTED)
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.post(_PATH, json={"confirm": True, "kinds": ["x; rm -rf /"]})
    assert answer.json()["code"] == "input_error"
    assert transport.probe_calls() == []


def test_without_a_preset_there_is_no_submit(tmp_path: Path) -> None:
    transport = ok(SUBMITTED)
    with client(tmp_path, transport) as web:
        _connected(web, preset=None)
        answer = web.post(_PATH, json={"confirm": True})
    assert answer.json()["code"] == "input_error"
    assert transport.probe_calls() == []


def test_an_older_crab_without_the_option_asks_for_an_update(tmp_path: Path) -> None:
    stderr = "crab: error: unrecognized arguments: --missing"
    transport = ProbeTransport(CmdResult(2, "", stderr))
    with client(tmp_path, transport) as web:
        _connected(web)
        answer = web.get(_PATH)
    assert answer.json()["code"] == "crab_outdated"


def test_the_route_needs_a_connection(tmp_path: Path) -> None:
    with client(tmp_path, ok(KINDS)) as web:
        web.post("/api/remotes", json=_profile().model_dump())
        assert web.get(_PATH).json()["code"] == "connection_error"
