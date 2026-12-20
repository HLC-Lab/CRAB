"""Typed request and answer of ``POST /api/remotes/{name}/layout-preview``.

The answer mirrors what ``crab validate -p <preset> --json`` prints
(``crab.cli.validate.handle_validate``) plus ``checked_at``, the time the backend got the answer
(ISO 8601, UTC). ``LayoutPick`` mirrors ``LayoutPick.preview_json`` in
``crab.core.allocation.pick``.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class LayoutPreviewRequest(BaseModel):
    """The draft benchmark config to check: the JSON object the author is composing."""

    config: dict[str, Any]


class LayoutPickGroup(BaseModel):
    """One layout group's picked hosts: `hosts` is a compressed hostlist, `count` its size,
    `leaves` and `above` the distinct switches (leaf level, next level up) the hosts sit under."""

    name: str
    hosts: str
    count: int
    leaves: list[str] = Field(default_factory=list)
    above: list[str] = Field(default_factory=list)


class LayoutPick(BaseModel):
    """The hosts a run would get for the draft's layout, or why it cannot get them.

    `met` is false when the layout's switch labels or `within` cannot be satisfied: `reasons`
    says why and `groups` is the best placement found. `unavailable` is set when the cluster's
    nodes or switches could not be read. `facts` says where the switch facts came from ("slurm"
    or "preset"). `all_idle` is true only for a met pick whose hosts are all idle; `busy` maps
    the picked hosts that are not idle to their states. `expected_start` is Slurm's estimate
    (ISO 8601 with the cluster's UTC offset) for a pick that waits, or null.
    """

    met: bool
    unavailable: str | None = None
    reasons: list[str] = Field(default_factory=list)
    facts: str | None = None
    all_idle: bool = False
    busy: dict[str, str] = Field(default_factory=dict)
    expected_start: str | None = None
    groups: list[LayoutPickGroup] = Field(default_factory=list)


class LayoutPreviewAnswer(BaseModel):
    """What `crab validate` says about the draft on the connected cluster.

    `ok` is false when `errors` is not empty (the config would not run). `layout_pick` is null
    without a preset, for a layout that needs no pick, or when the config has errors.
    """

    ok: bool
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    layout_pick: LayoutPick | None = None
    checked_at: str
