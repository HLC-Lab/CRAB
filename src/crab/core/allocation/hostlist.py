"""Expand and compress Slurm hostlist strings.

A hostlist such as ``node[001-003,007],gpu01`` becomes the list
``["node001", "node002", "node003", "node007", "gpu01"]``. Ranges keep the zero padding
of their first number, commas only split entries outside brackets, and the order is kept.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

# One host expression: text, a bracketed list, then more text (which may hold more brackets).
_BRACKET = re.compile(r"^(.*?)\[([^\[\]]+)\](.*)$", re.DOTALL)
# A numeric range inside a bracket: "001-003", with an optional ":step".
_RANGE = re.compile(r"^(\d+)-(\d+)(?::(\d+))?$")
# A host name: its prefix, last run of digits, and suffix (no digits after the run).
_HOST = re.compile(r"^(.*?)(\d+)(\D*)$")
# Digit runs, kept by split() so natural_key can compare them as numbers.
_DIGIT_RUNS = re.compile(r"(\d+)")


def expand_hostlist(s: str) -> list[str]:
    """Return the host names in a Slurm hostlist string, in the order given.

    Raises:
        ValueError: if a bracket is unbalanced, a range is empty, descending or has a
            step below 1, or a top-level entry is empty.
    """
    if not s:
        return []
    names: list[str] = []
    for entry in _split_top_level(s):
        if not entry:
            raise ValueError(f"malformed hostlist {s!r}: empty entry")
        names.extend(_expand_entry(entry))
    return names


def _split_top_level(s: str) -> list[str]:
    """Split on commas that are not inside brackets."""
    parts: list[str] = []
    depth = 0
    start = 0
    for i, char in enumerate(s):
        if char == "[":
            depth += 1
        elif char == "]":
            depth -= 1
            if depth < 0:
                raise ValueError(f"malformed hostlist {s!r}: unbalanced brackets")
        elif char == "," and depth == 0:
            parts.append(s[start:i])
            start = i + 1
    if depth != 0:
        raise ValueError(f"malformed hostlist {s!r}: unbalanced brackets")
    parts.append(s[start:])
    return parts


def _expand_entry(entry: str) -> list[str]:
    """Expand the first bracket of one host expression, then recurse on the rest."""
    match = _BRACKET.match(entry)
    if match is None:
        if "[" in entry or "]" in entry:
            raise ValueError(f"malformed hostlist {entry!r}: unbalanced brackets")
        return [entry]
    prefix, body, suffix = match.groups()
    names: list[str] = []
    for part in body.split(","):
        if not part:
            raise ValueError(f"malformed hostlist {entry!r}: empty range")
        names.extend(_expand_part(prefix, part, suffix))
    return names


def _expand_part(prefix: str, part: str, suffix: str) -> list[str]:
    """Expand one bracket item: a numeric range or a plain piece of the name."""
    match = _RANGE.match(part)
    if match is None:
        return _expand_entry(f"{prefix}{part}{suffix}")
    first_text, last_text, step_text = match.groups()
    first, last = int(first_text), int(last_text)
    step = int(step_text) if step_text else 1
    if step < 1:
        raise ValueError(f"malformed hostlist range {part!r}: step must be at least 1")
    if last < first:
        raise ValueError(f"malformed hostlist range {part!r}: end is below start")
    width = len(first_text)
    names: list[str] = []
    for value in range(first, last + 1, step):
        names.extend(_expand_entry(f"{prefix}{value:0{width}d}{suffix}"))
    return names


def compress_hostlist(hosts: Iterable[str]) -> str:
    """Compress host names into a canonical Slurm hostlist string.

    Hosts with the same prefix and suffix share one bracket. Inside a group, a run
    starts at an item whose digit text sets its zero-padding width; the next item joins
    when its value follows on and its digit text equals the value formatted at that
    width. A longer run's last value is formatted at the same width, so a value wider
    than the width prints unpadded. Output groups follow prefix, suffix, value, then
    digit count; names without digits sort by their full text.

    Args:
        hosts: Host names to compress; duplicates are dropped.

    Returns:
        The compressed hostlist, or ``""`` for an empty input.

    Raises:
        ValueError: if a host name is empty or contains ``,``, ``[`` or ``]``.
    """
    records: list[tuple[str, str, int, str, str]] = []
    seen: set[str] = set()
    for host in hosts:
        if not host or any(char in host for char in ",[]"):
            raise ValueError(f"invalid host name {host!r}")
        if host in seen:
            continue
        seen.add(host)
        match = _HOST.match(host)
        if match is None:
            records.append((host, "", -1, "", host))
        else:
            prefix, digits, suffix = match.groups()
            records.append((prefix, suffix, int(digits), digits, host))
    records.sort(key=lambda record: (record[0], record[1], record[2], len(record[3])))
    parts: list[str] = []
    i = 0
    while i < len(records):
        if records[i][2] == -1:
            parts.append(records[i][4])
            i += 1
            continue
        prefix, suffix = records[i][0], records[i][1]
        items: list[tuple[int, str]] = []
        while i < len(records) and (records[i][0], records[i][1]) == (prefix, suffix):
            items.append((records[i][2], records[i][3]))
            i += 1
        parts.append(_compress_group(prefix, suffix, items))
    return ",".join(parts)


def _compress_group(prefix: str, suffix: str, items: list[tuple[int, str]]) -> str:
    """Compress the (value, digits) items sharing one prefix and suffix."""
    if len(items) == 1:
        return f"{prefix}{items[0][1]}{suffix}"
    runs: list[str] = []
    start_value, start_text = items[0]
    prev_value = start_value
    width = len(start_text)
    for value, digits in items[1:]:
        if value == prev_value + 1 and digits == f"{value:0{width}d}":
            prev_value = value
            continue
        runs.append(_format_run(start_value, start_text, prev_value, width))
        start_value, start_text, prev_value = value, digits, value
        width = len(digits)
    runs.append(_format_run(start_value, start_text, prev_value, width))
    return f"{prefix}[{','.join(runs)}]{suffix}"


def _format_run(start: int, first: str, end: int, width: int) -> str:
    """Format one run as its first text or ``first-last`` at the given width."""
    if start == end:
        return first
    return f"{first}-{end:0{width}d}"


def natural_key(text: str) -> tuple[tuple[int, int | str], ...]:
    """Sort key that orders digit runs by value, so ``node2`` precedes ``node10``."""
    parts: list[tuple[int, int | str]] = []
    for piece in _DIGIT_RUNS.split(text):
        if not piece:
            continue
        parts.append((1, int(piece)) if piece.isdigit() else (0, piece))
    return tuple(parts)
