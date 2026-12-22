"""examples/nplb/final/*.json: the final 4-node NPLB tests, one file per network state.

The placement checks use CRAB's own layout resolver and `place_experiment` with the lab preset, so
they show the nodes, GPUs, NIC ports and cores a job would get. Nothing here starts a process.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from crab.cli.presets import resolve_presets
from crab.cli.validate import check_config_problems
from crab.core.allocation.layout import group_counts, parse_layout, resolve
from crab.core.execution.placement import place_experiment
from crab.core.execution.settings import ExecutionSettings, from_preset

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"
PRESET_FILE = NPLB / "presets" / "nplb_h100_gpu.json"

_spec = importlib.util.spec_from_file_location("make_final", NPLB / "make_final.py")
assert _spec is not None and _spec.loader is not None
make_final = importlib.util.module_from_spec(_spec)
sys.modules["make_final"] = make_final
_spec.loader.exec_module(make_final)

FILES = sorted((NPLB / "final").glob("sr-*.json"))
CHECK_FILE = NPLB / "final" / "check.json"
VICTIM_PORTS = tuple(f"mlx5_{n}:1" for n in (0, 2, 4, 8, 10, 12, 14, 16))
LAB = ["node110", "node111", "node114", "node116"]


def load(path: Path) -> dict[str, Any]:
    config: dict[str, Any] = json.loads(path.read_text())
    return config


@pytest.fixture(scope="module")
def settings() -> ExecutionSettings:
    resolved = resolve_presets([], [(PRESET_FILE, json.loads(PRESET_FILE.read_text()))])
    return from_preset(resolved["nplb_h100_gpu"], "nplb_h100_gpu")


def test_there_is_one_file_per_network_state() -> None:
    expected = {
        f"sr-{sr}_ar-{ar}_nplb-{nplb}"
        for sr in ("on", "off")
        for ar in ("on", "off")
        for nplb in ("on", "off")
    }
    assert {path.stem for path in FILES} == expected


def test_the_files_are_the_generator_output(tmp_path: Path) -> None:
    assert make_final.main(["--out", str(tmp_path)]) == 0
    assert {p.name: p.read_text() for p in tmp_path.iterdir()} == {
        p.name: p.read_text() for p in [*FILES, CHECK_FILE]
    }


def test_the_files_differ_only_in_the_name_which_names_the_results_folder() -> None:
    bodies = []
    for path in FILES:
        config = load(path)
        assert config["global_options"].pop("name") == path.stem
        bodies.append(config)
    assert all(body == bodies[0] for body in bodies)


@pytest.mark.parametrize("path", [*FILES, CHECK_FILE], ids=lambda path: path.stem)
def test_a_file_names_no_cluster_and_validates_without_warnings(
    path: Path, settings: ExecutionSettings
) -> None:
    text = path.read_text()
    for forbidden in ("node1", "mlx5", "h100", "partition", "sbatch", '"hosts"', '"cpus"'):
        assert forbidden not in text, forbidden
    errors, warnings = check_config_problems(load(path), settings)
    assert (errors, warnings) == ([], [])


def test_every_victim_runs_alone_then_steady_then_bursty_over_four_sizes() -> None:
    experiments = load(FILES[0])["experiments"]
    assert [name.split("_", 1)[1] for name in experiments] == [
        f"{victim}_{condition}"
        for victim in ("perm", "a2a", "ag", "ar")
        for condition in ("alone", "steady", "bursty")
    ]
    for name, body in experiments.items():
        runs = 5 if "_perm_" in name else 3
        assert body["local_options"] == {"minruns": runs, "maxruns": runs}, name
        apps = list(body["apps"].values())
        victims = [app for app in apps if app["collect"]]
        sizes = [app["args"].split()[1] for app in victims]
        assert sizes == ["65536", "1048576", "16777216", "67108864"], name
        assert [app["start"] for app in victims][1:] == ["s0", "s1", "s2"], name
        aggressors = [app for app in apps if not app["collect"]]
        assert len(aggressors) == (0 if name.endswith("_alone") else 1), name
        assert victims[0]["start"] == ("3" if aggressors else "0"), name
        for app in aggressors:
            assert (app["start"], app["end"], app["on"]) == ("0", "f", ["aggressor"]), name
            assert "-endl" in app["args"], name
            assert ("-blength 10ms -bpause 10ms" in app["args"]) is name.endswith("_bursty"), name


@pytest.mark.parametrize(
    ("nodes", "victim", "aggressor"),
    [
        (LAB, ["node110", "node114"], ["node111", "node116"]),
        (
            ["node110", "node114", "node116", "node117"],
            ["node110", "node116"],
            ["node114", "node117"],
        ),
        (["w1", "w2", "w3", "w4"], ["w1", "w3"], ["w2", "w4"]),
    ],
)
def test_the_victim_gets_the_first_and_third_node_of_any_four(
    nodes: list[str], victim: list[str], aggressor: list[str]
) -> None:
    layout = parse_layout(load(FILES[0])["global_options"]["layout"], "global_options")
    resolution = resolve(layout, group_counts(layout, None), nodes, None)
    assert resolution.met, resolution.reasons
    assert resolution.groups == {"victim": victim, "aggressor": aggressor}


def test_every_app_uses_all_gpus_and_the_nearest_port_of_each(settings: ExecutionSettings) -> None:
    config = load(FILES[0])
    options = config["global_options"]
    hosts = {"victim": [LAB[0], LAB[2]], "aggressor": [LAB[1], LAB[3]]}
    for name, body in config["experiments"].items():
        apps = body["apps"]
        nodes = [hosts[app.get("on", ["victim"])[0]] for app in apps.values()]
        placed = place_experiment(
            name, list(apps), list(apps.values()), nodes, {}, options, settings, LAB, options
        )
        for index in range(len(apps)):
            assert placed.gpus[index] == tuple(range(8)), (name, index)
            assert placed.nics[index] == VICTIM_PORTS, (name, index)
            assert placed.envs[index]["UCX_MAX_RNDV_RAILS"] == "1", (name, index)
        assert placed.cpu_lists[0] == (0, 1, 2, 3, 40, 41, 42, 43), name


def test_the_check_run_covers_every_program_flag_and_node_of_the_final_tests() -> None:
    final, check = (load(path)["experiments"] for path in (FILES[0], CHECK_FILE))
    assert [name.split("_", 1)[1] for name in check] == [
        "perm-others_alone",
        *(name.split("_", 1)[1] for name in final),
    ]
    assert next(iter(check.values()))["apps"]["0"]["on"] == ["aggressor"]

    def flags(experiments: dict[str, Any]) -> set[tuple[str, ...]]:
        return {
            (app["path"], *(word for word in app["args"].split() if word.startswith("-")))
            for body in experiments.values()
            for app in body["apps"].values()
        }

    assert flags(check) == flags(final)
    for body in check.values():
        assert body["local_options"] == {"minruns": 1, "maxruns": 1}
