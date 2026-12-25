"""Parsing an app's placement keys: `ppn`, `cpus`, `env` and `nics`, and reading `--exclusive` (ADR-033).

Pure. Every error is a `ValueError`; callers add where it happened. `placement` re-exports these names,
so existing imports keep working.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping, Sequence
from typing import Any

from crab.core.execution.settings import ExecutionSettings, check_dropped_keys

_GPU_PPN = re.compile(r"gpus(?:/([0-9]+))?")


def parse_ppn(value: object) -> int:
    """A ranks-per-node value: an integer or an integer string, at least 1.

    Raises:
        ValueError: anything else (null, a float, a bool, an unresolved `{var}` token).
    """
    text = str(value).strip()
    if not re.fullmatch(r"\+?[0-9]+", text) or int(text) < 1:
        raise ValueError(f"ppn must be a positive integer, got {value!r}")
    return int(text)


def is_gpu_ppn(value: object) -> bool:
    """Whether `value` is the `gpus` or `gpus/N` form of `ppn`."""
    return isinstance(value, str) and _GPU_PPN.fullmatch(value.strip()) is not None


def _gpu_share(value: str) -> int:
    """The N of `gpus/N` (1 for plain `gpus`), at least 1."""
    match = _GPU_PPN.fullmatch(value.strip())
    assert match is not None
    share = int(match.group(1)) if match.group(1) is not None else 1
    if share < 1:
        raise ValueError(f"ppn {value!r} must name a number of GPUs per rank of at least 1")
    return share


def resolve_ppn(value: object, gpus: int | None = None) -> int:
    """Resolve a ranks-per-node value, expanding the `gpus` forms against a node's GPU count.

    An integer or integer string is returned as is. `"gpus"` is one rank per GPU and
    `"gpus/N"` one rank per N GPUs, so both need the node's GPU count.

    Args:
        value: the `ppn` as the config or an app gives it.
        gpus: the GPU count of the preset's topology, or None/0 when the preset has no GPU facts.

    Raises:
        ValueError: the value is not a positive integer or a `gpus` form, the form needs GPU
            facts the preset does not have, or N does not divide the GPU count.
    """
    if not is_gpu_ppn(value):
        return parse_ppn(value)
    share = _gpu_share(str(value))
    if not gpus:
        raise ValueError(
            f"ppn {value!r} needs the GPUs of the preset's topology, but the preset lists none"
        )
    if gpus % share:
        raise ValueError(
            f"ppn {value!r}: {share} must divide the node's {gpus} GPU(s) listed by the preset"
        )
    return gpus // share


def gpu_count_of(settings: ExecutionSettings) -> int | None:
    """The preset topology's GPU count, or None when the preset has no topology."""
    return len(settings.topology.gpus) if settings.topology is not None else None


def check_ppn_value(value: object) -> None:
    """Raise unless `value` is a positive integer or a well-formed `gpus` form.

    The form is checked without resolving it, for callers that have no preset GPU facts.
    """
    if is_gpu_ppn(value):
        _gpu_share(str(value))
        return
    parse_ppn(value)


def app_ppn(
    app_cfg: Mapping[str, Any], exp_opts: Mapping[str, Any], gpus: int | None = None
) -> int:
    """An app's ranks per node: its own `ppn`, else the experiment's, else 1.

    `exp_opts` is the experiment's options, `global_options` overlaid by its `local_options`.
    `gpus` is the preset topology's GPU count, needed for the `gpus` forms of `ppn`.

    Raises:
        ValueError: the value that applies is not a positive integer or a `gpus` form that
            resolves against `gpus` (see `parse_ppn` and `resolve_ppn`).
    """
    return resolve_ppn(app_cfg.get("ppn", exp_opts.get("ppn", 1)), gpus)


