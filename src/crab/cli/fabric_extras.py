"""`crab fabric --pulse` and `crab fabric --forecast`: their flags and their short text summaries.

The answers come from `crab.cli.contract` (`gather_pulse`, `gather_forecast`); this module only
registers the flags on the `fabric` parser and prints the human form.
"""

from __future__ import annotations

import argparse
from typing import Any

# The flags that shape a forecast, as (argparse dest, option string): refused without --forecast.
_FORECAST_FLAGS = (
    ("config", "--config"),
    ("nodes", "--nodes"),
    ("gpus_per_node", "--gpus-per-node"),
    ("time", "--time"),
    ("qos", "--qos"),
    ("account", "--account"),
    ("partition", "--partition"),
    ("exclusive", "--exclusive"),
)


def add_pulse_and_forecast(parser: argparse.ArgumentParser, mode: Any) -> None:
    """Put `--pulse` and `--forecast` in the mutually exclusive `mode` group of `parser`, and the
    forecast's own flags on `parser`."""
    mode.add_argument(
        "--pulse",
        action="store_true",
        help=(
            "Print the machine's pulse: whole-machine job counters (sdiag) and each partition's "
            "totals (scontrol show partition). Readable by a plain user on a site that hides "
            "jobs and nodes."
        ),
    )
    mode.add_argument(
        "--forecast",
        action="store_true",
        help=(
            "Print where and when a job shape would start (sbatch --test-only; submits nothing). "
            "Shape: --config and/or the flags below."
        ),
    )
    parser.add_argument(
        "--config",
        default=None,
        metavar="FILE",
        help="With --forecast: take the shape from this run config (its global_options).",
    )
    parser.add_argument("--nodes", type=int, default=None, help="With --forecast: node count.")
    parser.add_argument(
        "--gpus-per-node",
        type=int,
        default=None,
        metavar="N",
        help="With --forecast: GPUs per node (--gres=gpu:N).",
    )
    parser.add_argument(
        "--time", default=None, metavar="LIMIT", help="With --forecast: time limit, as Slurm's -t."
    )
    parser.add_argument("--qos", default=None, help="With --forecast: QoS.")
    parser.add_argument("--account", default=None, help="With --forecast: account.")
    parser.add_argument("--partition", default=None, help="With --forecast: partition.")
    parser.add_argument(
        "--exclusive",
        action="store_true",
        default=None,
        help="With --forecast: ask for whole nodes.",
    )


def stray_forecast_flag(args: argparse.Namespace) -> str | None:
    """The first forecast flag that was given without `--forecast`, or None."""
    if args.forecast:
        return None
    for dest, option in _FORECAST_FLAGS:
        if getattr(args, dest) is not None:
            return option
    return None


def forecast_kwargs(args: argparse.Namespace) -> dict[str, Any]:
    """The `gather_forecast` keyword arguments of a parsed `crab fabric --forecast` command line."""
    return {
        "preset": args.preset,
        "config": args.config,
        "nodes": args.nodes,
        "gpus_per_node": args.gpus_per_node,
        "time": args.time,
        "qos": args.qos,
        "account": args.account,
        "partition": args.partition,
        "exclusive": args.exclusive,
    }


def pulse_human(d: dict[str, Any]) -> None:
    """Print the short summary of a `crab fabric --pulse` answer."""
    if "error" in d:
        return
    if d.get("available") is False:
        print(f"pulse unavailable: {d.get('note', 'n/a')}")
        return
    pulse = d["pulse"]
    if pulse is None:
        print(f"pulse: unavailable ({d['reasons'].get('pulse', 'unknown reason')})")
    else:
        print(f"running: {pulse['running']}, pending: {pulse['pending']}")
        print(
            f"started: {pulse['started']}, completed: {pulse['completed']}, "
            f"failed: {pulse['failed']}, canceled: {pulse['canceled']} (since {pulse['since']})"
        )
        backfill = pulse["backfill"]
        if backfill is not None:
            print(
                f"backfill: last cycle {backfill['last_cycle_us']} us, "
                f"queue length {backfill['last_queue_length']}"
            )
    partitions = d["partitions"]
    if partitions is None:
        print(f"partitions: unavailable ({d['reasons'].get('partitions', 'unknown reason')})")
        return
    print("partitions:")
    for part in partitions:
        gpus = "?" if part["gpus"] is None else part["gpus"]
        print(
            f"  {part['name']:<16} {part['state'] or '?':<6} nodes={part['nodes']} "
            f"cpus={part['cpus']} gpus={gpus} max time={part['max_time']}"
        )


def forecast_human(d: dict[str, Any]) -> None:
    """Print the short summary of a `crab fabric --forecast` answer."""
    if "error" in d:
        return
    if d.get("available") is False:
        print(f"forecast unavailable: {d.get('note', 'n/a')}")
        return
    if d["refused"] is not None:
        print(f"refused: {d['refused']}")
        return
    print(f"start: {d['start']}")
    print(f"nodes: {d['hostlist']} ({len(d['nodes'])})")
    print(f"partition: {d['partition']}, processors: {d['processors']}")
