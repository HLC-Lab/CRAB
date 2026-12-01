"""FastAPI application factory for the CRAB web dashboard.

``create_app()`` builds the ASGI app: API routes under ``/api`` plus the built
Vue single-page app served from ``web/static`` (with SPA-fallback routing). The
factory pattern keeps the app importable and testable without launching a server.
"""

from __future__ import annotations

import logging
import re
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

from crab import __version__
from crab.web.errors import register_exception_handlers
from crab.web.progress import ProgressBoard
from crab.web.settings import Settings, get_settings
from crab.web.trackers import ExpiringTracker

if TYPE_CHECKING:
    from fastapi import FastAPI

    from crab.web.connections.manager import ConnectionManager

logger = logging.getLogger("crab.web")

# Version of the laptop<->browser API surface. Bump on breaking changes.
# Distinct from the CRAB package version.
API_SCHEMA_VERSION = 1


def _crab_version() -> str:
    return __version__


def create_app(
    settings: Settings | None = None,
    manager: ConnectionManager | None = None,
    *,
    include_unmounted_routers: bool = False,
) -> FastAPI:
    """Build and return the FastAPI app.

    Args:
        settings: optional override (tests inject a temp-dir Settings); defaults
            to the process-wide :func:`get_settings`.
        manager: optional pre-built ConnectionManager (tests inject one with a
            fake connector); otherwise one is created at startup.
        include_unmounted_routers: also include the routers this line leaves out
            (experiments, jobs, results). Only the API type generator sets it, so
            the generated schema keeps the shapes the dead code still imports.
    """
    from fastapi import APIRouter, FastAPI

    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        settings.ensure_dirs()
        from crab.web.store.library import migrate_default_library

        moved = migrate_default_library(settings)
        if moved:
            logger.info("Copied %d library entries into %s", moved, settings.experiments_dir)
        if getattr(app.state, "manager", None) is None:
            from crab.web.connections.manager import ConnectionManager

            app.state.manager = ConnectionManager()
        logger.info("CRAB web starting, data dir: %s", settings.data_dir)
        yield
        # A sync that runs when the app stops without a request in flight. A forced exit cancels
        # the request task instead, and its `finally` stops the child.
        from crab.web.umbrella_sync import stop_running

        await stop_running()
        await app.state.manager.close_all()
        logger.info("CRAB web shutting down")

    app = FastAPI(
        title="CRAB Web Dashboard",
        version=_crab_version(),
        lifespan=lifespan,
    )
    # Shared state for routes (settings drive the per-request stores).
    app.state.settings = settings
    app.state.manager = manager
    # In-memory async-submit tracker: submission_id -> status dict.
    # Not persisted: lost on a backend restart mid-submit (documented limitation).
    # Unpolled entries expire on their own (see `web/trackers.py`).
    app.state.submissions = ExpiringTracker()
    # Keeps a strong reference to each submission's background task so it can't
    # be garbage-collected mid-flight; discarded via its own done-callback.
    app.state.pending_submission_tasks = set()
    # In-memory async results-fetch tracker, same shape as
    # `submissions` above: fetch_id -> status dict, not persisted.
    app.state.result_fetches = ExpiringTracker()
    app.state.pending_result_fetch_tasks = set()
    # What each cluster's slow operation is doing now (connect, install, ...), read by the
    # progress route. In-memory, like the trackers above.
    app.state.progress = ProgressBoard()
    # Per-process API secret: the SPA receives it via a meta tag in the served
    # index.html and echoes it as X-Crab-Token. This app runs SSH commands, so
    # its localhost API must not be drivable by a hostile web page.
    app.state.api_token = secrets.token_urlsafe(32)
    register_exception_handlers(app)
    _install_api_guard(app)
    _install_asset_cache_headers(app)
    _install_security_headers(app)

    api = APIRouter(prefix="/api")

    @api.get("/health")
    async def health() -> dict:
        """Liveness + version handshake for the frontend."""
        return {
            "status": "ok",
            "crab_version": _crab_version(),
            "api_schema": API_SCHEMA_VERSION,
            # This branch always runs in SbatchMan mode (ADR-026).
            "sbatchman": True,
        }

    app.include_router(api)

    # This line only authors campaigns (ADR-026, ADR-045), so the Experiments, Jobs and
    # Results routers (experiments, jobs, jobs_submit, jobs_report, results) are not
    # mounted. Their modules, stores and tests stay in the tree so merges from `develop`
    # stay conflict-free. `include_unmounted_routers` includes them only for type
    # generation (`npm run gen:api`), never in the running app.
    from crab.web.api.bootstrap import router as bootstrap_router
    from crab.web.api.local import router as local_router
    from crab.web.api.progress import router as progress_router
    from crab.web.api.remotes import router as remotes_router
    from crab.web.api.sbatchman import router as sbatchman_router
    from crab.web.api.umbrella import router as umbrella_router
    from crab.web.api.wrappers import router as wrappers_router

    if include_unmounted_routers:
        # The SbatchMan line works on the local umbrella clone, never over SSH (ADR-048): the
        # Remotes, Connect, Install CRAB and bootstrap routes stay in the tree, unmounted.
        app.include_router(remotes_router)
        app.include_router(bootstrap_router)
    else:
        # The Wrappers page still polls the progress of its own calls here.
        app.include_router(progress_router)
    app.include_router(wrappers_router)
    app.include_router(umbrella_router)
    if include_unmounted_routers:
        from crab.web.api.experiments import router as experiments_router

        app.include_router(experiments_router)
        # The host catalog: the picker reads the Wrappers page's list now (ADR-048).
        app.include_router(local_router)
        from crab.web.api.jobs import router as jobs_router
        from crab.web.api.jobs_report import router as jobs_report_router
        from crab.web.api.jobs_submit import router as jobs_submit_router
        from crab.web.api.results import router as results_router

        app.include_router(jobs_submit_router)
        app.include_router(jobs_router)
        app.include_router(jobs_report_router)
        app.include_router(results_router)
        # The drafts library and the SSH write path (ADR-048): the editor opens and saves files in
        # the local umbrella clone through /api/umbrella instead.
        app.include_router(sbatchman_router)

    _mount_frontend(app, settings)
    return app


