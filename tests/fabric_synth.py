"""Synthetic cluster fabrics: fake `scontrol show topology` and grouped `sinfo` text.

None is named after a cluster. Each shape in `SHAPES` is a layout that exists:

- `lab4`: a four-host lab cluster with no switch tree (the topology call prints nothing), CPU only.
- `fat1k`: a flat-ish fat tree, 50 leaf switches of 20 hosts under one top switch, CPU only.
- `cells23`: a large GPU cluster, 20 cells of 18 leaves of 10 hosts with 4 GPUs each, then 3 cells
  of 12 leaves of 18 CPU hosts, one top switch above all cells (4 248 hosts).
- `huge50k`: a very large GPU cluster, 250 cells of 20 leaves of 10 hosts with 4 GPUs, one top
  switch (50 000 hosts).
- `dfly`: a dragonfly-style GPU cluster, 16 groups of 8 leaves of 16 hosts with 4 GPUs, one top
  switch above the groups (2 048 hosts). Slurm only prints the containment tree; the preset
  declares `fabric_hint: dragonfly`, which adds the all-to-all global links.
- `torus`: a 8x8x4 torus of 256 CPU hosts with no switch tree (the topology call prints nothing);
  the preset declares `fabric_hint: torus` and `fabric_torus_dims: [8, 8, 4]`.
- `hidden7k`: a large production cluster whose Slurm runs with `PrivateData=nodes`: `sinfo` and
  `scontrol show node` fail for a normal user, only `scontrol show topology` works (3 levels: 161
  leaves, 90 of 72 hosts, 70 of 16 and one of 12, under 10 level-1 switches (3 of 30 leaves and 7 of
  10), one top switch; the 12-host login leaf hangs straight under the top switch with no level-1
  switch of its own; 7 612 hosts). `HiddenRunner` is the command runner for it.

`preset_for(shape)` gives the preset keys a shape's layout hint needs.
`topology_text(shape)` and `sinfo_text(shape, seed)` return what the two Slurm calls would print.
`squeue_text(shape, seed)` returns what the queue call (`QUEUE_FORMAT`) would print for the same
cluster state: running jobs only on hosts `sinfo_text` shows as allocated or mixed, pending jobs
after them, from the users in `QUEUE_USERS` (the current user is `QUEUE_ME`).
The state pattern is seeded: about 3 % of the hosts drained, 1 % down, the first cell (when the
shape has cells) fully allocated, and the rest idle, mixed or allocated one leaf at a time.
"""

from __future__ import annotations

import random
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import cache

from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist

DRAINED_SHARE = 0.03
DOWN_SHARE = 0.01
CPUS = 32
MEMORY_MB = 512000
GPU_FEATURES = "gpu,a100"
GPU_GRES = "gpu:a100:4(S:0-1)"
BASE_STATES = ("idle", "mixed", "allocated")
BASE_WEIGHTS = (4, 3, 3)

QUEUE_FORMAT = "%i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b"
QUEUE_ME = "alice"
QUEUE_USERS = (QUEUE_ME, "bob", "carol", "dave", "erin", "frank")
QUEUE_USER_WEIGHTS = (20, 30, 20, 15, 10, 5)
QUEUE_NOW = datetime(2026, 1, 1, 0, 0, 0)  # the clock of the synthetic queue
QUEUE_FIRST_JOB = 1_000_001
_JOB_SIZES = (1, 2, 4, 8, 16, 32, 64, 128)
_JOB_WEIGHTS = (30, 20, 15, 10, 8, 6, 3, 1)
_PENDING_SIZES = (1, 2, 4, 8, 16, 32, 64, 128, 256)
_PENDING_WEIGHTS = (20, 15, 15, 15, 12, 10, 8, 4, 1)
_LIMITS_S = (3600, 4 * 3600, 12 * 3600, 24 * 3600, 48 * 3600)
_APPS = ("lammps", "gromacs", "osu_bw", "hpl", "stream", "qe")
_PLAIN_NAMES = ("train_model", "sim_run", "postproc", "mpi_bench", "analysis", "batch_01")
_UNICODE_NAME = "simulación_α"
_PENDING_REASONS = ("Resources", "Priority")
_HELD_REASONS = ("Priority", "Dependency", "QOSMaxJobsPerUserLimit", "JobHeldUser")


