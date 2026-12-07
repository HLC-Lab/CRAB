"""Two apps that share one host through `layout` groups split that host's devices in halves.

The job has three groups of one host each. App 0 asks for A and B, app 1 for A and C, so both run
on node001 and each has a second host of its own. Both ask for `ppn: "gpus/2"` and bind a GPU, the
NIC nearest to it and a core next to it. `NodeAllocator.allocate_experiment` gives each app the
hosts of its groups, `place_experiment` (what `ExperimentRunner.setup` calls) resolves the devices,
and the srun launcher (what `run_job` calls) writes the line that targets them. Every case runs on
a four-GPU/four-NIC node and on an eight-GPU/eight-NIC one, each GPU paired with a NIC of its own.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

import pytest

from crab.core.allocation.allocator import NodeAllocator
from crab.core.execution.launcher import Placement, launch_line, launcher_for
from crab.core.execution.placement import Placement as ExperimentPlacement
from crab.core.execution.placement import place_experiment
from crab.core.execution.placement_parse import app_ppn, gpu_count_of
from crab.core.execution.settings import ExecutionSettings
from crab.core.execution.topology import Topology
from settings_fixtures import slurm_settings
from topology_fixtures import four_gpus_four_nics, make

PLACEMENT = {"A": ["node001"], "B": ["node002"], "C": ["node003"]}
BIND = {"gpu": "per-rank", "nic": "nearest", "cores": "nearest"}


class _App:
    """The app attributes the allocator and the placement read."""

    def __init__(self, on: list[str]):
        self.on = on
        self.start_string = "0"
        self.partition_id = None
        self.nodes: list[str] = []

    def set_nodes(self, nodes: list[str]) -> None:
        self.nodes = list(nodes)


@dataclass(frozen=True)
class _Shape:
    """One node shape and what each app must get when both share node001."""

    topology: Topology
    ppn: int
    gpus: tuple[tuple[int, ...], tuple[int, ...]]
    nics: tuple[tuple[str, ...], tuple[str, ...]]
    cores: tuple[tuple[int, ...], tuple[int, ...]]


def _eight_gpus_eight_nics() -> Topology:
    """Two sockets, four GPUs and four NICs on each, every GPU with a NIC of its own."""
    return make(
        {
            "gpu_vendor": "nvidia",
            "nic_env": "UCX_NET_DEVICES",
            "numa": {"0": "0-15", "1": "16-31"},
            "gpus": [{"numa": 0}] * 4 + [{"numa": 1}] * 4,
            "nics": [
                {"dev": f"nic{k}:1", "numa": 0 if k < 4 else 1, "near_gpu": k, "dist": "PIX"}
                for k in range(8)
            ],
        }
    )


SHAPES = {
    "4-gpus-4-nics": _Shape(
        four_gpus_four_nics(),
        2,
        ((0, 1), (2, 3)),
        (("nic0:1", "nic1:1"), ("nic2:1", "nic3:1")),
        ((0, 1), (8, 9)),
    ),
    "8-gpus-8-nics": _Shape(
        _eight_gpus_eight_nics(),
        4,
        ((0, 1, 2, 3), (4, 5, 6, 7)),
        (
            ("nic0:1", "nic1:1", "nic2:1", "nic3:1"),
            ("nic4:1", "nic5:1", "nic6:1", "nic7:1"),
        ),
        ((0, 1, 2, 3), (16, 17, 18, 19)),
    ),
}

CASES = pytest.mark.parametrize("shape", list(SHAPES.values()), ids=list(SHAPES))


@dataclass(frozen=True)
class _Run:
    """What the production path produced for one shape: the apps, the placement and the lines."""

    apps: list[_App]
    placed: ExperimentPlacement
    ppns: tuple[int, ...]
    lines: tuple[str, ...]


def _cores_text(cores: tuple[int, ...]) -> str:
    return ",".join(str(core) for core in cores)


def _place(shape: _Shape) -> _Run:
    """Allocate the layout's hosts, place both binds on them and build each app's srun line."""
    settings: ExecutionSettings = replace(slurm_settings(), topology=shape.topology)
    apps = [_App(["A", "B"]), _App(["A", "C"])]
    NodeAllocator.allocate_experiment(apps, [], {}, placement=PLACEMENT)
    configs = [{"ppn": "gpus/2", "bind": dict(BIND)} for _ in apps]
    placed = place_experiment(
        "e1",
        ["0", "1"],
        configs,
        [app.nodes for app in apps],
        {},
        {},
        settings,
        PLACEMENT["A"] + PLACEMENT["B"] + PLACEMENT["C"],
        {"sbatch_directives": ["--exclusive"]},
    )
    gpus = gpu_count_of(settings)
    ppns = tuple(app_ppn(config, {}, gpus) for config in configs)
    launcher = launcher_for(settings.srun)
    lines = []
    for i, app in enumerate(apps):
        # The words `run_job` builds for an app: its hosts, its ranks per host and its cores.
        placement = Placement(
            tuple(app.nodes),
            ppns[i],
            cpus=tuple(placed.cpu_lists[i]) if placed.cpu_lists[i] else None,
            co_run=placed.co_run[i],
        )
        lines.append(launch_line(launcher, placement, "echo 1"))
    return _Run(apps, placed, ppns, tuple(lines))


@CASES
def test_each_app_gets_the_hosts_of_the_layout_groups_it_names(shape: _Shape) -> None:
    run = _place(shape)
    assert [app.nodes for app in run.apps] == [
        ["node001", "node002"],
        ["node001", "node003"],
    ]


@CASES
def test_ppn_gpus_half_resolves_to_one_rank_per_half_node(shape: _Shape) -> None:
    run = _place(shape)
    assert run.ppns == (shape.ppn, shape.ppn)
    ranks = [len(applied.ranks) if applied is not None else None for applied in run.placed.binds]
    assert ranks == [shape.ppn, shape.ppn]


@CASES
def test_the_shared_host_gpus_are_split_between_the_apps(shape: _Shape) -> None:
    run = _place(shape)
    shared = set(run.apps[0].nodes) & set(run.apps[1].nodes)
    assert shared == {"node001"}
    assert run.placed.gpus == list(shape.gpus)
    assert set(run.placed.gpus[0]).isdisjoint(run.placed.gpus[1])


@CASES
def test_the_shared_host_nics_follow_their_gpus_and_are_not_shared(shape: _Shape) -> None:
    run = _place(shape)
    assert run.placed.nics == list(shape.nics)
    for gpus, nics in zip(run.placed.gpus, run.placed.nics, strict=True):
        assert gpus is not None and nics is not None
        for gpu, nic in zip(gpus, nics, strict=True):
            claimed = [
                candidate.dev for candidate in shape.topology.nics if candidate.near_gpu == gpu
            ]
            assert claimed == [nic]
    assert set(run.placed.nics[0]).isdisjoint(run.placed.nics[1])


@CASES
def test_the_shared_host_cores_are_disjoint_and_in_the_domain_of_their_gpu(shape: _Shape) -> None:
    run = _place(shape)
    assert run.placed.cpu_lists == list(shape.cores)
    assert set(run.placed.cpu_lists[0]).isdisjoint(run.placed.cpu_lists[1])
    for gpus, cores in zip(run.placed.gpus, run.placed.cpu_lists, strict=True):
        assert gpus is not None and cores is not None
        for gpu, core in zip(gpus, cores, strict=True):
            domain = shape.topology.gpus[gpu].numa
            assert domain is not None and core in shape.topology.numa[domain]


@CASES
def test_an_app_alone_on_its_second_host_reuses_its_single_placement(shape: _Shape) -> None:
    """The resolver places each app once over all its hosts, not once per host.

    app 0 is alone on node002 and keeps the first half, which is also the per-rank rule for an app
    on its own nodes. app 1 is alone on node003 but its devices were resolved on node001, where
    app 0 held the first half, so it keeps the second half there: the placement, and so the srun
    line, holds one GPU/NIC/core list per app and cannot differ between its hosts. A per-host
    answer would give app 1 the first half on node003; the code does not do that today.
    """
    run = _place(shape)
    assert run.placed.gpus[0] == shape.gpus[0]
    assert run.placed.gpus[1] == shape.gpus[1]
    assert f"--cpu-bind=verbose,map_cpu:{_cores_text(shape.cores[1])}" in run.lines[1]


@CASES
def test_each_app_srun_line_names_only_its_own_hosts(shape: _Shape) -> None:
    run = _place(shape)
    first, second = run.lines
    expected = (
        ("node001,node002", shape.cores[0]),
        ("node001,node003", shape.cores[1]),
    )
    for line, (hosts, cores) in zip(run.lines, expected, strict=True):
        assert line.split("--nodelist ")[1].split(" ")[0] == hosts
        assert f"--cpu-bind=verbose,map_cpu:{_cores_text(cores)}" in line
        assert f"--ntasks-per-node={shape.ppn}" in line
        assert line.endswith(f"-n {2 * shape.ppn} -N 2 echo 1")
    assert "node003" not in first
    assert "node002" not in second