def parse_cpus(text: object, where: str) -> tuple[int, ...]:
    """Parse "0-3,8" into the sorted cores (0, 1, 2, 3, 8).

    Raises:
        ValueError: `text` is not a string of comma-separated `N` or `A-B` (A <= B) items, or
            a core appears twice.
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError(f"{where}: cpus must be a core list such as '0-3,8', got {text!r}")
    cores: list[int] = []
    for item in text.split(","):
        item = item.strip()
        single = re.fullmatch(r"[0-9]+", item)
        span = re.fullmatch(r"([0-9]+)-([0-9]+)", item)
        if single:
            cores.append(int(item))
        elif span and int(span[1]) <= int(span[2]):
            cores.extend(range(int(span[1]), int(span[2]) + 1))
        else:
            raise ValueError(
                f"{where}: cpus {text!r} has the invalid item {item!r}; "
                "use N or A-B (A <= B), comma-separated"
            )
    if len(set(cores)) != len(cores):
        raise ValueError(f"{where}: cpus {text!r} lists a core more than once")
    return tuple(sorted(cores))


def parse_app_env(value: object, where: str) -> dict[str, str]:
    """An app's `env`: an object of strings, without the dropped `CRAB_*` launch keys.

    Raises:
        ValueError: `value` is not an object of strings, holds a dropped key, or has a key that
            is not a shell variable name (the app script exports it).
    """
    if not isinstance(value, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in value.items()
    ):
        raise ValueError(f"{where}: must be an object of strings, got {value!r}")
    check_dropped_keys(value, where)
    for key in value:
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            raise ValueError(f"{where}: key {key!r} is not a valid shell variable name")
    return dict(value)


def parse_app_nics(value: object, where: str) -> tuple[str, ...]:
    """An app's `nics`: a non-empty list of NIC device names such as "mlx5_0:1", kept in order.

    Raises:
        ValueError: `value` is not a non-empty list, or an item is not a string of letters,
            digits and `_ . : -` (the launch script puts it in `UCX_NET_DEVICES` unquoted).
    """
    if not isinstance(value, list) or not value:
        raise ValueError(
            f'{where}: must be a non-empty list of NIC device names such as "mlx5_0:1", '
            f"got {value!r}"
        )
    for item in value:
        if not isinstance(item, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]+", item):
            raise ValueError(
                f"{where}: {item!r} is not a NIC device name (letters, digits, _ . : - only)"
            )
    return tuple(value)


def parse_app_gpus(value: object, where: str) -> tuple[int, ...]:
    """An app's `gpus`: a non-empty list of GPU indexes, kept in order.

    Raises:
        ValueError: `value` is not a non-empty list of non-negative integers.
    """
    if not isinstance(value, list) or not value:
        raise ValueError(
            f"{where}: must be a non-empty list of GPU indexes such as [0, 1], got {value!r}"
        )
    for item in value:
        if type(item) is not int or item < 0:
            raise ValueError(f"{where}: {item!r} is not a GPU index (a non-negative integer)")
    return tuple(value)


def directive_key(directive: str) -> str:
    """The option name of one sbatch directive, without dashes; "" when it names none.

    `--nodes=4` and `--nodes 4` give `nodes`; `-N 4` and the attached `-N4` give `N`.
    """
    words = directive.split()
    if not words:
        return ""
    name = words[0].split("=")[0]
    if name.startswith("-") and not name.startswith("--"):
        return name[1:2]
    return name.lstrip("-")


def has_sbatch_option(sbatch_directives: Sequence[Any], names: Collection[str]) -> bool:
    """True when one of the options `names` (without dashes) is among the directives.

    Each source is the list or the dict form; a dict entry whose value is False does not count.
    """
    for source in sbatch_directives:
        if isinstance(source, dict):
            if any(str(k).lstrip("-") in names and v is not False for k, v in source.items()):
                return True
        elif isinstance(source, list):
            for raw in source:
                if directive_key(str(raw)) in names:
                    return True
    return False


def has_exclusive(sbatch_directives: Sequence[Any]) -> bool:
    """True when `--exclusive` is among the directives (list or dict form of each source)."""
    return has_sbatch_option(sbatch_directives, {"exclusive"})
