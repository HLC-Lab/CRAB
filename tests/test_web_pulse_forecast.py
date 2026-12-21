"""`GET /api/remotes/{name}/pulse`, `/forecast` and `queue?usage=true`: what a plain user can read.

The transport is faked and answers `crab fabric --pulse`, `crab fabric --forecast` and `crab jobs
--usage` with the JSON those verbs print. The pulse is cached for 60 s in memory; the forecast is
never cached; a shape the cluster must not see is refused before the cluster is asked.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import auth_client  # noqa: E402
from crab.web.api import remotes
from crab.web.connections.manager import ConnectionManager
from crab.web.connections.transport import CmdResult, Transport
from crab.web.server import create_app
from crab.web.settings import Settings
from crab.web.store.profiles import Profile

PULSE = {
    "schema": 2,
    "pulse_version": 1,
    "taken_at": "2026-12-21T12:00:00Z",
    "pulse": {
        "running": 2852,
        "pending": 4819,
        "submitted": 25871,
        "started": 24330,
        "completed": 21002,
        "canceled": 1240,
        "failed": 37,
        "since": "2026-12-21T00:00:00+00:00",
        "schedule": {"last_cycle_us": 3021, "mean_cycle_us": 4417, "last_queue_length": 4819},
        "backfill": {
            "last_cycle_us": 18250344,
            "mean_cycle_us": 20114221,
            "last_queue_length": 4005,
            "last_cycle_at": "2026-12-21T11:59:30+00:00",
        },
    },
    "partitions": [
        {
            "name": "gpu01",
            "state": "UP",
            "nodes": 160,
            "cpus": 17920,
            "gpus": 640,
            "max_time": "2-00:00:00",
            "hosts": "node[0001-0160]",
        }
    ],
    "reasons": {},
}
PULSE_PARTIAL = {**PULSE, "partitions": None, "reasons": {"partitions": "scontrol: access denied"}}
FORECAST = {
    "schema": 2,
    "forecast_version": 1,
    "taken_at": "2026-12-21T12:00:00Z",
    "shape": {"nodes": "2", "gres": "gpu:4", "time": "60"},
    "start": "2026-12-23T16:16:26+00:00",
    "nodes": ["node0001", "node0002"],
    "hostlist": "node[0001-0002]",
    "partition": "gpu01",
    "processors": 160,
    "refused": None,
}
REFUSED = {
    **FORECAST,
    "start": None,
    "nodes": [],
    "hostlist": None,
    "partition": None,
    "processors": None,
    "refused": "QOSMaxSubmitJobPerUserLimit",
}
QUEUE = {
    "schema": 2,
    "queue_version": 1,
    "generated_at": "2026-12-21T12:00:00Z",
    "user": "me01",
    "visibility": "mine",
    "running": [
        {
            "id": "1000001",
            "user": "me01",
            "name": "crab_one",
            "state": "RUNNING",
            "slurm_state": "RUNNING",
            "nodes": "node0001",
            "node_count": 1,
            "elapsed": "0:10:00",
            "limit": "1:00:00",
            "left": "0:50:00",
            "reason": "None",
            "start": "2026-12-21T11:50:00+00:00",
            "expected_nodes": "",
            "partition": "gpu01",
            "gres": "gres/gpu:4",
            "mine": True,
            "crab": True,
            "usage": {"steps": [{"step": "0", "ave_cpu_s": 760.5, "max_rss_bytes": 2147483648}]},
            "energy_j": 987654,
        }
    ],
    "pending": [],
    "counts": {"running": 1, "pending": 0, "nodes_busy": 1},
    "skipped": 0,
}
_OLD_CRAB_STDERR = "crab: error: unrecognized arguments: --pulse\n"


class VerbTransport(Transport):
    """Answers the three verbs from the constants above; records every command."""

    def __init__(self) -> None:
        self._alive = True
        self.calls: list[str] = []
        self.timeouts: list[float | None] = []
        self.answers: dict[str, CmdResult] = {
            "--pulse": CmdResult(0, json.dumps(PULSE), ""),
            "--forecast": CmdResult(0, json.dumps(FORECAST), ""),
            "crab jobs": CmdResult(0, json.dumps(QUEUE), ""),
        }

    @property
    def alive(self) -> bool:
        return self._alive

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        self.calls.append(command)
        self.timeouts.append(timeout)
        for marker, answer in self.answers.items():
            if marker in command:
                return answer
        return CmdResult(0, "{}", "")

    async def close(self) -> None:
        self._alive = False

    def calls_with(self, marker: str) -> list[str]:
        return [c for c in self.calls if marker in c]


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


def _client(tmp_path: Path, transport: VerbTransport) -> TestClient:
    async def connector(profile, password):
        return transport

    settings = Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")
    app = create_app(settings, manager=ConnectionManager(connector=connector))
    return auth_client(app)


def _connected(client: TestClient, preset: str | None = "cluster-a") -> None:
    client.post("/api/remotes", json=_profile(preset).model_dump())
    assert client.post("/api/remotes/cluster-a/connect").status_code == 200


PULSE_PATH = "/api/remotes/cluster-a/pulse"
FORECAST_PATH = "/api/remotes/cluster-a/forecast"
QUEUE_PATH = "/api/remotes/cluster-a/queue"


# --------------------------------------------------------------------------- #
# pulse
# --------------------------------------------------------------------------- #
def test_pulse_requires_a_connection_and_a_known_profile(tmp_path: Path):
    with _client(tmp_path, VerbTransport()) as client:
        assert client.get("/api/remotes/ghost/pulse").status_code == 404
        client.post("/api/remotes", json=_profile().model_dump())
        resp = client.get(PULSE_PATH)
        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"


def test_pulse_runs_the_verb_with_the_preset_and_returns_the_payload(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(PULSE_PATH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["schema"] == 2
    assert body["pulse_version"] == 1
    assert body["pulse"]["running"] == 2852
    assert body["pulse"]["backfill"]["last_cycle_at"] == "2026-12-21T11:59:30+00:00"
    assert body["partitions"][0]["gpus"] == 640
    assert body["reasons"] == {}
    (call,) = transport.calls_with("--pulse")
    assert "crab fabric --pulse --json --preset cluster-a" in call


def test_pulse_with_a_denied_part_is_a_normal_answer(tmp_path: Path):
    transport = VerbTransport()
    transport.answers["--pulse"] = CmdResult(0, json.dumps(PULSE_PARTIAL), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get(PULSE_PATH).json()

    assert body["partitions"] is None
    assert body["reasons"] == {"partitions": "scontrol: access denied"}
    assert body["pulse"]["pending"] == 4819


def test_pulse_unavailable_is_returned_as_it_is(tmp_path: Path):
    transport = VerbTransport()
    answer = {"schema": 2, "available": False, "note": "local cluster: no scheduler pulse"}
    transport.answers["--pulse"] = CmdResult(0, json.dumps(answer), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get(PULSE_PATH).json()

    assert body["available"] is False
    assert body["pulse"] is None


def test_pulse_is_cached_for_sixty_seconds_in_memory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    clock = [1000.0]
    monkeypatch.setattr(remotes, "_monotonic", lambda: clock[0])
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        first = client.get(PULSE_PATH).json()
        clock[0] += 59
        second = client.get(PULSE_PATH).json()
        assert len(transport.calls_with("--pulse")) == 1
        assert first == second

        clock[0] += 2  # past 60 s
        client.get(PULSE_PATH)
        assert len(transport.calls_with("--pulse")) == 2

        client.get(PULSE_PATH, params={"refresh": "true"})
        assert len(transport.calls_with("--pulse")) == 3


def test_pulse_cache_is_per_preset_and_writes_no_file(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(PULSE_PATH)
    root = tmp_path / "cfg"
    assert not root.exists() or not any("pulse" in p.name for p in root.rglob("*"))
    data = tmp_path / "data"
    assert not data.exists() or not any("pulse" in p.name for p in data.rglob("*"))


def test_pulse_failure_is_not_cached(tmp_path: Path):
    transport = VerbTransport()
    transport.answers["--pulse"] = CmdResult(1, "", "boom")
    with _client(tmp_path, transport) as client:
        _connected(client)
        assert client.get(PULSE_PATH).status_code >= 400
        transport.answers["--pulse"] = CmdResult(0, json.dumps(PULSE), "")
        assert client.get(PULSE_PATH).status_code == 200
    assert len(transport.calls_with("--pulse")) == 2


def test_pulse_on_an_old_cluster_crab_says_so(tmp_path: Path):
    transport = VerbTransport()
    transport.answers["--pulse"] = CmdResult(2, "", _OLD_CRAB_STDERR)
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(PULSE_PATH)

    assert resp.status_code == 409 or resp.status_code == 502
    assert "older than the dashboard" in resp.json()["message"]


# --------------------------------------------------------------------------- #
# forecast
# --------------------------------------------------------------------------- #
def test_forecast_passes_the_shape_flags_to_the_verb(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(
            FORECAST_PATH,
            params={
                "nodes": 2,
                "gpus_per_node": 4,
                "time": "60",
                "qos": "normal",
                "account": "acct01",
                "partition": "gpu01",
                "exclusive": "true",
            },
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["forecast_version"] == 1
    assert body["start"] == "2026-12-23T16:16:26+00:00"
    assert body["nodes"] == ["node0001", "node0002"]
    assert body["refused"] is None
    (call,) = transport.calls_with("--forecast")
    assert "crab fabric --forecast" in call and "--json" in call
    for part in (
        "--nodes 2",
        "--gpus-per-node 4",
        "--time 60",
        "--qos normal",
        "--account acct01",
        "--partition gpu01",
        "--exclusive",
        "--preset cluster-a",
    ):
        assert part in call


def test_forecast_without_a_shape_still_runs(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client, preset=None)
        assert client.get(FORECAST_PATH).status_code == 200
    (call,) = transport.calls_with("--forecast")
    assert "--nodes" not in call and "--preset" not in call


def test_forecast_refusal_is_a_normal_answer(tmp_path: Path):
    transport = VerbTransport()
    transport.answers["--forecast"] = CmdResult(0, json.dumps(REFUSED), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get(FORECAST_PATH, params={"nodes": 2}).json()

    assert body["refused"] == "QOSMaxSubmitJobPerUserLimit"
    assert body["start"] is None and body["nodes"] == []


def test_forecast_is_never_cached(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        client.get(FORECAST_PATH, params={"nodes": 2})
        client.get(FORECAST_PATH, params={"nodes": 2})
    assert len(transport.calls_with("--forecast")) == 2


@pytest.mark.parametrize(
    "params",
    [
        {"nodes": 0},
        {"nodes": -1},
        {"gpus_per_node": -1},
        {"qos": "a b"},
        {"account": "--wrap=x"},
        {"partition": "x;y"},
        {"time": "soon"},
    ],
)
def test_forecast_refuses_a_bad_shape_before_asking_the_cluster(tmp_path: Path, params: dict):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(FORECAST_PATH, params=params)

    assert resp.status_code in (400, 422)
    assert transport.calls_with("--forecast") == []


def test_forecast_error_answer_from_the_cluster_is_a_command_error(tmp_path: Path):
    transport = VerbTransport()
    transport.answers["--forecast"] = CmdResult(
        0, json.dumps({"schema": 2, "error": "Preset 'x' not found"}), ""
    )
    with _client(tmp_path, transport) as client:
        _connected(client)
        resp = client.get(FORECAST_PATH, params={"nodes": 1})

    assert resp.status_code == 502
    assert "not found" in resp.json()["message"]


# --------------------------------------------------------------------------- #
# queue usage
# --------------------------------------------------------------------------- #
def test_queue_usage_adds_the_flag_and_returns_usage_and_energy(tmp_path: Path):
    transport = VerbTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get(QUEUE_PATH, params={"mine": "true", "usage": "true"}).json()

    (call,) = transport.calls_with("crab jobs")
    assert "crab jobs --json --mine --usage --preset cluster-a" in call
    job = body["running"][0]
    assert job["energy_j"] == 987654
    assert job["usage"]["steps"][0]["ave_cpu_s"] == 760.5


def test_queue_without_usage_has_no_flag_and_no_usage_keys(tmp_path: Path):
    transport = VerbTransport()
    plain = json.loads(json.dumps(QUEUE))
    del plain["running"][0]["usage"], plain["running"][0]["energy_j"]
    transport.answers["crab jobs"] = CmdResult(0, json.dumps(plain), "")
    with _client(tmp_path, transport) as client:
        _connected(client)
        body = client.get(QUEUE_PATH).json()

    (call,) = transport.calls_with("crab jobs")
    assert "--usage" not in call
    assert body["running"][0].get("usage") is None
    assert body["running"][0].get("energy_j") is None
