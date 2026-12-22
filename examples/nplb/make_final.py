#!/usr/bin/env python3
"""Write the final 4-node NPLB tests, one config per network state (stdlib only).

The 8 files in `final/` run the same experiments. They differ only in their name,
`sr-<on|off>_ar-<on|off>_nplb-<on|off>`, which is also the name of the results folder, so a folder
says which network state it was measured in. CRAB does not set or read that state: set it on the
NICs and the switches before the run.

The files name no host, device or scheduler. The victim runs on the first and third of the job's
4 nodes and the aggressor on the second and fourth (`order: interleaved`, in host name order).
Nodes of one leaf pair have neighbouring names, so both apps cross the spines and meet on the same
leaf switches. Every node runs one rank per GPU, each on its nearest NIC port.

Each experiment is one victim in one condition; its four message sizes run one after the other.
Victims: `perm` (every GPU exchanges with the matching GPU of the other node), `a2a` (all-to-all),
`ag` (all-gather), `ar` (all-reduce). Conditions: `alone`, `steady` (an endless 16 MiB all-to-all)
and `bursty` (the same in 10 ms bursts with 10 ms pauses).

`check.json` is the short rehearsal to run first: the same victims, conditions, placement and flags
with two sizes, few iterations and one run, plus the pairwise exchange on the aggressor's nodes, whose
speed the other experiments do not show.

    python3 examples/nplb/make_final.py              # write examples/nplb/final/*.json
    python3 examples/nplb/make_final.py --out DIR
"""

from __future__ import annotations

import argparse
import itertools
import json
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

BIN_DIR = "~/crab/lab/blink-gpu/build-cuda/bin"
GPU_ENV = {
    "UCX_MAX_RNDV_RAILS": "1",
    "UCX_IB_ROCE_REACHABILITY_MODE": "all",
    "CUDA_DEVICE_ORDER": "PCI_BUS_ID",
}
BIND = {"gpu": "per-rank", "nic": {"pick": "nearest", "ports": 1}}
KIB = 1 << 10
MIB = 1 << 20
SIZES = (64 * KIB, MIB, 16 * MIB, 64 * MIB)
VICTIM_LEAD = "3"  # seconds the aggressor runs before the first victim size starts
AGGRESSOR_ARGS = f"-msgsize {16 * MIB} -endl -warmup 0 -grty 1 -gpu"
CONDITIONS = {
    "alone": (None, "alone"),
    "steady": (AGGRESSOR_ARGS, "against an endless 16 MiB all-to-all"),
    "bursty": (
        f"{AGGRESSOR_ARGS} -blength 10ms -bpause 10ms",
        "against a 16 MiB all-to-all in 10 ms bursts with 10 ms pauses",
    ),
}
CHECK_SIZES = (64 * KIB, 64 * MIB)
SIZE_TEXT = {64 * KIB: "64 KiB", MIB: "1 MiB", 16 * MIB: "16 MiB", 64 * MIB: "64 MiB"}
DEFAULT_OUT = Path(__file__).with_name("final")


@dataclass(frozen=True)
class Victim:
    """One measured benchmark: `-iter` per size (a few seconds each) and its number of runs.

    ECMP picks a path per connection, so a new run draws new paths. `perm` has one connection per
    GPU and needs more runs than the collectives, which have many.
    """

    name: str
    path: str
    text: str
    iterations: tuple[int, ...]
    runs: int
    check_iterations: tuple[int, ...]
    sizes: tuple[int, ...] = SIZES
    group: str = "victim"


VICTIMS = (
    Victim(
        "perm",
        "blink/pairwise/pairwise_b.py",
        "Pairwise exchange between matching GPUs of the two victim nodes",
        (40000, 40000, 10000, 2500),
        5,
        (5000, 500),
    ),
    Victim(
        "a2a",
        "blink/alltoall/alltoall_comm_only.py",
        "All-to-all on the two victim nodes",
        (20000, 10000, 1000, 300),
        3,
        (5000, 60),
    ),
    Victim(
        "ag",
        "blink/allgather/allgather_comm_only.py",
        "All-gather on the two victim nodes",
        (3000, 500, 800, 200),
        3,
        (1000, 60),
    ),
    Victim(
        "ar",
        "blink/allreduce/allreduce_b.py",
        "All-reduce on the two victim nodes",
        (20000, 5000, 800, 200),
        3,
        (3000, 60),
    ),
)