@dataclass(frozen=True)
class Segment:
    """`cells` identical cells (or leaf groups) of `leaves` leaf switches, `hosts_per_leaf` hosts each."""

    cells: int
    leaves: int
    hosts_per_leaf: int
    gpus: int
    partition: str
    bare: bool = False  # leaves straight under the top switch, no level-1 switch


@dataclass(frozen=True)
class Shape:
    """A cluster layout.

    `cells` are the segments in host order; `top` adds one switch above the cells (or above the
    leaves when `cell_level` is False); `topology` is False when the cluster prints no switch tree.
    `hint` and `dims` are what the machine's preset declares (`fabric_hint`, `fabric_torus_dims`);
    an empty `hint` declares nothing.
    """

    name: str
    cells: tuple[Segment, ...]
    top: bool
    topology: bool
    cell_level: bool = True
    prefix: str = "node"
    width: int = 0  # 0 means the digits of the total host count
    hint: str = ""
    dims: tuple[int, ...] = ()
    hidden: bool = False  # Slurm denies node facts to users (PrivateData=nodes)


SHAPES: dict[str, Shape] = {
    "lab4": Shape(
        name="lab4",
        cells=(Segment(1, 4, 1, 0, "debug"),),
        top=False,
        topology=False,
        cell_level=False,
        prefix="lab",
        width=2,
    ),
    "fat1k": Shape(
        name="fat1k",
        cells=(Segment(1, 50, 20, 0, "cpu"),),
        top=True,
        topology=True,
        cell_level=False,
    ),
    "cells23": Shape(
        name="cells23",
        cells=(Segment(20, 18, 10, 4, "gpu"), Segment(3, 12, 18, 0, "cpu")),
        top=True,
        topology=True,
    ),
    "huge50k": Shape(
        name="huge50k",
        cells=(Segment(250, 20, 10, 4, "gpu"),),
        top=True,
        topology=True,
    ),
    "dfly": Shape(
        name="dfly",
        cells=(Segment(16, 8, 16, 4, "gpu"),),
        top=True,
        topology=True,
        hint="dragonfly",
    ),
    "torus": Shape(
        name="torus",
        cells=(Segment(1, 16, 16, 0, "cpu"),),
        top=False,
        topology=False,
        cell_level=False,
        prefix="tor",
        width=3,
        hint="torus",
        dims=(8, 8, 4),
    ),
    "hidden7k": Shape(
        name="hidden7k",
        cells=(
            Segment(3, 30, 72, 0, "main"),
            Segment(7, 10, 16, 0, "main"),
            Segment(1, 1, 12, 0, "main", bare=True),
        ),
        top=True,
        topology=True,
        hidden=True,
    ),
}


def preset_for(shape: Shape) -> dict[str, object]:
    """The Slurm preset body that declares the shape's layout hint (bare when it has none)."""
    preset: dict[str, object] = {"scheduler": "slurm"}
    if shape.hint:
        preset["fabric_hint"] = shape.hint
    if shape.dims:
        preset["fabric_torus_dims"] = list(shape.dims)
    return preset


@dataclass(frozen=True)
class _Leaf:
    name: str
    hosts: tuple[str, ...]
    segment: Segment


@dataclass(frozen=True)
class _Cell:
    name: str | None
    leaves: tuple[_Leaf, ...]


@cache
def _layout(shape: Shape) -> tuple[_Cell, ...]:
    """The cells of a shape in host order; without a cell level, one unnamed cell holds every leaf."""
    total = sum(s.cells * s.leaves * s.hosts_per_leaf for s in shape.cells)
    width = shape.width or len(str(total))
    host_number = 0
    leaf_number = 0
    cell_number = 0
    cells: list[_Cell] = []
    loose: list[_Leaf] = []
    for segment in shape.cells:
        for _ in range(segment.cells):
            leaves: list[_Leaf] = []
            for _ in range(segment.leaves):
                leaf_number += 1
                names = tuple(
                    f"{shape.prefix}{host_number + i + 1:0{width}d}"
                    for i in range(segment.hosts_per_leaf)
                )
                host_number += segment.hosts_per_leaf
                leaves.append(_Leaf(f"sw{leaf_number:04d}", names, segment))
            if shape.cell_level and segment.bare:
                cells.append(_Cell(None, tuple(leaves)))
            elif shape.cell_level:
                cell_number += 1
                cells.append(_Cell(f"cell{cell_number:03d}", tuple(leaves)))
            else:
                loose.extend(leaves)
    if not shape.cell_level:
        cells.append(_Cell(None, tuple(loose)))
    return tuple(cells)