# Hosts a browser may legitimately use to reach this server. Anything else on
# /api/* is treated as DNS rebinding (attacker.com resolving to 127.0.0.1) and
# rejected before the token is even considered.
_LOCAL_HOSTNAMES = {"127.0.0.1", "localhost", "::1"}


# A Host/Origin authority is a name (or a bracketed IPv6 literal) plus an optional
# numeric port, and nothing else: no userinfo, no suffix after the bracket or port.
_AUTHORITY = re.compile(r"^(?:\[([0-9A-Fa-f:.]+)\]|([A-Za-z0-9.-]+))(?::([0-9]{1,5}))?$")


def _authority(value: str) -> tuple[str, int] | None:
    """Parse a Host header or the part of an Origin after ``://`` into
    ``(hostname, port)``, e.g. ``'[::1]:8899'`` -> ``('::1', 8899)``. An absent
    port is 80. Returns None when the value is not exactly a name plus an
    optional numeric port."""
    match = _AUTHORITY.fullmatch(value.strip())
    if match is None:
        return None
    name = match.group(1) or match.group(2)
    port = match.group(3)
    return name, int(port) if port is not None else 80


def _install_api_guard(app: FastAPI) -> None:
    """Reject every request whose Host is not this machine, and /api/* requests that lack
    the session token or come from a non-local origin. Static assets and the SPA shell need
    no token: the shell is how the browser obtains it, so it is the Host check that keeps a
    rebinding page from fetching it."""
    from fastapi import Request
    from fastapi.responses import JSONResponse

    def _deny(status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse(status_code=status, content={"code": code, "message": message})

    @app.middleware("http")
    async def api_guard(request: Request, call_next):  # type: ignore[no-untyped-def]
        host = _authority(request.headers.get("host", ""))
        if host is None or host[0] not in _LOCAL_HOSTNAMES:
            return _deny(403, "forbidden_host", "This dashboard only serves local requests.")

        if not request.url.path.startswith("/api"):
            return await call_next(request)

        origin = request.headers.get("origin")
        if origin is not None:
            origin_authority = _authority(origin.split("://", 1)[-1])
            # The Origin port is compared to the port the request itself arrived on
            # (its Host header), not to the configured one: a browser at
            # localhost:5173 (Vite dev proxy) sends Host and Origin on that port.
            if (
                origin_authority is None
                or origin_authority[0] not in _LOCAL_HOSTNAMES
                or origin_authority[1] != host[1]
            ):
                return _deny(403, "forbidden_origin", "Cross-site requests are not allowed.")

        token = request.headers.get("x-crab-token", "")
        # Compare bytes: str inputs raise TypeError on a non-ASCII token.
        if not secrets.compare_digest(token.encode(), app.state.api_token.encode()):
            return _deny(
                401,
                "auth_required",
                "Missing or wrong session token. Reload the dashboard tab to pick up "
                "the current session.",
            )
        return await call_next(request)


def _install_security_headers(app: FastAPI) -> None:
    """No framing of the dashboard by another site (clickjacking on Remove, Write, Install) and
    no content-type sniffing, on every response."""
    from fastapi import Request

    @app.middleware("http")
    async def security_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response


def _install_asset_cache_headers(app: FastAPI) -> None:
    """Cache `/assets/*` responses for a year: Vite content-hashes
    every filename under that directory, so a changed file is always a new
    URL: a long cache lifetime is safe, unlike the SPA shell (`index.html`),
    which names the current hashed bundle and must stay `no-cache`."""
    from fastapi import Request

    @app.middleware("http")
    async def asset_cache_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        response = await call_next(request)
        if request.url.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _mount_frontend(app: FastAPI, settings: Settings) -> None:
    """Serve the built SPA, or a helpful placeholder when it hasn't been built.

    Registered after the API router so ``/api/*`` always takes precedence.
    """
    from fastapi import Response
    from fastapi.responses import FileResponse, HTMLResponse

    from crab.web.errors import NotFoundError

    # An unmatched /api path is an API error, never the app page. Registered after
    # every router (so real routes win) and before the SPA catch-all, GET only: a
    # wrong method on a real route keeps FastAPI's 405. Kept out of the schema.
    @app.get("/api", include_in_schema=False)
    @app.get("/api/{rest:path}", include_in_schema=False)
    async def _unknown_api(rest: str = "") -> Response:
        raise NotFoundError("No such API route.")

    index = settings.static_dir / "index.html"

    if not index.is_file():
        # Dev convenience: the wheel ships built assets, but a source checkout
        # may not have run the Vite build yet. Fail gracefully, not with a 500.
        @app.get("/", response_class=HTMLResponse, include_in_schema=False)
        async def _placeholder() -> str:
            return (
                "<!doctype html><meta charset=utf-8>"
                "<title>CRAB Web</title>"
                "<body style='font-family:system-ui;max-width:40rem;margin:4rem auto'>"
                "<h1>CRAB Web backend is running</h1>"
                "<p>The frontend has not been built. From <code>src/crab/webui</code> run "
                "<code>npm install &amp;&amp; npm run build</code>, or use the Vite dev server "
                "(<code>npm run dev</code>) which proxies <code>/api</code> here.</p>"
                "<p>API health: <a href='/api/health'>/api/health</a></p>"
                "</body>"
            )

        logger.warning("Frontend not built (%s missing): serving placeholder.", index)
        return

    from fastapi.staticfiles import StaticFiles

    # Hashed build assets (Vite emits an immutable assets/ dir).
    assets = settings.static_dir / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=assets), name="assets")

    # The SPA shell must never be cached: it names the current (hashed) asset
    # bundles, so a stale index.html would load an old frontend even after a
    # rebuild. The hashed assets themselves are immutable and cache freely.
    _index_headers = {"Cache-Control": "no-cache"}

    def _shell() -> HTMLResponse:
        """index.html with the session token injected as a meta tag: the SPA
        reads it and sends X-Crab-Token on every API call (see api_guard)."""
        html = index.read_text(encoding="utf-8")
        # This branch always runs in SbatchMan mode (ADR-026); inject it next to the
        # token so the SPA can gate its nav/route before making any API call.
        meta = (
            f'<meta name="crab-token" content="{app.state.api_token}">'
            '<meta name="crab-sbatchman" content="true">'
        )
        html = html.replace("</head>", f"{meta}</head>", 1)
        return HTMLResponse(html, headers=_index_headers)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str) -> Response:
        """Serve a real static file if present, else fall back to the token-
        injected index.html so client-side routes (deep links / reloads) work."""
        candidate = (settings.static_dir / full_path).resolve()
        # Path-traversal guard: never serve outside static_dir.
        if full_path and settings.static_dir in candidate.parents and candidate.is_file():
            return FileResponse(candidate)
        return _shell()
