"""Node hardware profiles and states from one grouped `sinfo` call.

`sinfo -h -e -o '%N|%f|%G|%c|%m|%P|%T'` prints one line per group of nodes that share the
same features, GRES, CPUs, memory, partition and state, with the hosts as a hostlist. This
module parses that text with no IO: it merges the lines by host into hardware profiles and
buckets the hosts by state.
"""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass

from crab.core.allocation.fabric import NodeProfile
from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist, natural_key

# State buckets in display order.
STATE_BUCKETS = ("idle", "mixed", "allocated", "reserved", "drained", "down", "off", "other")

SINFO_FIELDS = 7

# What `sinfo` and `scontrol show node` print on stderr when the site's `PrivateData` hides nodes.
_DENIED_TEXT = "Access/permission denied"

_FLAG_CHARS = "*~#!%$@^-+?"
_PAREN = re.compile(r"\([^)]*\)")

_BUCKET_BY_NAME = {
    "idle": "idle",
    "mixed": "mixed",
    "mix": "mixed",
    "allocated": "allocated",
    "alloc": "allocated",
    "completing": "allocated",
    "comp": "allocated",
    "reserved": "reserved",
    "resv": "reserved",
    "maint": "reserved",
    # backfill keeps an idle node for a waiting job: nothing runs on it and nobody reserved it
    "planned": "idle",
    "plnd": "idle",
    "drained": "drained",
    "drain": "drained",
    "draining": "drained",
    "drng": "drained",
    "down": "down",
    "fail": "down",
    "failing": "down",
    "inval": "down",
    "unknown": "down",
    "unk": "down",
    "no_respond": "down",
    "powered_down": "off",
    "power_down": "off",
    "powering_down": "off",
    "powering_up": "off",
}


class NodeFactsHidden(subprocess.SubprocessError):
    """The site's Slurm hides node details from users (`PrivateData=nodes`).

    Raised by the scheduler's node reads when the command was refused with "Access/permission
    denied", so callers can tell it from a missing or failing `sinfo`. It is a `SubprocessError`:
    a handler that treats every failed command alike still catches it.
    """


def is_denied(error: subprocess.CalledProcessError) -> bool:
    """Whether a failed `sinfo` or `scontrol show node` was refused by `PrivateData`.

    The only place that reads the denial text: it looks at the command's stderr.
    """
    stderr = error.stderr
    return isinstance(stderr, str) and _DENIED_TEXT in stderr


@dataclass(frozen=True)
class NodeFacts:
    """What one `sinfo` call says about the nodes.

    ``profiles`` are the distinct hardware profiles; ``states`` maps a state bucket (one of
    ``STATE_BUCKETS``, empty buckets absent) to the compressed hostlist of its nodes.
    """

    profiles: tuple[NodeProfile, ...]
    states: dict[str, str]


@dataclass(frozen=True)
class _Hardware:
    """The hardware columns of one sinfo line."""

    features: tuple[str, ...]
    gpus: int
    gpu_type: str | None
    cpus: int | None
    memory_mb: int | None


def state_bucket(raw: str) -> str:
    """Map a raw `sinfo` node state to one of ``STATE_BUCKETS``.

    A trailing ``*`` (not responding) is ``down`` and a ``~`` flag (powered off) is ``off``;
    other trailing flag characters are ignored. A compound state such as ``idle+drain`` is
    ``drained`` when any part drains, else its first part decides. An unknown state is
    ``other``.

    Args:
        raw: the state text, e.g. ``mixed``, ``idle~`` or ``idle+drain``.
    """
    text = raw.strip().lower()
    stripped = text.rstrip(_FLAG_CHARS)
    flags = text[len(stripped) :]
    if "*" in flags:
        return "down"
    if "~" in flags:
        return "off"
    parts = [part for part in stripped.split("+") if part]
    if not parts:
        return "other"
    if any(_BUCKET_BY_NAME.get(part) == "drained" for part in parts):
        return "drained"
    return _BUCKET_BY_NAME.get(parts[0], "other")


