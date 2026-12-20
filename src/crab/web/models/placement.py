"""Where a finished job's nodes landed: the job's `layout` record, as the job detail serves it.

The engine writes the record under the top-level `layout` key of the job folder's `crab_run.json`
(`core/engine.py`, `_layout_record`): `{"requested", "groups", "met", "reasons", "achieved",
"facts", "seed"?}`. `requested` is the config's `layout` block, `groups` maps a group name to its
hosts and `achieved.groups` maps it to `{host, switch, above}` entries (leaf switch and the switch
one level above it, null without switch facts). `placement_from_record` turns that into the typed
`JobPlacement`, or None when the record is missing or does not have that shape: the placement is a
read-only extra, so a bad file never fails the job page.
"""

from __future__ import annotations

import logging
from typing import Any

from pydantic import BaseModel, ValidationError

logger = logging.getLogger(__name__)


class RequestedGroup(BaseModel):
    """What the config asked for one group: a node count or a share, and any placement rule."""

    nodes: int | None = None
    share: float | None = None
    switch: str | None = None
    within: str | None = None
    hosts: list[str] | None = None


class PlacedHost(BaseModel):
    """One host a group got, with its leaf switch and the switch one level above (null: no facts)."""

    host: str
    switch: str | None = None
    above: str | None = None


class PlacementGroup(BaseModel):
    """A layout group: the request next to the hosts it got."""

    name: str
    requested: RequestedGroup
    hosts: list[PlacedHost]


class JobPlacement(BaseModel):
    """The layout record of a job. `facts` names where the switch facts came from (`slurm` or
    `preset`), null when there were none; `seed` is set for a random order."""

    met: bool
    reasons: list[str]
    facts: str | None = None
    seed: int | None = None
    groups: list[PlacementGroup]


def _as_dict(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def placement_from_record(record: Any) -> JobPlacement | None:
    """The placement a `layout` record describes, or None when it is not one (logged)."""
    try:
        return _placement(record)
    except (ValidationError, TypeError, ValueError, KeyError) as error:
        logger.warning("ignoring a malformed layout record: %s", error)
        return None


def _placement(record: Any) -> JobPlacement | None:
    data = _as_dict(record)
    if data is None:
        logger.warning("ignoring a layout record that is not an object")
        return None
    placed = _as_dict(data.get("groups"))
    if placed is None:
        logger.warning("ignoring a layout record without its placed groups")
        return None
    requested = _as_dict(data.get("requested")) or {}
    requested_groups = _as_dict(requested.get("groups")) or {}
    achieved = (_as_dict(data.get("achieved")) or {}).get("groups")
    achieved_groups = _as_dict(achieved) or {}

    names = list(requested_groups) + [name for name in placed if name not in requested_groups]
    groups: list[PlacementGroup] = []
    for name in names:
        entries = achieved_groups.get(name)
        if isinstance(entries, list):
            hosts = [PlacedHost.model_validate(entry) for entry in entries]
        else:
            hosts = [PlacedHost(host=str(host)) for host in placed.get(name, [])]
        group_request = _as_dict(requested_groups.get(name)) or {}
        groups.append(
            PlacementGroup(
                name=str(name),
                requested=RequestedGroup.model_validate(group_request),
                hosts=hosts,
            )
        )
    reasons = data.get("reasons") or []
    if not isinstance(reasons, list):
        raise TypeError("reasons is not a list")
    return JobPlacement(
        met=bool(data["met"]),
        reasons=[str(reason) for reason in reasons],
        facts=data.get("facts"),
        seed=data.get("seed"),
        groups=groups,
    )
