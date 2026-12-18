"""Experiment-level `layout` replaces the job's placement and re-splits its nodes; default split."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock

from crab.core.experiment.runner import ExperimentRunner
from settings_fixtures import LOCAL_DIRECT

NODES = [f"n{i}" for i in range(8)]


def _wrapper(tmp_path: Path) -> str:
    wrapper = tmp_path / "w.py"
    wrapper.write_text(
        "from crab.wrappers.base import base\n\n"
        "class app(base):\n"
        "    metadata = [{'name': 'v', 'unit': 'x', 'conv': True}]\n\n"
        "    def run_app(self):\n"
        "        return 'true'\n"
    )
    return str(wrapper)


def _run(
    tmp_path: Path,
    apps_spec: list[dict],
    global_opts: dict,
    local: dict | None = None,
    nodes: list[str] | None = None,
) -> tuple[list[list[str]], dict]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    wrapper = _wrapper(tmp_path)
    apps = {str(i): {"path": wrapper, "collect": False, **spec} for i, spec in enumerate(apps_spec)}
    config = {"apps": apps}
    if local is not None:
        config["local_options"] = local
    job_dir = tmp_path / "system" / "job"
    job_dir.mkdir(parents=True, exist_ok=True)
    (job_dir / "crab_run.json").write_text(
        json.dumps({"nodes": nodes if nodes is not None else NODES, "launches": {}})
    )
    runner = ExperimentRunner(
        exp_name="exp",
        config=config,
        global_options=global_opts,
        node_list=list(nodes if nodes is not None else NODES),
        output_dir=str(job_dir),
        logger=MagicMock(),
        settings=LOCAL_DIRECT,
    )
    runner.setup()
    data = json.loads((job_dir / "crab_run.json").read_text())
    return [app.node_list for app in runner.apps], data["allocations"]["exp"]


def test_experiment_layout_linear_replaces_the_global_layout(tmp_path: Path) -> None:
    local = {"layout": {"groups": {"A": {"share": 25}, "B": {"share": 75}}}}
    global_opts = {
        "numnodes": "4",
        "layout": {"groups": {"G": {"nodes": 4}}},
    }
    apps = [{"on": ["A"]}, {"on": ["B"]}]
    nodes, record = _run(tmp_path, apps, global_opts, local, nodes=["n0", "n1", "n2", "n3"])
    assert nodes == [["n0"], ["n1", "n2", "n3"]]
    assert record["mode"] == "linear"


def test_experiment_layout_interleaved_uses_stride(tmp_path: Path) -> None:
    local = {
        "layout": {
            "groups": {"A": {"share": 50}, "B": {"share": 50}},
            "order": "interleaved",
            "stride": 2,
        }
    }
    apps = [{"on": ["A"]}, {"on": ["B"]}]
    nodes, record = _run(tmp_path, apps, {"numnodes": "8"}, local)
    assert nodes == [["n0", "n1", "n4", "n5"], ["n2", "n3", "n6", "n7"]]
    assert record["mode"] == "interleaved"
    assert "seed" not in record


def test_experiment_layout_random_is_reproducible_from_the_recorded_seed(tmp_path: Path) -> None:
    local = {
        "layout": {
            "groups": {"A": {"share": 50}, "B": {"share": 50}},
            "order": "random",
            "seed": 42,
        }
    }
    apps = [{"on": ["A"]}, {"on": ["B"]}]
    first, record = _run(tmp_path / "one", apps, {"numnodes": "8"}, local)
    second, record2 = _run(tmp_path / "two", apps, {"numnodes": "8"}, local)
    assert first == second
    assert record["mode"] == "random"
    assert record["seed"] == 42
    assert record2 == record
    assert sorted(first[0] + first[1]) == NODES


def test_job_level_layout_records_its_order_and_seed(tmp_path: Path) -> None:
    global_opts = {
        "numnodes": "4",
        "layout": {
            "groups": {"A": {"share": 50}, "B": {"share": 50}},
            "order": "random",
            "seed": 42,
        },
    }
    apps = [{"on": ["A"]}, {"on": ["B"]}]
    nodes, record = _run(tmp_path, apps, global_opts, nodes=["n0", "n1", "n2", "n3"])
    assert record["mode"] == "random"
    assert record["seed"] == 42
    assert sorted(nodes[0] + nodes[1]) == ["n0", "n1", "n2", "n3"]


def test_default_with_no_layout_gives_each_chain_head_an_even_linear_block(tmp_path: Path) -> None:
    apps = [{}, {"start": "s0"}, {}]
    nodes, record = _run(tmp_path, apps, {"numnodes": "4"}, nodes=["n0", "n1", "n2", "n3"])
    assert nodes == [["n0", "n1"], ["n0", "n1"], ["n2", "n3"]]
    assert record["mode"] == "linear"
    assert "seed" not in record