def parse_sinfo_facts(text: str) -> NodeFacts:
    """Parse grouped `sinfo` output into node profiles and a state-to-hostlist map.

    Columns are ``%N|%f|%G|%c|%m|%P|%T`` (hostlist, features, GRES, CPUs, memory MB,
    partition, state); extra columns are ignored. Blank lines, lines with fewer than
    seven fields and lines whose hostlist does not parse are skipped. A host on several
    lines keeps the hardware and state of its first line and gains every partition. A
    profile is one distinct (features, gpus, gpu type, cpus, memory, partitions) tuple,
    numbered ``p0``, ``p1``, ... in the natural order of its first host.

    Args:
        text: the output of the `sinfo` call.
    """
    hardware: dict[str, _Hardware] = {}
    partitions: dict[str, set[str]] = {}
    buckets: dict[str, list[str]] = {}
    for line in text.splitlines():
        fields = line.split("|")
        if len(fields) < SINFO_FIELDS:
            continue
        try:
            hosts = expand_hostlist(fields[0].strip())
        except ValueError:
            continue
        gpus, gpu_type = _parse_gres(fields[2])
        record = _Hardware(
            features=_parse_features(fields[1]),
            gpus=gpus,
            gpu_type=gpu_type,
            cpus=_parse_number(fields[3]),
            memory_mb=_parse_number(fields[4]),
        )
        names = {name.strip().rstrip("*") for name in fields[5].split(",")}
        names.discard("")
        bucket = state_bucket(fields[6])
        for host in hosts:
            if host in hardware:
                partitions[host].update(names)
                continue
            hardware[host] = record
            partitions[host] = set(names)
            buckets.setdefault(bucket, []).append(host)
    return NodeFacts(
        profiles=_build_profiles(hardware, partitions),
        states={
            name: compress_hostlist(buckets[name]) for name in STATE_BUCKETS if name in buckets
        },
    )


def _build_profiles(
    hardware: dict[str, _Hardware], partitions: dict[str, set[str]]
) -> tuple[NodeProfile, ...]:
    """Group hosts by identical hardware and partitions into profiles p0, p1, ..."""
    groups: dict[tuple[_Hardware, tuple[str, ...]], list[str]] = {}
    for host, record in hardware.items():
        groups.setdefault((record, tuple(sorted(partitions[host]))), []).append(host)
    ordered = sorted(groups.items(), key=lambda item: natural_key(min(item[1], key=natural_key)))
    profiles: list[NodeProfile] = []
    for index, ((record, parts), hosts) in enumerate(ordered):
        profiles.append(
            NodeProfile(
                id=f"p{index}",
                hosts=compress_hostlist(hosts),
                cpus=record.cpus,
                memory_mb=record.memory_mb,
                gpus=record.gpus,
                gpu_type=record.gpu_type,
                features=record.features,
                partitions=parts,
                source="sinfo",
            )
        )
    return tuple(profiles)


def _parse_features(raw: str) -> tuple[str, ...]:
    """The sorted, de-duplicated feature names; ``(null)`` and blank give none."""
    text = raw.strip()
    if text in ("", "(null)"):
        return ()
    return tuple(sorted({item.strip() for item in text.split(",") if item.strip()}))


def _parse_number(raw: str) -> int | None:
    """A sinfo number such as ``32`` or ``512000+``; None when it is not a number."""
    text = raw.strip().rstrip("+")
    return int(text) if text.isdigit() else None


def _parse_gres(raw: str) -> tuple[int, str | None]:
    """The GPU count and type from a GRES string such as ``gpu:a100:4(S:0-1)``.

    The count sums every ``gpu`` item; the type is the first one an item names. Other
    GRES (``nvme:1``) and ``(null)`` count no GPU.
    """
    count = 0
    gpu_type: str | None = None
    for item in _split_gres(raw):
        pieces = _PAREN.sub("", item).strip().split(":")
        name = pieces[0].removeprefix("gres/")
        if name != "gpu":
            continue
        rest = pieces[1:]
        if rest and rest[-1].isdigit():
            count += int(rest[-1])
            rest = rest[:-1]
        else:
            count += 1
        if gpu_type is None and rest and rest[0]:
            gpu_type = rest[0]
    return count, gpu_type


def _split_gres(raw: str) -> list[str]:
    """Split a GRES string on commas that are not inside parentheses."""
    items: list[str] = []
    depth = 0
    start = 0
    for i, char in enumerate(raw):
        if char == "(":
            depth += 1
        elif char == ")":
            depth = max(depth - 1, 0)
        elif char == "," and depth == 0:
            items.append(raw[start:i])
            start = i + 1
    items.append(raw[start:])
    return [item.strip() for item in items if item.strip()]
