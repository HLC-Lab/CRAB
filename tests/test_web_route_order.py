"""The ordered route table of /api/jobs, and which routers this line mounts."""

from __future__ import annotations

from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from conftest import auth_client, mounted_api_paths, requires_route  # noqa: E402
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402


# `develop` mounts /api/jobs; the sbatchman line does not (it only authors campaigns),
# so the test skips here and runs again after a merge from `develop`.
@requires_route("/api/jobs")
def test_jobs_route_order_is_pinned(tmp_path: Path):
    # Pinned because FastAPI matches routes in registration order and the jobs
    # routers get split across modules. `app.routes` holds lazy included-router
    # objects, so the table is read from the OpenAPI paths, which follow that order.
    app = create_app(Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data"))
    actual = [
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        if path.startswith("/api/jobs")
        for method in operations
    ]
    expected = [
        ("POST", "/api/jobs/submit"),
        ("GET", "/api/jobs/submissions/{submission_id}"),
        ("GET", "/api/jobs"),
        ("POST", "/api/jobs/{record_id}/cancel"),
        ("GET", "/api/jobs/{record_id}/logs"),
        ("GET", "/api/jobs/{record_id}/experiments"),
        ("GET", "/api/jobs/report/{config_name}"),
    ]
    assert actual == expected


def test_dead_routers_are_not_mounted_and_live_ones_are(tmp_path: Path, monkeypatch):
    # The sbatchman line only authors campaigns (ADR-026, ADR-045): the Jobs and Results
    # routers stay in the tree for merges from `develop` but are not registered here.
    paths = mounted_api_paths()
    for dead in (
        "/api/jobs",
        "/api/experiments",
        "/api/results",
        "/api/sbatchman",
        "/api/local",
    ):
        assert not [p for p in paths if p.startswith(dead)], dead
    # The Remotes routes are unhooked (ADR-048); only the progress poll of the Wrappers page stays.
    assert [p for p in paths if p.startswith("/api/remotes")] == ["/api/remotes/{name}/progress"]
    for live in (
        "/api/wrappers",
        "/api/umbrella",
        "/api/health",
    ):
        assert [p for p in paths if p.startswith(live)], live

    from crab.web.api import jobs_submit

    calls: list[object] = []

    async def _boom(*args, **kwargs):
        calls.append(args)
        raise AssertionError("crab run must not be reachable on this line")

    monkeypatch.setattr(jobs_submit, "run_crab_json", _boom)
    app = create_app(Settings(config_dir=tmp_path / "cfg2", data_dir=tmp_path / "data2"))
    with auth_client(app) as client:
        posted = client.post("/api/jobs/submit", json={})
        assert posted.status_code in (404, 405), posted.status_code
        # A GET to an unmatched /api/... path is an API error (404 JSON, code not_found),
        # never the JSON jobs list and never the SPA shell.
        listed = client.get("/api/jobs")
        assert listed.status_code == 404, listed.status_code
        assert listed.headers["content-type"].startswith("application/json")
        assert listed.json()["code"] == "not_found"
        assert client.get("/api/health").status_code == 200
    assert calls == []


_DEAD_PREFIXES = (
    "/api/jobs",
    "/api/experiments",
    "/api/results",
    "/api/remotes",
    "/api/sbatchman",
    "/api/local",
)
_LIVE_PREFIXES = (
    "/api/wrappers",
    "/api/umbrella",
    "/api/health",
)


def _openapi_paths(tmp_path: Path, **kwargs: bool) -> tuple[str, ...]:
    settings = Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")
    return tuple(create_app(settings, **kwargs).openapi()["paths"])


def test_default_app_has_no_unmounted_router_paths(tmp_path: Path):
    paths = _openapi_paths(tmp_path)
    for dead in _DEAD_PREFIXES:
        left = [p for p in paths if p.startswith(dead) and p != "/api/remotes/{name}/progress"]
        assert not left, dead


def test_include_unmounted_routers_adds_the_dead_paths_for_type_generation(tmp_path: Path):
    paths = _openapi_paths(tmp_path, include_unmounted_routers=True)
    for prefix in _DEAD_PREFIXES + _LIVE_PREFIXES:
        assert [p for p in paths if p.startswith(prefix)], prefix


def test_include_unmounted_routers_only_adds_paths(tmp_path: Path):
    default = set(_openapi_paths(tmp_path / "a"))
    switched = set(_openapi_paths(tmp_path / "b", include_unmounted_routers=True))
    assert default < switched
    assert all(p.startswith(_DEAD_PREFIXES) for p in switched - default)
