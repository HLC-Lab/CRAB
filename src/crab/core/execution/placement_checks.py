"""Placement of one experiment on paper, before anything runs (ADR-033).

Runs the real NodeAllocator and `place_experiment` without a job, so the pre-submit check can
refuse a config the run would refuse. Every error is a `ValueError`.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, cast

from crab.core.allocation.allocator import NodeAllocator
from crab.core.allocation.layout import group_counts, parse_layout, resolve
from crab.core.execution.launcher.srun import flag_words, is_cpu_bind
from crab.core.execution.placement import app_ppn, place_experiment
from crab.core.execution.placement_parse import gpu_count_of
from crab.core.execution.settings import ExecutionSettings, resolve_launcher


class _Slot:
    """Stands in for an app so the real allocator can be run on paper."""

    def __init__(self, partition_id: Any, start: str, on: Sequence[str] | None = None) -> None:
        self.partition_id = partition_id
        self.start_string = start
        self.on = list(on) if on is not None else None
        self.nodes: list[str] = []

    def set_nodes(self, nodes: list[str]) -> None:
        self.nodes = list(nodes)


def _effective_numnodes(global_opts: Mapping[str, Any]) -> int:
    """`numnodes`, or the sum of a layout's groups when every one gives a count."""
    value = global_opts.get("numnodes")
    if value is not None:
        return int(value)
    layout = parse_layout(cast(dict[str, Any], global_opts.get("layout")), "global_options")
    return sum(group_counts(layout, None).values())


def _without_labels(raw: dict[str, Any]) -> dict[str, Any]:
    """A copy of a `layout` block with every switch label and rule removed."""
    stripped = {key: value for key, value in raw.items() if key != "switches"}
    stripped["groups"] = {
        name: {key: value for key, value in group.items() if key != "switch"}
        for name, group in raw["groups"].items()
    }
    return stripped


def layout_placement(
    global_opts: Mapping[str, Any], node_list: Sequence[str]
) -> dict[str, list[str]] | None:
    """The layout's group -> hosts on `node_list`, or None when the config has no layout.

    Labels are dropped before resolving: the pre-submit checks only need each app's node
    count and overlap, and the real placement is checked and used at job start.
    """
    raw = global_opts.get("layout")
    if raw is None:
        return None
    layout = parse_layout(cast(dict[str, Any], raw), "global_options")
    counts = group_counts(layout, _effective_numnodes(global_opts))
    stripped = parse_layout(_without_labels(raw), "global_options")
    return resolve(stripped, counts, list(node_list), None).groups


def allocate_on_paper(
    allocation: dict[str, Any],
    partitions: list[Any],
    starts: list[str],
    node_list: list[str],
    placement: Mapping[str, Sequence[str]] | None = None,
    ons: Sequence[Sequence[str] | None] | None = None,
) -> list[list[str]]:
    """The nodes of each app, from the same NodeAllocator call as ExperimentRunner.setup."""
    groups = list(ons) if ons is not None else [None] * len(partitions)
    slots = [_Slot(p, s, on) for p, s, on in zip(partitions, starts, groups, strict=True)]
    NodeAllocator.allocate_experiment(slots, node_list, allocation, placement=placement)
    return [s.nodes for s in slots]


def check_experiment(
    exp: str,
    apps: Mapping[str, Mapping[str, Any]],
    allocation: dict[str, Any],
    global_opts: Mapping[str, Any],
    settings: ExecutionSettings,
    launcher: str | None = None,
    local_options: Mapping[str, Any] | None = None,
) -> list[str]:
    """Run the placement of one experiment on paper; return its warnings or raise.

    `apps` is the experiment's `apps` object, `allocation` its allocation as the experiment sees
    it, `launcher` the experiment's own `launcher` option (the preset's when None; a receipt's
    override is not known before submit), `local_options` its own options, which override
    `global_opts` for `ppn`. An explicit `cpus` under the direct launcher, which does not bind to
    it, is warned about once per app; under srun, a `--cpu-bind` flag that CRAB's binding replaces
    (a co-run app or a `cpus`) is warned about once. Skipped (returns no warnings) when `numnodes` or an
    app's `ppn` is missing or not a number, as the allocation checks skip it.

    Raises:
        ValueError: as `place_experiment`.
    """
    exp_opts = {**global_opts, **(local_options or {})}
    keys = sorted(apps.keys(), key=lambda x: int(x) if x.isdigit() else x)  # runner.py order
    configs = [apps[k] for k in keys]
    gpus = gpu_count_of(settings)
    try:
        numnodes = _effective_numnodes(global_opts)
        for cfg in configs:
            app_ppn(cfg, exp_opts, gpus)
    except (KeyError, TypeError, ValueError):
        return []
    if settings.scheduler == "local":
        node_list = [host.name for host in settings.hosts][:numnodes]
    else:
        node_list = [f"n{i}" for i in range(numnodes)]
    placement = layout_placement(global_opts, node_list)
    app_nodes = allocate_on_paper(
        allocation,
        [cfg.get("partition") or None for cfg in configs],
        [str(cfg.get("start", "0")) for cfg in configs],
        node_list,
        placement=placement,
        ons=[cfg.get("on") for cfg in configs],
    )
    placed = place_experiment(
        exp, keys, configs, app_nodes, allocation, exp_opts, settings, node_list, global_opts
    )
    effective = launcher or settings.launcher
    ignored = [
        f"experiment {exp}: app {key}: {_core_key(cfg)} has no effect with the {effective} launcher; "
        "only mpirun binds to an explicit core list"
        for key, cfg in zip(keys, configs, strict=True)
        if _core_key(cfg) and effective == "direct"
    ]
    binds = any(placed.co_run) or any(_core_key(cfg) for cfg in configs)
    return (
        placed.warnings
        + ignored
        + (_cpu_bind_note(exp, exp_opts, settings, launcher) if binds else [])
    )


def _core_key(cfg: Mapping[str, Any]) -> str | None:
    """The key that pins this app's cores: `cpus`, `bind.cores`, or None when the launcher chooses."""
    if "cpus" in cfg:
        return "cpus"
    bind = cfg.get("bind")
    if isinstance(bind, dict) and bind.get("cores") not in (None, "launcher"):
        return "bind.cores"
    return None


def _cpu_bind_note(
    exp: str, exp_opts: Mapping[str, Any], settings: ExecutionSettings, launcher: str | None
) -> list[str]:
    """The warning that CRAB's core binding replaces a `--cpu-bind` flag of the srun launcher."""
    try:
        spec = resolve_launcher(
            settings, {**exp_opts, **({"launcher": launcher} if launcher else {})}, None
        )
    except ValueError:
        return []  # an invalid launcher is refused by the launcher checks
    for word in flag_words(spec.flags) if spec.kind == "srun" else ():
        if is_cpu_bind(word):
            return [
                f"experiment {exp}: launcher flag '{word}' is replaced by CRAB's core binding "
                "for apps that share nodes or set cpus"
            ]
    return []
