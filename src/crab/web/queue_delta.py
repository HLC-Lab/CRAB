"""Answer a queue poll with only what changed since the answer the browser already has.

A busy machine's queue is several megabytes of JSON, and from one poll to the next almost all of
it is the same. The browser names the revision it holds (``since``); the answer then lists the new
and changed jobs and the ids that left. ``elapsed`` and ``left`` move on every poll for every
running job, so they do not count as a change: the browser advances them itself from the answer's
``generated_at``.
"""

from __future__ import annotations

import secrets
from collections import OrderedDict
from collections.abc import Hashable
from typing import Any

_LISTS = ("running", "pending")
_MOVING = ("elapsed", "left")
# Revisions kept per queue: two tabs polling the same remote hold at most the last two.
_KEPT = 3
# Queues (remote and options) remembered at once.
_QUEUES = 8

_Jobs = dict[str, dict[str, dict[str, Any]]]


def _steady(payload: dict[str, Any]) -> _Jobs:
    """Each list as {id: job without the fields that only move with time}."""
    return {
        name: {
            job["id"]: {k: v for k, v in job.items() if k not in _MOVING}
            for job in payload.get(name) or []
        }
        for name in _LISTS
    }


class QueueSnapshots:
    """The last answers of each queue, by revision. Lives on the app, in memory only."""

    def __init__(self) -> None:
        # Part of every revision, so a restarted backend never matches what a browser holds.
        self._run = secrets.token_hex(4)
        self._count = 0
        self._queues: OrderedDict[Hashable, OrderedDict[str, _Jobs]] = OrderedDict()

    def answer(self, key: Hashable, payload: dict[str, Any], since: str | None) -> dict[str, Any]:
        """`payload` with its revision ``rev``; against a known `since`, only the differences.

        A differential answer has ``base`` (= `since`), ``running`` and ``pending`` with the new
        and changed jobs, and ``gone`` with the ids of each list that are no longer there. A
        payload that is not an available queue with job ids is returned as it is.
        """
        try:
            jobs = _steady(payload)
        except (KeyError, TypeError):
            return payload  # not the shape of a queue: the model will refuse it
        if payload.get("available") is False:
            return payload
        kept = self._queues.setdefault(key, OrderedDict())
        self._queues.move_to_end(key)
        while len(self._queues) > _QUEUES:
            self._queues.popitem(last=False)
        last = next(reversed(kept), None)
        if last is not None and kept[last] == jobs:
            rev = last
        else:
            self._count += 1
            rev = f"{self._run}-{self._count}"
            kept[rev] = jobs
            while len(kept) > _KEPT:
                kept.popitem(last=False)
        base = kept.get(since) if since else None
        if base is None:
            return {**payload, "rev": rev}
        out = {**payload, "rev": rev, "base": since}
        for name in _LISTS:
            before, now = base[name], jobs[name]
            out[name] = [job for job in payload[name] if before.get(job["id"]) != now[job["id"]]]
        out["gone"] = {name: [i for i in base[name] if i not in jobs[name]] for name in _LISTS}
        return out
