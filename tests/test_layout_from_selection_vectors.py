"""The layouts the dashboard writes from a node selection are layouts the engine honours.

`tests/fixtures/layout_from_selection.json` is read by the frontend too
(`webui/tests/unit/layoutFromSelection.spec.ts`), which proves the TypeScript library writes
exactly these layouts. Here the engine parses each one and resolves it on the selected hosts:
every case must come out `met`, and a label, within or pin group must get exactly the hosts
of its set.
"""

import json
from pathlib import Path
from typing import Any

import pytest

from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.layout import group_counts, parse_layout, resolve
from crab.core.allocation.topology import TopologyFacts

_ROOT = Path(__file__).resolve().parent.parent
_VECTORS = _ROOT / "tests" / "fixtures" / "layout_from_selection.json"
_FABRICS = _ROOT / "src" / "crab" / "webui" / "tests" / "fixtures" / "fabric"
_CASES: list[dict[str, Any]] = json.loads(_VECTORS.read_text())["cases"]


def _facts(fabric_name: str) -> TopologyFacts:
    """Each host's chain: its leaf group, then the parents up to the root (as scontrol gives)."""
    fabric = json.loads((_FABRICS / f"{fabric_name}.json").read_text())["fabric"]
    by_id = {group["id"]: group for group in fabric["groups"]}
    chains: dict[str, tuple[str, ...]] = {}
    for group in fabric["groups"]:
        if group["level"] != 0:
            continue
        chain: list[str] = []
        current: dict[str, Any] | None = group
        while current is not None:
            chain.append(current["id"])
            current = by_id.get(current["parent"]) if current["parent"] else None
        for host in expand_hostlist(group["hosts"]):
            chains[host] = tuple(chain)
    return TopologyFacts(chains)


def test_vectors_cover_every_form_and_both_fabrics() -> None:
    assert len(_CASES) >= 10
    assert {case["fabric"] for case in _CASES} == {"cells23", "lab4"}
    forms = {item["form"] for case in _CASES for item in case["sets"]}
    assert forms == {"leaf", "within", "pin", "count"}
    assert any("switches" in case["layout"] for case in _CASES)


@pytest.mark.parametrize("case", _CASES, ids=[case["name"] for case in _CASES])
def test_engine_meets_the_layout_on_the_selected_hosts(case: dict[str, Any]) -> None:
    layout = parse_layout(case["layout"], "global_options")
    facts = _facts(case["fabric"])
    selected = {item["name"]: expand_hostlist(item["hostlist"]) for item in case["sets"]}
    candidates = [host for item in case["sets"] for host in selected[item["name"]]]
    assert len(candidates) == len(set(candidates)), "the sets of a case must not overlap"
    assert list(layout.groups) == [item["name"] for item in case["sets"]]

    resolution = resolve(layout, group_counts(layout, None), candidates, facts)

    assert resolution.reasons == []
    assert resolution.met is True
    for item in case["sets"]:
        got = resolution.groups[item["name"]]
        assert len(got) == len(selected[item["name"]])
        if item["form"] != "count":
            assert sorted(got) == sorted(selected[item["name"]])
