"""`POST /api/remotes/{name}/layout-preview`: what `crab validate -p <preset> --json` says about a
draft config on the connected cluster (never cached).

The transport is faked: it resolves the staging directory, records the staged file and answers
`crab validate` with a programmed result. The in-flight tests hold the call open on events, so
they are deterministic (same pattern as `tests/test_web_queue.py`).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from conftest import auth_client  # noqa: E402
from crab.web.api.remotes import LayoutPreviewRequest, remote_layout_preview
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.profiles import Profile, ProfileStore

_PATH = "/api/remotes/cluster-a/layout-preview"
_STAGING = "/home/researcher/CRAB/.web_staging"
_STAGED = f"{_STAGING}/layout-preview.json"
_DRAFT = {
    "layout": {"groups": {"A": {"nodes": 2, "within": "leaf"}}},
    "apps": [{"name": "app", "wrapper": "wrappers/app.py"}],
}
_OTHER_DRAFT = {"layout": {"groups": {"A": {"nodes": 4, "within": "near"}}}, "apps": []}

_MET_PICK = {
    "met": True,
    "unavailable": None,
    "reasons": [],
    "facts": "slurm",
    "all_idle": True,
    "busy": {},
    "expected_start": None,
    "groups": [
        {
            "name": "A",
            "hosts": "node[001-002]",
            "count": 2,
            "leaves": ["leaf-a1"],
            "above": ["cell-a"],
        }
    ],
}
_UNMET_PICK = {
    "met": False,
    "unavailable": None,
    "reasons": ["group A: only 1 idle node under one leaf switch, 2 asked"],
    "facts": "slurm",
    "all_idle": False,
    "busy": {},
    "expected_start": None,
    "groups": [
        {"name": "A", "hosts": "node001", "count": 1, "leaves": ["leaf-a1"], "above": ["cell-a"]}
    ],
}


def _report(
    ok: bool = True,
    errors: list[str] | None = None,
    warnings: list[str] | None = None,
    pick: dict | None = None,
) -> str:
    return json.dumps(
        {"ok": ok, "errors": errors or [], "warnings": warnings or [], "layout_pick": pick},
        indent=2,
    )


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class PreviewTransport(Transport):
    """Resolves the staging dir, records staged files and answers `crab validate`."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.written: list[tuple[str, str]] = []
        self.answer = CmdResult(0, _report(pick=_MET_PICK), "")
        # Answers to give first, one per validate call, before `answer` applies.
        self.queued: list[CmdResult] = []
        # Set both to hold a validate call: `started` is set when it begins, and it returns
        # once `gate` is set.
        self.started: asyncio.Event | None = None
        self.gate: asyncio.Event | None = None
        # The staged content each validate call saw (the file as it was when validate ran).
        self.seen: list[dict] = []

    @property
    def alive(self) -> bool:
        return self._alive

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        self.calls.append(command)
        self.timeouts.append(timeout)
        if command.endswith("pwd)"):
            return CmdResult(0, _STAGING + "\n", "")  # the staging directory resolves
        if "crab validate" not in command:
            return CmdResult(0, "{}", "")  # `crab info` at connect time
        self.seen.append(json.loads(self.written[-1][1]))
        if self.started is not None:
            self.started.set()
        if self.gate is not None:
            await self.gate.wait()
        return self.queued.pop(0) if self.queued else self.answer

    async def write_file(self, path: str, content: str, timeout: float | None = 30.0) -> None:
        self.written.append((path, content))

    async def close(self) -> None:
        self._alive = False

    def validate_calls(self) -> list[str]:
        return [c for c in self.calls if "crab validate" in c]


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


def _client(tmp_path: Path, transport: PreviewTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


def _preview(client: TestClient, config: dict | None = None):
    return client.post(_PATH, json={"config": _DRAFT if config is None else config})


def test_layout_preview_requires_connection(tmp_path: Path):
    with _client(tmp_path, PreviewTransport()) as client:
        client.post("/api/remotes", json=_profile().model_dump())
        resp = _preview(client)
        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"


def test_layout_preview_unknown_profile_404(tmp_path: Path):
    with _client(tmp_path, PreviewTransport()) as client:
        resp = client.post("/api/remotes/ghost/layout-preview", json={"config": _DRAFT})
        assert resp.status_code == 404


def test_layout_preview_rejects_a_body_without_a_config_object(tmp_path: Path):
    transport = PreviewTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.post(_PATH, json={}).status_code == 422
        assert client.post(_PATH, json={"config": [1, 2]}).status_code == 422
    assert transport.validate_calls() == []


def test_layout_preview_stages_the_draft_and_returns_a_met_pick(tmp_path: Path):
    transport = PreviewTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)

    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["errors"] == []
    assert body["warnings"] == []
    assert body["layout_pick"] == _MET_PICK
    assert body["checked_at"].endswith("+00:00")
    # The draft is staged under the fixed name, byte for byte what the client sent.
    ((path, content),) = transport.written
    assert path == _STAGED
    assert json.loads(content) == _DRAFT
    (call,) = transport.validate_calls()
    assert f"crab validate {_STAGED} -p cluster-a --json" in call


def test_layout_preview_overwrites_one_file_across_calls(tmp_path: Path):
    transport = PreviewTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        _preview(client, _DRAFT)
        _preview(client, _OTHER_DRAFT)
    assert [path for path, _ in transport.written] == [_STAGED, _STAGED]
    assert [json.loads(content) for _, content in transport.written] == [_DRAFT, _OTHER_DRAFT]
    assert len(transport.validate_calls()) == 2  # never cached


