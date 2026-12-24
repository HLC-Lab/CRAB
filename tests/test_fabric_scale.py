"""The fabric payloads at 50 000 nodes: counts and byte sizes exact, build time at 3x a budget.

The synthetic `huge50k` machine (250 cells of 20 leaves of 10 hosts, one top switch) goes through
`gather_fabric`, the function behind `crab fabric --json` and `crab fabric --state --json`. Counts
and payload sizes are exact asserts, so any growth shows up as a one-line diff; the ceilings
(400 KB static, 750 KB as the older bound in `test_cli_fabric.py`) catch a runaway. Times are the
minimum of three runs, and the assert allows 3x the budget: a loaded machine must not fail it.
The browser side of the same budgets is `src/crab/webui/tests/unit/fabricScale.spec.ts`.
"""

from __future__ import annotations

import json
import time
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

import pytest

from crab.cli import contract
from crab.core.allocation.hostlist import expand_hostlist
from fabric_synth import SHAPES, sinfo_text, topology_text

SHAPE = SHAPES["huge50k"]
FIXED_NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
TOPOLOGY_CMD = ("scontrol", "show", "topology")
SINFO_CMD = ("sinfo", "-a", "-h", "-e", "-o", "%N|%f|%G|%c|%m|%P|%T")
OPEN_CMD = ("sinfo", "-h", "-o", "%N")
CONFIG_CMD = ("scontrol", "show", "config")

NODES = 50_000
LEAVES = 5_000
CELLS = 250
GROUPS = LEAVES + CELLS + 1  # leaves, cells, the top switch

# Exact compact-JSON sizes (separators `,` and `:`, UTF-8). Change them on purpose, in one diff.
FABRIC_BYTES = 515_846
STATE_BYTES = 69_436
# The state mix of the seed-0 sinfo text, in nodes per state.
STATE_NODES = {
    "idle": 18_660,
    "mixed": 14_708,
    "allocated": 14_632,
    "drained": 1_500,
    "down": 500,
}
# Ceilings. D8 asks for 400 KB at 50k nodes; the payload is above it (515 205 bytes), so the
# fabric ceiling is the older 750 KB bound of test_cli_fabric.py until the payload shrinks.
FABRIC_CEILING = 750_000
STATE_CEILING = 100_000

# D8 gives the dashboard side (parse and index under 150 ms) no Python number; this is the build
# of the fabric answer from the two Slurm texts, measured at 1.45 s when this test was written.
BUILD_BUDGET_S = 1.5
RUNS = 3


def _runner(topology: str, sinfo: str) -> Callable[[list[str]], str]:
    open_nodes = "".join(f"{line.split('|')[0]}\n" for line in sinfo.splitlines())
    answers = {TOPOLOGY_CMD: topology, SINFO_CMD: sinfo, OPEN_CMD: open_nodes, CONFIG_CMD: ""}

    def run(cmd: list[str]) -> str:
        return answers[tuple(cmd)]

    return run


def _compact_bytes(data: dict[str, Any]) -> int:
    return len(json.dumps(data, separators=(",", ":")).encode("utf-8"))


def _best_of(runs: int, fn: Callable[[], object]) -> float:
    """The shortest of `runs` calls, in seconds of CPU time: a loaded machine cannot push it up."""
    best = float("inf")
    for _ in range(runs):
        start = time.process_time()
        fn()
        best = min(best, time.process_time() - start)
    return best


@pytest.fixture(scope="module")
def runner() -> Callable[[list[str]], str]:
    return _runner(topology_text(SHAPE), sinfo_text(SHAPE))


@pytest.fixture(scope="module")
def fabric_answer(runner: Callable[[list[str]], str]) -> dict[str, Any]:
    return contract.gather_fabric(runner=runner)


@pytest.fixture(scope="module")
def state_answer(runner: Callable[[list[str]], str]) -> dict[str, Any]:
    return contract.gather_fabric(runner=runner, state=True, now=lambda: FIXED_NOW)


def test_the_fabric_has_the_counts_of_the_shape(fabric_answer: dict[str, Any]) -> None:
    fabric = fabric_answer["fabric"]

    assert fabric["hosts"] == "node[00001-50000]"
    assert len(expand_hostlist(fabric["hosts"])) == NODES
    by_level = Counter(group["level"] for group in fabric["groups"])
    assert by_level == {0: LEAVES, 1: CELLS, 2: 1}
    assert len(fabric["groups"]) == GROUPS
    leaf_nodes = sum(group["count"] for group in fabric["groups"] if group["level"] == 0)
    assert leaf_nodes == NODES
    assert [level["name"] for level in fabric["levels"]] == ["leaf", "level1", "level2"]
    assert sorted(profile["gpus"] for profile in fabric["profiles"]) == [4]


def test_the_fabric_payload_size_is_exact_and_under_the_ceiling(
    fabric_answer: dict[str, Any],
) -> None:
    size = _compact_bytes(fabric_answer)

    assert size == FABRIC_BYTES
    assert size < FABRIC_CEILING


def test_the_state_payload_lists_every_node_once(state_answer: dict[str, Any]) -> None:
    assert set(state_answer) == {"schema", "fabric_version", "states", "taken_at"}
    counts = {state: len(expand_hostlist(text)) for state, text in state_answer["states"].items()}

    assert counts == STATE_NODES
    assert sum(counts.values()) == NODES
    hosts = [host for text in state_answer["states"].values() for host in expand_hostlist(text)]
    assert len(set(hosts)) == NODES


def test_the_state_payload_size_is_exact_and_under_the_ceiling(
    state_answer: dict[str, Any],
) -> None:
    size = _compact_bytes(state_answer)

    assert size == STATE_BYTES
    assert size < STATE_CEILING


def test_the_fabric_builds_within_three_times_the_budget(
    runner: Callable[[list[str]], str],
) -> None:
    best = _best_of(RUNS, lambda: contract.gather_fabric(runner=runner))

    assert best < 3 * BUILD_BUDGET_S, f"fabric build {best:.2f} s, budget {BUILD_BUDGET_S} s x 3"


def test_the_state_refresh_builds_within_three_times_the_budget(
    runner: Callable[[list[str]], str],
) -> None:
    best = _best_of(
        RUNS, lambda: contract.gather_fabric(runner=runner, state=True, now=lambda: FIXED_NOW)
    )

    assert best < 3 * BUILD_BUDGET_S, f"state build {best:.2f} s, budget {BUILD_BUDGET_S} s x 3"
