"""Expand Slurm hostlist strings into host names.

A hostlist such as ``node[001-003,007],gpu01`` becomes the list
``["node001", "node002", "node003", "node007", "gpu01"]``. Ranges keep the zero padding
of their first number, commas only split entries outside brackets, and the order is kept.
"""

from __future__ import annotations

import re

# One host expression: text, a bracketed list, then more text (which may hold more brackets).
_BRACKET = re.compile(r"^(.*?)\[([^\[\]]+)\](.*)$", re.DOTALL)
# A numeric range inside a bracket: "001-003", with an optional ":step".
_RANGE = re.compile(r"^(\d+)-(\d+)(?::(\d+))?$")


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
