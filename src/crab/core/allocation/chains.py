"""Which chained apps run on another app's nodes (ADR-032).

An app with start "sN" waits for app N (its position in the runner's app order). It runs on the
nodes of the app it waits for, transitively, in every case.
"""

from __future__ import annotations


def resolve_chains(starts: list[str]) -> dict[int, int]:
    """Map each app that reuses nodes to the chain head whose nodes it runs on.

    Args:
        starts: each app's `start` value, in runner order ("0", "5.0", "s2", ...).

    Raises:
        ValueError: if "sN" names no other app, starts form a cycle, or two apps would reuse the
            same app's nodes (they would run at the same time on them).
    """

    def predecessor(i: int) -> int | None:
        start = str(starts[i])
        if not start.startswith("s"):
            return None
        target = start[1:]
        if not target.isdigit() or int(target) >= len(starts):
            raise ValueError(
                f"app {i}: start {start!r} names no app (apps are 0..{len(starts) - 1})"
            )
        return int(target)

    resolved: dict[int, int] = {}

    def resolve(i: int, path: list[int]) -> int:
        if i in resolved:
            return resolved[i]
        if i in path:
            loop = " -> ".join(f"app {a}" for a in [*path[path.index(i) :], i])
            raise ValueError(f"start values form a cycle: {loop}")
        before = predecessor(i)
        resolved[i] = i if before is None else resolve(before, [*path, i])
        return resolved[i]

    reuse: dict[int, int] = {}
    reused_by: dict[int, int] = {}
    for i in range(len(starts)):
        head = resolve(i, [])
        if head == i:
            continue
        reuse[i] = head
        before = predecessor(i)
        if before in reused_by:
            raise ValueError(
                f"apps {reused_by[before]} and {i} both start after app {before} and would run "
                "at the same time on its nodes; give one of them a different start"
            )
        reused_by[before] = i
    return reuse
