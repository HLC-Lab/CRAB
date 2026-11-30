"""``GET /api/remotes/{name}/progress`` on the SbatchMan line, where the Remotes router is not mounted.

The Wrappers page watches the slow steps of its own calls (list, status, pull) on the board under
the target name, `local` here, and the frontend polls this route for them. The handler is the
Remotes router's own; only this one route is mounted (ADR-048). With the Remotes router included
(type generation, or a merge from `develop`) the route comes from there and this router is left out.
"""

from __future__ import annotations

from fastapi import APIRouter

from crab.web.api.remotes import ProgressResponse, remote_progress

router = APIRouter(prefix="/api/remotes", tags=["remotes"])
router.add_api_route(
    "/{name}/progress", remote_progress, methods=["GET"], response_model=ProgressResponse
)