def topology_text(shape: Shape) -> str:
    """What `scontrol show topology` prints for the shape; empty when it has no switch tree."""
    if not shape.topology:
        return ""
    cells = _layout(shape)
    top_level = 2 if shape.cell_level else 1
    lines: list[str] = []
    if shape.top:
        children = _top_children(shape, cells)
        lines.append(_switch_line("top", top_level, "", compress_hostlist(_names(children))))
    if shape.cell_level:
        for cell in cells:
            if cell.name is not None:  # a bare cell has no level-1 switch
                lines.append(_switch_line(cell.name, 1, "", compress_hostlist(_leaf_names([cell]))))
    for cell in cells:
        for leaf in cell.leaves:
            lines.append(_switch_line(leaf.name, 0, compress_hostlist(leaf.hosts), ""))
    return "\n".join(lines) + "\n"


def sinfo_text(shape: Shape, seed: int = 0) -> str:
    """What `sinfo -h -e -o '%N|%f|%G|%c|%m|%P|%T'` prints for the shape, with states from `seed`.

    One line per maximal run of consecutive hosts sharing features, GRES, partition and state.
    """
    rng = random.Random(seed)
    cells = _layout(shape)
    hosts: list[tuple[str, _Leaf]] = [
        (h, leaf) for cell in cells for leaf in cell.leaves for h in leaf.hosts
    ]
    state = _states(shape, cells, rng)

    lines: list[str] = []
    run: list[str] = []
    run_key: tuple[str, str, str, str] | None = None
    for host, leaf in hosts:
        gpus = leaf.segment.gpus
        key = (
            GPU_FEATURES if gpus else "(null)",
            GPU_GRES if gpus else "(null)",
            leaf.segment.partition,
            state[host],
        )
        if key != run_key and run_key is not None:
            lines.append(_sinfo_line(run, run_key))
            run = []
        run_key = key
        run.append(host)
    if run_key is not None:
        lines.append(_sinfo_line(run, run_key))
    return "\n".join(lines) + "\n"


def _states(shape: Shape, cells: tuple[_Cell, ...], rng: random.Random) -> dict[str, str]:
    """A state for every host: a full first cell, drained and down samples, a state per leaf."""
    state: dict[str, str] = {}
    pool: list[str] = []
    for index, cell in enumerate(cells):
        full = shape.cell_level and index == 0
        for leaf in cell.leaves:
            base = "allocated" if full else rng.choices(BASE_STATES, weights=BASE_WEIGHTS)[0]
            for host in leaf.hosts:
                state[host] = base
                if not full:
                    pool.append(host)
    drained = round(DRAINED_SHARE * len(state))
    down = round(DOWN_SHARE * len(state))
    picked = rng.sample(pool, min(drained + down, len(pool)))
    for host in picked[:drained]:
        state[host] = "drained"
    for host in picked[drained:]:
        state[host] = "down*"
    return state


def _top_children(shape: Shape, cells: tuple[_Cell, ...]) -> list[str]:
    """The switches the top switch lists: each cell, a bare cell's leaves, or every leaf without cells."""
    if not shape.cell_level:
        return _leaf_names(cells)
    children: list[str] = []
    for cell in cells:
        if cell.name is not None:
            children.append(cell.name)
        else:
            children.extend(leaf.name for leaf in cell.leaves)
    return children


def _leaf_names(cells: list[_Cell] | tuple[_Cell, ...]) -> list[str]:
    return [leaf.name for cell in cells for leaf in cell.leaves]


def _names(names: list[str | None]) -> list[str]:
    return [name for name in names if name is not None]


def _switch_line(name: str, level: int, nodes: str, switches: str) -> str:
    return f"SwitchName={name} Level={level} LinkSpeed=1 Nodes={nodes} Switches={switches}"


