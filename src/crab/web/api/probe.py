"""``/api/remotes/{name}/probe``: which hardware kinds of a cluster were measured, and the jobs
that measure the others (``crab probe --missing`` and ``--submit``, ADR-054)."""

from __future__ import annotations

import re
from typing import Any, TypeVar

from fastapi import APIRouter, Request
from pydantic import BaseModel, ValidationError

from crab.cli.progress import stage
from crab.web.api.remotes import _live_transport, _run_verb, _store
from crab.web.errors import ContractError, InputError
from crab.web.models.probe import ProbeKindsAnswer, ProbeSubmitAnswer, ProbeSubmitRequest
from crab.web.progress import watching
from crab.web.store.profiles import Profile

router = APIRouter(prefix="/api/remotes", tags=["probe"])

PROBE_KINDS_TIMEOUT_S = 60.0
PROBE_SUBMIT_TIMEOUT_S = 120.0
_KIND_ID = re.compile(r"[0-9a-f]{8}")

_Model = TypeVar("_Model", bound=BaseModel)


async def _ask(
    name: str,
    request: Request,
    profile: Profile,
    args: list[str],
    timeout: float,
    title: str,
    model: type[_Model],
) -> _Model:
    """Run `crab probe …` on the connected cluster and validate its answer."""
    transport = _live_transport(name, request)
    with (
        watching(request, name),
        stage("probe", title, f"`crab {' '.join(args)}` on the cluster", timeout),
    ):
        payload: dict[str, Any] = await _run_verb(transport, profile, "probe", args, timeout)
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise ContractError(
            "The cluster's `crab probe` answer does not have the expected shape.",
            detail=str(exc)[:500],
        ) from exc


@router.get("/{name}/probe", response_model=ProbeKindsAnswer)
async def remote_probe_kinds(name: str, request: Request) -> ProbeKindsAnswer:
    """`crab probe --missing --json`: the cluster's hardware kinds and which were measured."""
    profile = _store(request).get(name)
    args = ["probe", "--missing", "--json"]
    if profile.preset:
        args += ["--preset", profile.preset]
    return await _ask(
        name,
        request,
        profile,
        args,
        PROBE_KINDS_TIMEOUT_S,
        "Listing the hardware kinds",
        ProbeKindsAnswer,
    )


@router.post("/{name}/probe", response_model=ProbeSubmitAnswer)
async def remote_probe_submit(
    name: str, body: ProbeSubmitRequest, request: Request
) -> ProbeSubmitAnswer:
    """`crab probe --submit --json`: one job of 1 node for 2 minutes per kind.

    It spends node time, so it needs `confirm: true`; `dry_run` submits nothing and returns the
    scripts, to show what a confirm would do.
    """
    profile = _store(request).get(name)
    if not body.dry_run and not body.confirm:
        raise InputError("Submitting probe jobs needs a confirmation.")
    if not profile.preset:
        raise InputError("This cluster has no preset: choose one in its settings first.")
    if any(not _KIND_ID.fullmatch(kind) for kind in body.kinds or []):
        raise InputError("A kind id is eight hex digits.")
    args = ["probe", "--submit", "--json", "--preset", profile.preset]
    for kind in body.kinds or []:
        args += ["--kind", kind]
    if body.dry_run:
        args.append("--dry-run")
    return await _ask(
        name,
        request,
        profile,
        args,
        PROBE_SUBMIT_TIMEOUT_S,
        "Submitting the probe jobs",
        ProbeSubmitAnswer,
    )