def state_name(sr: str, ar: str, nplb: str) -> str:
    """The config and results folder name of one network state (each `on` or `off`)."""
    return f"sr-{sr}_ar-{ar}_nplb-{nplb}"


STATES = tuple(state_name(*values) for values in itertools.product(("off", "on"), repeat=3))


def _app(
    path: str, args: str, group: str | None, *, start: str, end: str, collect: bool
) -> dict[str, Any]:
    """One app entry; `group` is None for a chained app: it runs on its predecessor's nodes and cores."""
    app: dict[str, Any] = {
        "path": path,
        "binary": f"{BIN_DIR}/{Path(path).stem}",
        "args": args,
        "collect": collect,
        "start": start,
        "end": end,
        "ppn": "gpus",
        "bind": BIND if group is None else {**BIND, "cores": "nearest"},
        "env": GPU_ENV,
    }
    if group is not None:
        app["on"] = [group]
    return app


def _experiment(victim: Victim, condition: str) -> dict[str, Any]:
    aggressor_args, text = CONDITIONS[condition]
    apps: dict[str, Any] = {}
    for key, (size, count) in enumerate(zip(victim.sizes, victim.iterations, strict=True)):
        head_start = "0" if aggressor_args is None else VICTIM_LEAD
        apps[str(key)] = _app(
            victim.path,
            f"-msgsize {size} -iter {count} -warmup {count // 10} -grty 1 -maxsamples {count} -gpu",
            victim.group if key == 0 else None,
            start=head_start if key == 0 else f"s{key - 1}",
            end="",
            collect=True,
        )
    if aggressor_args is not None:
        apps[str(len(victim.sizes))] = _app(
            "blink/alltoall/alltoall_comm_only.py",
            aggressor_args,
            "aggressor",
            start="0",
            end="f",
            collect=False,
        )
    *first, last = (SIZE_TEXT[size] for size in victim.sizes)
    return {
        "description": f"{victim.text}, {text}, at {', '.join(first)} and {last}.",
        "local_options": {"minruns": victim.runs, "maxruns": victim.runs},
        "apps": apps,
    }


def _config(name: str, walltime: str, tests: list[tuple[str, Victim, str]]) -> dict[str, Any]:
    return {
        "schema_version": 2,
        "global_options": {
            "name": name,
            "exclusive": True,
            "timeout": 900.0,
            "walltime": walltime,
            "layout": {
                "groups": {"victim": {"nodes": 2}, "aggressor": {"nodes": 2}},
                "order": "interleaved",
            },
        },
        "experiments": {
            f"e{number:02d}_{label}_{condition}": _experiment(victim, condition)
            for number, (label, victim, condition) in enumerate(tests, start=1)
        },
    }


def build(state: str) -> dict[str, Any]:
    """The complete config of one network state."""
    pairs = itertools.product(VICTIMS, CONDITIONS)
    return _config(state, "02:00:00", [(victim.name, victim, cond) for victim, cond in pairs])


def build_check() -> dict[str, Any]:
    """The rehearsal: every victim and condition once, and `perm` on the aggressor's nodes."""
    short = [
        replace(victim, iterations=victim.check_iterations, sizes=CHECK_SIZES, runs=1)
        for victim in VICTIMS
    ]
    others = replace(
        short[0],
        text="Pairwise exchange between matching GPUs of the two aggressor nodes",
        group="aggressor",
    )
    tests = [("perm-others", others, "alone")]
    tests += [(victim.name, victim, cond) for victim, cond in itertools.product(short, CONDITIONS)]
    return _config("check", "00:30:00", tests)


def render(config: dict[str, Any]) -> str:
    """The config file text, ready to commit."""
    return json.dumps(config, indent=2) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="output folder")
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    for state in STATES:
        (args.out / f"{state}.json").write_text(render(build(state)))
    (args.out / "check.json").write_text(render(build_check()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