def _sinfo_line(hosts: list[str], key: tuple[str, str, str, str]) -> str:
    features, gres, partition, state = key
    return f"{compress_hostlist(hosts)}|{features}|{gres}|{CPUS}|{MEMORY_MB}|{partition}|{state}"


def squeue_text(shape: Shape, seed: int = 0) -> str:
    """What `squeue -h -t R,PD -o QUEUE_FORMAT` prints for the shape, on the state of `sinfo_text`.

    Running jobs take consecutive allocated or mixed hosts of one segment (so a big one spans
    leaves and, on the first cell, two cells); no host holds two jobs. Pending jobs ask for hosts of
    a segment: about half carry a start estimate and the hosts Slurm expects, a few only the
    estimate, the rest neither. Some ids are array tasks, some names are `crab_<app>` or unicode.
    Lines are shuffled, as `squeue` sorts by priority and not by state.
    """
    cells = _layout(shape)
    state = _states(shape, cells, random.Random(seed))  # the same draws as sinfo_text
    rng = random.Random(seed + 1)
    by_segment: dict[Segment, list[str]] = {}
    all_hosts: dict[Segment, list[str]] = {}
    for cell in cells:
        for leaf in cell.leaves:
            for host in leaf.hosts:
                all_hosts.setdefault(leaf.segment, []).append(host)
                if state[host] in ("allocated", "mixed"):
                    by_segment.setdefault(leaf.segment, []).append(host)

    lines: list[str] = []
    next_id = QUEUE_FIRST_JOB
    first_cell = shape.cells[0].leaves * shape.cells[0].hosts_per_leaf if shape.cell_level else 0
    for segment, busy in by_segment.items():
        position = 0
        while position < len(busy):
            size = rng.choices(_JOB_SIZES, weights=_JOB_WEIGHTS)[0]
            if first_cell and next_id == QUEUE_FIRST_JOB:
                size = first_cell + 60  # a job across two cells
            hosts = busy[position : position + size]
            position += len(hosts)
            lines.append(_running_line(rng, next_id, segment, hosts))
            next_id += 1
    pending = max(2, len(lines) // 6)
    for _ in range(pending):
        segment = rng.choice(list(all_hosts))
        lines.append(_pending_line(rng, next_id, segment, all_hosts[segment]))
        next_id += 1
    rng.shuffle(lines)
    return "\n".join(lines) + "\n"


def _job_user_and_name(rng: random.Random, job_id: int) -> tuple[str, str]:
    user = rng.choices(QUEUE_USERS, weights=QUEUE_USER_WEIGHTS)[0]
    crab_share = 0.6 if user == QUEUE_ME else 0.05
    if job_id == QUEUE_FIRST_JOB + 2:
        return user, _UNICODE_NAME
    if rng.random() < crab_share:
        return user, f"crab_{rng.choice(_APPS)}"
    return user, rng.choice(_PLAIN_NAMES)


def _duration(seconds: int) -> str:
    """Slurm's time print: `M:SS`, `H:MM:SS` or `D-HH:MM:SS`."""
    days, rest = divmod(seconds, 86400)
    hours, rest = divmod(rest, 3600)
    minutes, secs = divmod(rest, 60)
    if days:
        return f"{days}-{hours:02d}:{minutes:02d}:{secs:02d}"
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def _iso(moment: datetime) -> str:
    return moment.isoformat(timespec="seconds")


def _gres(segment: Segment) -> str:
    return f"gres/gpu:{segment.gpus}" if segment.gpus else "N/A"


def _running_line(rng: random.Random, number: int, segment: Segment, hosts: list[str]) -> str:
    user, name = _job_user_and_name(rng, number)
    job_id = f"{number}_{rng.randint(1, 9)}" if len(hosts) == 1 and rng.random() < 0.08 else number
    elapsed = rng.randint(60, 20 * 3600)
    limit = rng.choice([value for value in _LIMITS_S if value > elapsed + 300])
    start = _iso(QUEUE_NOW - timedelta(seconds=elapsed))
    fields = (
        str(job_id),
        user,
        name,
        "RUNNING",
        str(len(hosts)),
        compress_hostlist(hosts),
        _duration(elapsed),
        _duration(limit),
        _duration(limit - elapsed),
        "None",
        start,
        "(null)",
        segment.partition,
        _gres(segment),
    )
    return "|".join(fields)


def _pending_line(rng: random.Random, number: int, segment: Segment, hosts: list[str]) -> str:
    user, name = _job_user_and_name(rng, number)
    size = min(rng.choices(_PENDING_SIZES, weights=_PENDING_WEIGHTS)[0], len(hosts))
    job_id = f"{number}_[1-{rng.randint(2, 9)}]" if size == 1 and rng.random() < 0.15 else number
    limit = rng.choice(_LIMITS_S)
    roll = rng.random()
    if roll < 0.45:
        offset = rng.randint(0, len(hosts) - size)
        expected = compress_hostlist(hosts[offset : offset + size])
        start = _iso(QUEUE_NOW + timedelta(seconds=rng.randint(600, 36 * 3600)))
        reason = rng.choice(_PENDING_REASONS)
    elif roll < 0.55:
        expected = ""
        start = _iso(QUEUE_NOW + timedelta(seconds=rng.randint(600, 36 * 3600)))
        reason = rng.choice(_PENDING_REASONS)
    else:
        expected = ""
        start = "N/A"
        reason = rng.choice(_HELD_REASONS)
    fields = (
        str(job_id),
        user,
        name,
        "PENDING",
        str(size),
        "",
        "0:00",
        _duration(limit),
        "INVALID",
        reason,
        start,
        expected,
        segment.partition,
        _gres(segment),
    )
    return "|".join(fields)


DENIED_STDERR = "slurm_load_node: Access/permission denied"
"""What `sinfo` and `scontrol show node` print on stderr when PrivateData hides the nodes."""


def denied(cmd: Sequence[str]) -> subprocess.CalledProcessError:
    """The failure of a Slurm node call on a cluster that hides nodes: no stdout, stderr text, exit 1."""
    return subprocess.CalledProcessError(1, list(cmd), output="", stderr=DENIED_STDERR)


@dataclass(frozen=True)
class OwnJob:
    """A running job of the current user on a cluster that shows only the user's own jobs."""

    id: str
    name: str
    nodes: str


class HiddenRunner:
    """A Slurm command runner for a shape whose node facts are denied to users.

    `scontrol show topology` answers the shape's tree; `sinfo` and `scontrol show node` fail with
    `denied`; `squeue` answers only `own_jobs` (a call in the `%A|%u|%j|%N` format lists every job
    with its nodelist, any other call in `%A|` + `QUEUE_FORMAT`; `-w` is denied, as a site that
    hides nodes does). Calls are recorded.
    """

    def __init__(self, shape: Shape, own_jobs: Sequence[OwnJob] = (), user: str = QUEUE_ME) -> None:
        self.shape = shape
        self.own_jobs = tuple(own_jobs)
        self.user = user
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(list(cmd))
        if cmd[:3] == ["scontrol", "show", "topology"]:
            return topology_text(self.shape)
        if cmd[0] == "sinfo" or cmd[:3] == ["scontrol", "show", "node"]:
            raise denied(cmd)
        if cmd[0] == "squeue":
            return self._squeue(cmd)
        raise FileNotFoundError(cmd[0])

    def _squeue(self, cmd: list[str]) -> str:
        if "-w" in cmd:
            raise denied(cmd)  # squeue loads node records to resolve -w
        if cmd[-2:] == ["-o", "%A|%u|%j|%N"]:
            # The node view's own-job lookup: one line per running job, with its nodelist.
            return "".join(
                f"{job.id}|{self.user}|{job.name}|{job.nodes}\n" for job in self.own_jobs
            )
        return "".join(self._queue_line(job) + "\n" for job in self.own_jobs)

    def _queue_line(self, job: OwnJob) -> str:
        count = len(expand_hostlist(job.nodes))
        fields = (
            job.id,
            job.id,
            self.user,
            job.name,
            "RUNNING",
            str(count),
            job.nodes,
            "1:00",
            "1:00:00",
            "59:00",
            "None",
            _iso(QUEUE_NOW),
            "(null)",
            "main",
            "N/A",
        )
        return "|".join(fields)
