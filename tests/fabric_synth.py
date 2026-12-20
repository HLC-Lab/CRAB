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

`preset_for(shape)` gives the preset keys a shape's layout hint needs.
`topology_text(shape)` and `sinfo_text(shape, seed)` return what the two Slurm calls would print.
The state pattern is seeded: about 3 % of the hosts drained, 1 % down, the first cell (when the
shape has cells) fully allocated, and the rest idle, mixed or allocated one leaf at a time.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from functools import cache

from crab.core.allocation.hostlist import compress_hostlist

DRAINED_SHARE = 0.03
DOWN_SHARE = 0.01
CPUS = 32
MEMORY_MB = 512000
GPU_FEATURES = "gpu,a100"
GPU_GRES = "gpu:a100:4(S:0-1)"
BASE_STATES = ("idle", "mixed", "allocated")
BASE_WEIGHTS = (4, 3, 3)


@dataclass(frozen=True)
class Segment:
    """`cells` identical cells (or leaf groups) of `leaves` leaf switches, `hosts_per_leaf` hosts each."""

    cells: int
    leaves: int
    hosts_per_leaf: int
    gpus: int
    partition: str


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
            if shape.cell_level:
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
        children = [cell.name for cell in cells] if shape.cell_level else _leaf_names(cells)
        lines.append(_switch_line("top", top_level, "", compress_hostlist(_names(children))))
    if shape.cell_level:
        for cell in cells:
            assert cell.name is not None
            lines.append(_switch_line(cell.name, 1, "", compress_hostlist(_leaf_names([cell]))))
    for cell in cells:
        for leaf in cell.leaves:
            lines.append(_switch_line(leaf.name, 0, compress_hostlist(leaf.hosts), ""))
    return "\n".join(lines) + "\n"


def sinfo_text(shape: Shape, seed: int = 0) -> str:
    """What `sinfo -h -o '%N|%f|%G|%c|%m|%P|%T'` prints for the shape, with states from `seed`.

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


def _leaf_names(cells: list[_Cell] | tuple[_Cell, ...]) -> list[str]:
    return [leaf.name for cell in cells for leaf in cell.leaves]


def _names(names: list[str | None]) -> list[str]:
    return [name for name in names if name is not None]


def _switch_line(name: str, level: int, nodes: str, switches: str) -> str:
    return f"SwitchName={name} Level={level} LinkSpeed=1 Nodes={nodes} Switches={switches}"


def _sinfo_line(hosts: list[str], key: tuple[str, str, str, str]) -> str:
    features, gres, partition, state = key
    return f"{compress_hostlist(hosts)}|{features}|{gres}|{CPUS}|{MEMORY_MB}|{partition}|{state}"