def test_layout_preview_unmet_pick_lists_the_reasons(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(
        0, _report(warnings=["layout: " + _UNMET_PICK["reasons"][0]], pick=_UNMET_PICK), ""
    )
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = _preview(client).json()
    assert body["ok"] is True
    assert body["layout_pick"]["met"] is False
    assert body["layout_pick"]["reasons"] == _UNMET_PICK["reasons"]
    assert body["warnings"] == ["layout: " + _UNMET_PICK["reasons"][0]]


def test_layout_preview_config_with_errors_exit_1_still_parsed(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(1, _report(ok=False, errors=["layout: group A needs nodes"]), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["errors"] == ["layout: group A needs nodes"]
    assert body["layout_pick"] is None


def test_layout_preview_without_preset_omits_the_flag_and_pick_is_null(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(0, _report(pick=None), "")
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        resp = _preview(client)
    assert resp.status_code == 200
    assert resp.json()["layout_pick"] is None
    (call,) = transport.validate_calls()
    assert f"crab validate {_STAGED} --json" in call
    assert " -p " not in call


def test_layout_preview_garbage_stdout_is_a_502_with_the_stderr_tail(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(1, "Traceback (most recent call last):\n", "ImportError: boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)
    assert resp.status_code == 502
    assert resp.json()["code"] in {"remote_command_error", "contract_error"}
    assert "ImportError: boom" in resp.json()["detail"]


def test_layout_preview_exit_0_with_garbage_stdout_is_a_502(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(0, "not json at all", "warning: something")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_layout_preview_answer_of_the_wrong_shape_is_a_contract_error(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(0, json.dumps({"hello": "world"}), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)
    assert resp.status_code == 502
    assert resp.json()["code"] == "contract_error"


def test_layout_preview_old_cluster_crab_is_said_in_words(tmp_path: Path):
    transport = PreviewTransport()
    transport.answer = CmdResult(
        2, "", "crab: error: unrecognized arguments: --json\nusage: crab validate ..."
    )
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = _preview(client)
    assert resp.status_code == 409
    assert resp.json()["code"] == "crab_outdated"


def test_layout_preview_uses_the_fabric_timeout(tmp_path: Path):
    transport = PreviewTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        _preview(client)
    assert transport.timeouts[-1] == 60.0


def test_layout_preview_never_writes_a_cache(tmp_path: Path):
    transport = PreviewTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        _preview(client)
    for folder in (tmp_path / "data", tmp_path / "cfg"):
        assert not folder.exists() or not any("preview" in p.name for p in folder.rglob("*"))


# --- one preview in flight per (remote, preset) --------------------------------------------------


def _async_request(tmp_path: Path, preset: str | None = "cluster-a"):
    app = create_app(_settings(tmp_path))
    profile = _profile(preset)
    ProfileStore(app.state.settings).add(profile)
    return app, SimpleNamespace(app=app), profile


async def _settle() -> None:
    for _ in range(8):
        await asyncio.sleep(0)


def _connect(app, transport: PreviewTransport, profile: Profile) -> None:
    async def connector(profile, password):
        return transport

    app.state.manager = ConnectionManager(connector=connector)
    asyncio.run(app.state.manager.connect(profile))


def test_layout_preview_same_body_shares_the_running_call(tmp_path: Path):
    transport = PreviewTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        # Key order differs: the canonical JSON is the same body.
        reordered = {"apps": _DRAFT["apps"], "layout": _DRAFT["layout"]}
        first = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_DRAFT), request)
        )
        await transport.started.wait()
        second = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=reordered), request)
        )
        await _settle()
        assert len(transport.validate_calls()) == 1
        transport.gate.set()
        return await asyncio.gather(first, second)

    first, second = asyncio.run(scenario())
    assert first == second
    assert first.layout_pick is not None and first.layout_pick.met is True
    assert len(transport.validate_calls()) == 1
    assert len(transport.written) == 1


def test_layout_preview_different_body_runs_after_the_running_call(tmp_path: Path):
    transport = PreviewTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_DRAFT), request)
        )
        await transport.started.wait()
        second = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_OTHER_DRAFT), request)
        )
        await _settle()
        # The second draft is not staged over the first one while it is being validated.
        assert len(transport.validate_calls()) == 1
        assert [json.loads(c) for _, c in transport.written] == [_DRAFT]
        transport.gate.set()
        return await asyncio.gather(first, second)

    asyncio.run(scenario())
    assert transport.seen == [_DRAFT, _OTHER_DRAFT]  # each validate saw its own draft
    assert len(transport.validate_calls()) == 2
    assert app.state.layout_preview_inflight == {}


def test_layout_preview_failure_of_the_first_does_not_fail_a_different_second(tmp_path: Path):
    transport = PreviewTransport()
    transport.queued = [CmdResult(1, "boom", "boom")]
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_DRAFT), request)
        )
        await transport.started.wait()
        second = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_OTHER_DRAFT), request)
        )
        await _settle()
        transport.gate.set()
        return await asyncio.gather(first, second, return_exceptions=True)

    first, second = asyncio.run(scenario())
    assert isinstance(first, Exception)
    assert second.ok is True


def test_layout_preview_cancelled_first_caller_does_not_stop_the_sharing_second(tmp_path: Path):
    transport = PreviewTransport()
    app, request, profile = _async_request(tmp_path)
    _connect(app, transport, profile)

    async def scenario():
        transport.started, transport.gate = asyncio.Event(), asyncio.Event()
        first = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_DRAFT), request)
        )
        await transport.started.wait()
        second = asyncio.create_task(
            remote_layout_preview("cluster-a", LayoutPreviewRequest(config=_DRAFT), request)
        )
        await _settle()
        first.cancel()
        await _settle()
        assert first.cancelled()
        transport.gate.set()
        return await second

    answer = asyncio.run(scenario())
    assert answer.ok is True
    assert len(transport.validate_calls()) == 1
