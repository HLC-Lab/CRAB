"""examples/nplb/nplb-3node.json: the portable 3-node NPLB test file and its generator.

The file must run with any preset that supplies the topology and switch facts, so it names no host,
device or scheduler. `check_config_problems` is the API `crab validate` uses for the schema and
placement checks; the Slurm node pick and wrapper path checks need a cluster and are not run here.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from crab.cli.presets import resolve_presets
from crab.cli.validate import check_config_problems
from crab.core.allocation.layout import group_counts, parse_layout, resolve
from crab.core.allocation.topology import facts_from_switch_map
from crab.core.execution.settings import from_preset

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"
CONFIG_FILE = NPLB / "nplb-3node.json"
PRESET_FILE = NPLB / "presets" / "nplb_h100_gpu.json"


def _load(name: str) -> ModuleType:
    """Import a script from examples/nplb (not a package) under its own file name."""
    if str(NPLB) not in sys.path:
        sys.path.insert(0, str(NPLB))
    spec = importlib.util.spec_from_file_location(name, NPLB / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


make_3node = _load("make_3node")

GPU_ENV = {
    "UCX_MAX_RNDV_RAILS": "2",
    "UCX_IB_ROCE_REACHABILITY_MODE": "all",
    "CUDA_DEVICE_ORDER": "PCI_BUS_ID",
}
BIN_DIR = "~/crab/lab/blink-gpu/build-cuda/bin"
BIND_PER_RANK = {"gpu": "per-rank", "nic": {"pick": "nearest", "ports": 2}, "cores": "nearest"}
BIND_SHARED = {"gpu": "shared", "nic": {"pick": "nearest", "ports": 2}, "cores": "nearest"}
# (name label, bytes, -iter, -warmup)
SIZES = (
    ("64kib", 64 * 1024, 1000, 100),
    ("1mib", 1024 * 1024, 1000, 100),
    ("16mib", 16 * 1024 * 1024, 1000, 100),
    ("256mib", 256 * 1024 * 1024, 200, 20),
)
CONDITIONS = (
    "alone_a",
    "steady",
    "alone_b",
    "bursty",
    "alone_c",
    "heavy",
    "alone_d",
    "incast",
    "alone_e",
)
CEILING_NAMES = ("e01_ceiling_pingpong_16mib", "e02_ceiling_pingpong_256mib")


def expected_names() -> list[str]:
    names = list(CEILING_NAMES)
    number = 3
    for label, *_ in SIZES:
        for kind in CONDITIONS:
            names.append(f"e{number:02d}_victim_{label}_{kind}")
            number += 1
    return names


def _keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        found = set(value)
        for item in value.values():
            found |= _keys(item)
        return found
    if isinstance(value, list):
        found: set[str] = set()
        for item in value:
            found |= _keys(item)
        return found
    return set()


@pytest.fixture(scope="module")
def config() -> dict[str, Any]:
    return json.loads(CONFIG_FILE.read_text())


@pytest.fixture(scope="module")
def settings() -> Any:
    resolved = resolve_presets([], [(PRESET_FILE, json.loads(PRESET_FILE.read_text()))])
    return from_preset(resolved["nplb_h100_gpu"], "nplb_h100_gpu")


def test_the_file_is_the_generator_output(tmp_path: Path) -> None:
    assert CONFIG_FILE.read_text() == make_3node.render()
    out = tmp_path / "nplb-3node.json"
    assert make_3node.main(["--out", str(out)]) == 0
    assert out.read_text() == CONFIG_FILE.read_text()


def test_the_file_holds_no_host_device_or_scheduler_name(config: dict[str, Any]) -> None:
    text = CONFIG_FILE.read_text().lower()
    for forbidden in ("node1", "mlx5", "lrdn", "leonardo", "h100", "a100", "sbatch"):
        assert forbidden not in text, forbidden
    literal_keys = {
        "hosts",
        "hostfile",
        "cpus",
        "nics",
        "gpus",
        "partition",
        "sbatch_directives",
        "scheduler",
        "launcher",
    }
    assert not (literal_keys & _keys(config))


def test_global_options_ask_for_the_three_node_layout(config: dict[str, Any]) -> None:
    assert config["schema_version"] == 2
    options = config["global_options"]
    assert options["name"] == "nplb_3node"
    assert options["exclusive"] is True
    assert options["minruns"] == 5
    assert options["maxruns"] == 6
    assert options["timeout"] == 600
    assert options["walltime"] == "01:30:00"
    assert options["layout"] == {
        "groups": {
            "A": {"nodes": 1, "switch": "switch1"},
            "B": {"nodes": 1, "switch": "switch2"},
            "C": {"nodes": 1, "switch": "switch2"},
        },
        "switches": {"switch2": {"from": "switch1", "distance": "near"}},
        "strict": True,
        "idle_wait": 0,
    }


def test_every_experiment_has_a_one_sentence_description(config: dict[str, Any]) -> None:
    for name, body in config["experiments"].items():
        assert set(body) == {"description", "apps"}, name
        description = body["description"]
        assert isinstance(description, str) and description.strip(), name
        assert description == description.strip() and description.endswith("."), name
        assert description.count(".") == 1, name


def test_experiments_are_in_the_listed_aba_order(config: dict[str, Any]) -> None:
    assert list(config["experiments"]) == expected_names()
    assert list(config["experiments"]) == sorted(config["experiments"])


def test_every_with_condition_is_bracketed_by_alone_runs(config: dict[str, Any]) -> None:
    names = list(config["experiments"])
    with_runs = 0
    for index, name in enumerate(names):
        body = config["experiments"][name]
        apps = body["apps"]
        if len(apps) == 2:
            with_runs += 1
            assert 0 < index < len(names) - 1, name
            assert list(apps) == ["0", "1"], name
            victim = apps["0"]
            for neighbor in (names[index - 1], names[index + 1]):
                assert "alone" in neighbor, name
                alone = config["experiments"][neighbor]["apps"]
                assert list(alone) == ["0"], name
                assert alone["0"] == {**victim, "start": "0"}, name
        elif name in CEILING_NAMES:
            assert len(apps) == 8, name
        else:
            assert len(apps) == 1, name
    assert with_runs == len(SIZES) * 4


def test_ceiling_pingpong_uses_all_eight_gpus(config: dict[str, Any]) -> None:
    for name, size in zip(CEILING_NAMES, (16 * 1024 * 1024, 256 * 1024 * 1024), strict=True):
        apps = config["experiments"][name]["apps"]
        assert sorted(apps, key=int) == [str(index) for index in range(8)]
        for app in apps.values():
            assert app["path"] == "blink/pingpong/pingpong_b.py"
            assert app["binary"] == f"{BIN_DIR}/pingpong_b"
            assert app["args"] == f"-msgsize {size} -iter 1000 -warmup 100 -gpu"
            assert app["collect"] is True
            assert app["start"] == "0"
            assert app["end"] == ""
            assert app["on"] == ["A", "B"]
            assert app["ppn"] == 1
            assert app["bind"] == BIND_PER_RANK
            assert app["env"] == GPU_ENV


def test_victim_sizes_iterations_and_placements_are_as_listed(config: dict[str, Any]) -> None:
    names = expected_names()
    for index, (_label, size, iterations, warmup) in enumerate(SIZES):
        block = names[2 + index * 9 : 2 + (index + 1) * 9]
        for name, kind in zip(block, CONDITIONS, strict=True):
            victim = config["experiments"][name]["apps"]["0"]
            assert victim["path"] == "blink/alltoall/alltoall_comm_only.py"
            assert victim["binary"] == f"{BIN_DIR}/alltoall_comm_only"
            assert victim["args"] == (
                f"-msgsize {size} -iter {iterations} -warmup {warmup} -grty 1 "
                f"-maxsamples {iterations} -gpu"
            )
            assert victim["collect"] is True
            assert victim["start"] == ("0" if kind.startswith("alone") else "3")
            assert victim["end"] == ""
            assert victim["on"] == ["A", "B"]
            assert victim["ppn"] == "gpus/2"
            assert victim["bind"] == BIND_PER_RANK
            assert victim["env"] == GPU_ENV


def test_aggressors_have_the_expected_shapes(config: dict[str, Any]) -> None:
    names = expected_names()
    aggressors = {
        "steady": (
            "blink/alltoall/alltoall_b.py",
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu",
            "gpus/2",
            BIND_PER_RANK,
        ),
        "bursty": (
            "blink/alltoall/alltoall_b.py",
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu -blength 10ms -bpause 10ms",
            "gpus/2",
            BIND_PER_RANK,
        ),
        "heavy": (
            "blink/alltoall/alltoall_b.py",
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu",
            "gpus",
            BIND_SHARED,
        ),
        "incast": (
            "blink/incast/incast_b.py",
            "incast_b",
            "-msgsize 16777216 -endl -warmup 0 -gpu",
            "gpus",
            BIND_SHARED,
        ),
    }
    for index in range(len(SIZES)):
        block = names[2 + index * 9 : 2 + (index + 1) * 9]
        by_kind = dict(zip(CONDITIONS, block, strict=True))
        for kind, (path, program, args, ppn, bind) in aggressors.items():
            app = config["experiments"][by_kind[kind]]["apps"]["1"]
            assert app["path"] == path, (kind, app)
            assert app["binary"] == f"{BIN_DIR}/{program}", (kind, app)
            assert app["args"] == args, (kind, app)
            assert app["collect"] is False, (kind, app)
            assert app["start"] == "0", (kind, app)
            assert app["end"] == "f", (kind, app)
            assert app["on"] == ["A", "C"], (kind, app)
            assert app["ppn"] == ppn, (kind, app)
            assert app["bind"] == bind, (kind, app)
            assert app["env"] == GPU_ENV, (kind, app)


def test_every_app_uses_bind_the_lab_path_and_the_gpu_env(config: dict[str, Any]) -> None:
    for name, body in config["experiments"].items():
        for key, app in body["apps"].items():
            assert app["bind"]["nic"] == {"pick": "nearest", "ports": 2}, (name, key)
            assert app["bind"]["cores"] == "nearest", (name, key)
            assert set(app["bind"]) == {"gpu", "nic", "cores"}, (name, key)
            assert app["bind"]["gpu"] in ("per-rank", "shared"), (name, key)
            assert app["path"].startswith("blink/"), (name, key)
            assert app["binary"] == f"{BIN_DIR}/{Path(app['path']).stem}", (name, key)
            assert app["env"] == GPU_ENV, (name, key)


def test_the_file_passes_the_validate_checks(config: dict[str, Any], settings: Any) -> None:
    errors, _warnings = check_config_problems(config, settings)
    assert errors == []


def test_the_layout_meets_the_lab_pods_without_slurm(config: dict[str, Any], settings: Any) -> None:
    layout = parse_layout(config["global_options"]["layout"], "global_options")
    counts = group_counts(layout, None)
    assert counts == {"A": 1, "B": 1, "C": 1}
    switches = dict(settings.switches or {})
    resolution = resolve(layout, counts, list(switches), facts_from_switch_map(switches))
    assert resolution.met, resolution.reasons
    leaf = {name: switches[resolution.groups[name][0]] for name in resolution.groups}
    assert leaf["B"] == leaf["C"]
    assert leaf["A"] != leaf["B"]


def test_the_pinned_variant_differs_only_in_its_layout(
    config: dict[str, Any], settings: Any
) -> None:
    pinned = json.loads((NPLB / "nplb-3node-110-114-116.json").read_text())
    assert pinned["experiments"] == config["experiments"]
    rest = {k: v for k, v in pinned["global_options"].items() if k != "layout"}
    assert rest == {k: v for k, v in config["global_options"].items() if k != "layout"}
    errors, _warnings = check_config_problems(pinned, settings)
    assert errors == []
    layout = parse_layout(pinned["global_options"]["layout"], "global_options")
    hosts = {name: group.hosts for name, group in layout.groups.items()}
    assert hosts == {"A": ("node110",), "B": ("node114",), "C": ("node116",)}
