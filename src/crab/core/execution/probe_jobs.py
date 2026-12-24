"""What a probe job asks Slurm for: the node, the partition and the directives (ADR-054).

Pure. A probe job is one whole node for two minutes, under the preset's account and partition
rules, and pinned to a node of the hardware kind it measures.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from crab.core.allocation.node_kinds import NodeKind

WALLTIME = "00:02:00"
MINUTES = 2
NAME_PREFIX = "crab_probe_"
# States a job pinned to a node can still start on, best first.
_USABLE_STATES = ("idle", "mixed", "allocated")
# Preset directives a probe job replaces or cannot keep: its own shape, placement, time and name.
_DROPPED = {
    "t": "time",
    "N": "nodes",
    "n": "ntasks",
    "w": "nodelist",
    "J": "job-name",
    "C": "constraint",
    "c": "cpus-per-task",
    "o": "output",
    "e": "error",
    "a": "array",
    "d": "dependency",
    "G": "gpus",
}
_DROPPED_LONG = frozenset(_DROPPED.values()) | {
    "exclusive",
    "oversubscribe",
    "gres",
    "gpus-per-node",
    "gpus-per-task",
    "ntasks-per-node",
    "mem",
    "mem-per-cpu",
    "mem-per-gpu",
    "begin",
    "time-min",
}
_SHORT = {"p": "partition", "q": "qos", "A": "account"}


def option_of(directive: str) -> tuple[str, str]:
    """A directive such as ``--partition=a``, ``-p a`` or ``-pa`` as (long name, value)."""
    text = str(directive).strip()
    if text.startswith("--"):
        name, _, value = re.sub(r"^(--[^=\s]+)\s+", r"\1=", text)[2:].partition("=")
        return name, value.strip()
    short, value = text.lstrip("-")[:1], text.lstrip("-")[1:].lstrip("= ").strip()
    return _SHORT.get(short, _DROPPED.get(short, short)), value


def preset_partitions(sbatch: Iterable[str]) -> tuple[str, ...]:
    """The partitions the preset's directives name (the last directive wins)."""
    names: tuple[str, ...] = ()
    for directive in sbatch:
        name, value = option_of(directive)
        if name == "partition":
            names = tuple(part for part in value.split(",") if part)
    return names


@dataclass(frozen=True)
class OpenPartitions:
    """What a plain `sinfo` lists to the user: the partitions, the default one and their nodes."""

    names: frozenset[str]
    default: str | None
    nodes: frozenset[str]


def example_node(kind: NodeKind, open_parts: OpenPartitions | None) -> tuple[str | None, bool]:
    """A node of the kind to measure and whether it is idle: an idle one the user may use,
    else one that will free up; (None, False) when every one is closed or down."""
    reachable = [h for h in kind.hosts if open_parts is None or h in open_parts.nodes]
    for state in _USABLE_STATES:
        for host in reachable:
            if kind.states[host] == state:
                return host, state == "idle"
    return None, False


class NoPartition(ValueError):
    """No partition open to the user holds the node."""


def choose_partition(
    kind: NodeKind, node: str, preset: Sequence[str], open_parts: OpenPartitions | None
) -> str | None:
    """The partition a probe job on `node` must name, or None to leave the preset's (or the
    cluster's default).

    Raises:
        NoPartition: no partition open to the user holds the node.
    """
    holding = [
        name
        for name, hosts in kind.partitions.items()
        if node in hosts and (open_parts is None or name in open_parts.names)
    ]
    if not holding:
        raise NoPartition("no partition open to you holds a node of this kind")
    default = open_parts.default if open_parts is not None else None
    if any(name in holding for name in preset) or (not preset and default in holding):
        return None
    return default if default in holding else sorted(holding)[0]


def probe_job_options(
    kind: NodeKind,
    node: str,
    partition: str | None,
    sbatch: Sequence[str],
    header: Sequence[str],
) -> dict[str, object]:
    """The `global_options` `SlurmScheduler.submit` takes for one probe job.

    The preset's account, QOS and other directives stay; its QOS goes when the job has to name
    another partition, as a QOS is often tied to one.
    """
    kept = []
    for directive in sbatch:
        name, _ = option_of(directive)
        if name in _DROPPED_LONG or (partition is not None and name in ("partition", "qos")):
            continue
        kept.append(str(directive))
    own = [
        f"--job-name={NAME_PREFIX}{kind.id}",
        f"--time={WALLTIME}",
        f"--nodelist={node}",
        "--exclusive",
    ]
    if kind.gpus:
        # Some sites give an exclusive job no GPU unless it asks.
        own.append(f"--gres=gpu:{kind.gpus}")
    if partition is not None:
        own.append(f"--partition={partition}")
    return {
        "numnodes": 1,
        "ppn": 1,
        "system_sbatch": kept,
        "system_header": list(header),
        "sbatch_directives": own,
    }
