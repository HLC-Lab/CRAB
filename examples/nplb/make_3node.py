#!/usr/bin/env python3
"""Write `nplb-3node.json`, the portable 3-node NPLB test file (stdlib only).

The file has no host, device or scheduler names: the preset supplies the topology and switch
facts, and the experiments use `layout` groups `A`, `B` and `C` with `bind` placement.

The experiments run in file order (the names are zero-padded so sorted order matches): a
ping-pong ceiling at 16 MiB and 256 MiB, then for each victim message size (64 KiB, 1 MiB,
16 MiB, 256 MiB) an ABA sequence: the victim alone, against a steady all-to-all aggressor,
alone, against a bursty all-to-all aggressor, alone, against a heavy all-to-all aggressor,
alone, against an incast aggressor, alone.

    python3 examples/nplb/make_3node.py            # write examples/nplb/nplb-3node.json
    python3 examples/nplb/make_3node.py --out FILE
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

BIN_DIR = "~/crab/lab/blink-gpu/build-cuda/bin"
GPU_ENV = {
    "UCX_MAX_RNDV_RAILS": "2",
    "UCX_IB_ROCE_REACHABILITY_MODE": "all",
    "CUDA_DEVICE_ORDER": "PCI_BUS_ID",
}
BLINK = {
    "pingpong_b": "blink/pingpong/pingpong_b.py",
    "alltoall_comm_only": "blink/alltoall/alltoall_comm_only.py",
    "alltoall_b": "blink/alltoall/alltoall_b.py",
    "incast_b": "blink/incast/incast_b.py",
}
KIB = 1 << 10
MIB = 1 << 20
# (bytes, name label, plain label, -iter, -warmup)
SIZES = (
    (64 * KIB, "64kib", "64 KiB", 1000, 100),
    (MIB, "1mib", "1 MiB", 1000, 100),
    (16 * MIB, "16mib", "16 MiB", 1000, 100),
    (256 * MIB, "256mib", "256 MiB", 200, 20),
)
CEILINGS = (
    ("e01", "16mib", 16 * MIB, "16 MiB"),
    ("e02", "256mib", 256 * MIB, "256 MiB"),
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
ALONE_BASELINES = {
    "alone_a": "first baseline before the steady aggressor",
    "alone_b": "second baseline after the steady aggressor",
    "alone_c": "third baseline after the bursty aggressor",
    "alone_d": "fourth baseline after the heavy aggressor",
    "alone_e": "fifth baseline after the incast aggressor",
}
CEILING_APPS = 8
DEFAULT_OUT = Path(__file__).with_name("nplb-3node.json")


def _bind(gpu: str) -> dict[str, Any]:
    return {"gpu": gpu, "nic": {"pick": "nearest", "ports": 2}, "cores": "nearest"}


def _app(
    program: str,
    args: str,
    *,
    on: list[str],
    ppn: int | str,
    start: str = "0",
    end: str = "",
    collect: bool = False,
    gpu_bind: str = "per-rank",
) -> dict[str, Any]:
    return {
        "path": BLINK[program],
        "binary": f"{BIN_DIR}/{program}",
        "args": args,
        "collect": collect,
        "start": start,
        "end": end,
        "on": list(on),
        "ppn": ppn,
        "bind": _bind(gpu_bind),
        "env": dict(GPU_ENV),
    }


def _victim(size: int, iterations: int, warmup: int, *, start: str) -> dict[str, Any]:
    args = (
        f"-msgsize {size} -iter {iterations} -warmup {warmup} -grty 1 -maxsamples {iterations} -gpu"
    )
    return _app(
        "alltoall_comm_only",
        args,
        on=["A", "B"],
        ppn="gpus/2",
        start=start,
        end="",
        collect=True,
        gpu_bind="per-rank",
    )


def _ceiling(number: str, label: str, size: int, human: str) -> tuple[str, dict[str, Any]]:
    args = f"-msgsize {size} -iter 1000 -warmup 100 -gpu"
    apps = {
        str(index): _app(
            "pingpong_b",
            args,
            on=["A", "B"],
            ppn=1,
            start="0",
            end="",
            collect=True,
            gpu_bind="per-rank",
        )
        for index in range(CEILING_APPS)
    }
    description = (
        f"Ceiling check: eight two-rank pingpong_b pairs across A and B at {human}, one pair "
        "per GPU and its two nearest ports, so every GPU on both nodes carries traffic."
    )
    return f"{number}_ceiling_pingpong_{label}", {"description": description, "apps": apps}


def _aggressor(program: str, args: str, *, ppn: int | str, gpu_bind: str) -> dict[str, Any]:
    return _app(
        program,
        args,
        on=["A", "C"],
        ppn=ppn,
        start="0",
        end="f",
        collect=False,
        gpu_bind=gpu_bind,
    )


def _condition(kind: str, size: int, human: str, iterations: int, warmup: int) -> dict[str, Any]:
    if kind in ALONE_BASELINES:
        description = f"All-to-all victim alone on A and B at {human}, {ALONE_BASELINES[kind]}."
        apps = {"0": _victim(size, iterations, warmup, start="0")}
        return {"description": description, "apps": apps}
    victim_app = _victim(size, iterations, warmup, start="3")
    if kind == "steady":
        description = (
            f"All-to-all victim at {human} on A and B against the endless 16 MiB all-to-all "
            "aggressor on A and C."
        )
        aggressor_app = _aggressor(
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu",
            ppn="gpus/2",
            gpu_bind="per-rank",
        )
    elif kind == "bursty":
        description = (
            f"All-to-all victim at {human} on A and B against the 16 MiB all-to-all aggressor "
            "on A and C in 10 ms bursts with 10 ms pauses."
        )
        aggressor_app = _aggressor(
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu -blength 10ms -bpause 10ms",
            ppn="gpus/2",
            gpu_bind="per-rank",
        )
    elif kind == "heavy":
        description = (
            f"All-to-all victim at {human} on A and B against a steady all-to-all aggressor on "
            "A and C that runs one rank per GPU on shared GPUs."
        )
        aggressor_app = _aggressor(
            "alltoall_b",
            "-msgsize 16777216 -endl -warmup 0 -grty 1 -gpu",
            ppn="gpus",
            gpu_bind="shared",
        )
    elif kind == "incast":
        description = (
            f"All-to-all victim at {human} on A and B against the endless 16 MiB incast "
            "aggressor on A and C, a positive control whose receiver rank 0 on A uses the "
            "same NIC port as victim rank 0."
        )
        aggressor_app = _aggressor(
            "incast_b",
            "-msgsize 16777216 -endl -warmup 0 -gpu",
            ppn="gpus",
            gpu_bind="shared",
        )
    else:  # pragma: no cover - the caller iterates CONDITIONS
        raise ValueError(f"unknown condition {kind!r}")
    return {"description": description, "apps": {"0": victim_app, "1": aggressor_app}}


def build() -> dict[str, Any]:
    """The complete config as a dict."""
    experiments: dict[str, Any] = {}
    for number, label, size, human in CEILINGS:
        name, body = _ceiling(number, label, size, human)
        experiments[name] = body
    number = 3
    for size, label, human, iterations, warmup in SIZES:
        for kind in CONDITIONS:
            name = f"e{number:02d}_victim_{label}_{kind}"
            experiments[name] = _condition(kind, size, human, iterations, warmup)
            number += 1
    return {
        "schema_version": 2,
        "global_options": {
            "name": "nplb_3node",
            "exclusive": True,
            "minruns": 5,
            "maxruns": 6,
            "timeout": 600.0,
            "walltime": "01:30:00",
            "layout": {
                "groups": {
                    "A": {"nodes": 1, "switch": "switch1"},
                    "B": {"nodes": 1, "switch": "switch2"},
                    "C": {"nodes": 1, "switch": "switch2"},
                },
                "switches": {"switch2": {"from": "switch1", "distance": "near"}},
                "strict": True,
                "idle_wait": 0,
            },
        },
        "experiments": experiments,
    }


def render() -> str:
    """The config file text, ready to commit."""
    return json.dumps(build(), indent=2) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="output file path")
    args = parser.parse_args(argv)
    args.out.write_text(render())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
