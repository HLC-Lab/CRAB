"""Pick a layout's hosts from the cluster before submitting a Slurm job.

`pick_layout_nodes` reads the switch facts (the scheduler's topology, else the preset's
`switches` map) and the usable nodes (`sinfo`, idle first), then places every group with the
same `resolve` the job-start check uses. The run then submits with an explicit `--nodelist`
when the placement is met, because Slurm's own `--switches` request may be dropped silently.
`crab validate` calls the same function read-only, so it reports the nodes a run would get.

Nothing here submits, writes a file or changes the config: the caller decides.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from typing import Any

from crab.core.allocation.layout import Layout, group_counts, parse_layout, resolve
from crab.core.allocation.topology import (
    TopologyFacts,
    facts_from_switch_map,
    parse_slurm_topology,
)
from crab.core.execution.settings import ExecutionSettings
from crab.log import CrabLogger

_UNUSABLE_READ = "could not read the cluster's nodes (sinfo):"


@dataclass(frozen=True)
class LayoutPick:
    """The hosts picked for a layout, why they were picked, and their scheduler states.

    ``facts`` names where the switch facts came from ("slurm" or "preset"), ``unavailable``
    is set when the cluster's nodes could not be read at all, and ``group_switches`` holds
    the leaf switch and the level above it of each group's first host, for the log lines.
    """

    layout: Layout
    groups: dict[str, list[str]]
    met: bool
    reasons: list[str]
    states: dict[str, str]
    facts: str | None
    group_switches: dict[str, tuple[str | None, str | None]]
    unavailable: str | None = None

    def hosts(self) -> list[str]:
        """Every picked host, group by group in the layout's order."""
        return [host for name in self.layout.groups for host in self.groups.get(name, [])]

    def nodelist(self) -> str:
        """The picked hosts as one comma-separated Slurm node list."""
        return ",".join(self.hosts())

    def all_idle(self) -> bool:
        """Whether every picked host is idle (no wait before the job starts)."""
        return all(self.states.get(host, "").lower() == "idle" for host in self.hosts())

    def busy_nodes(self) -> list[tuple[str, str]]:
        """The picked hosts that are not idle, with their states."""
        return [
            (host, self.states.get(host, "unknown"))
            for host in self.hosts()
            if self.states.get(host, "").lower() != "idle"
        ]

    def group_lines(self) -> list[str]:
        """One `layout: group A -> node001 (leaf leaf-a1, above cell-a)` line per group."""
        lines: list[str] = []
        for name in self.layout.groups:
            hosts = ",".join(self.groups.get(name, [])) or "none"
            leaf, above = self.group_switches.get(name, (None, None))
            lines.append(f"layout: group {name} -> {hosts}{_switch_text(leaf, above)}")
        return lines

    def node_note(self) -> str:
        """One line saying whether the job starts at once or waits for busy nodes."""
        if self.all_idle():
            return "layout: every picked node is idle"
        busy = ", ".join(f"{host} ({state})" for host, state in self.busy_nodes())
        return f"layout: the job will wait for busy nodes: {busy}"

    def to_json(self) -> dict[str, Any]:
        """The `<job_dir>/layout_pick.json` record."""
        return {
            "groups": {name: list(self.groups.get(name, [])) for name in self.layout.groups},
            "met": self.met,
            "reasons": list(self.reasons),
            "states": dict(self.states),
            "facts": self.facts,
        }


def pick_layout_nodes(
    scheduler: Any,
    settings: ExecutionSettings,
    global_options: dict[str, Any],
    log: CrabLogger | None = None,
) -> LayoutPick:
    """Pick the hosts of `global_options["layout"]` among the cluster's usable nodes.

    The switch facts come from the scheduler's `topology_text()` when it has any, else from the
    preset's `switches` map. The candidates are the scheduler's usable nodes limited to the
    hosts those facts know, in the scheduler's order (idle first). A layout with switch labels
    and no facts, or a cluster whose nodes cannot be read, gives an unmet pick whose reasons
    say why.

    Args:
        scheduler: a scheduler with `usable_nodes` and, under Slurm, `topology_text`.
        settings: the preset's execution settings, for the scheduler kind and the switch map.
        global_options: the job's options; `layout`, `numnodes` and the sbatch directives are
            read, never changed.
        log: receives the topology warning when `scontrol show topology` output is malformed.

    Raises:
        KeyError: `global_options` has no `layout`.
        ValueError: the `layout` block is invalid.
    """
    layout = parse_layout(global_options["layout"], "global_options")
    try:
        numnodes: int | None = int(global_options["numnodes"])
    except (KeyError, TypeError, ValueError):
        numnodes = None

    try:
        counts = group_counts(layout, numnodes)
    except ValueError as error:
        return _unmet(layout, facts=None, reason=str(error))

    facts, source = _switch_facts(settings, scheduler, log)
    with_labels = any(group.switch is not None for group in layout.groups.values())

    states: dict[str, str] = {}
    candidates: list[str] = []
    if not (with_labels and facts is None):
        try:
            usable = scheduler.usable_nodes(partition_from(global_options))
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            note = f"{_UNUSABLE_READ} {error}"
            return _unmet(layout, facts=source, reason=note, unavailable=note)
        states = dict(usable)
        candidates = [host for host, _state in usable if facts is not None and host in facts.chains]

    try:
        # Idle nodes alone first, so the job can start at once; the whole list (busy nodes
        # included, the job then waits for them) only when the idle ones cannot meet the layout.
        idle = [host for host in candidates if states.get(host, "").lower() == "idle"]
        resolution = resolve(layout, counts, idle, facts)
        if not resolution.met:
            resolution = resolve(layout, counts, candidates, facts)
    except ValueError as error:
        return _unmet(layout, facts=source, reason=str(error))

    picked = [host for name in layout.groups for host in resolution.groups[name]]
    return LayoutPick(
        layout=layout,
        groups={name: list(resolution.groups[name]) for name in layout.groups},
        met=resolution.met,
        reasons=list(resolution.reasons),
        states={host: states[host] for host in picked if host in states},
        facts=source,
        group_switches=_group_switches(layout, resolution.groups, facts),
    )


def partition_from(global_options: dict[str, Any]) -> str | None:
    """The job's `--partition`/`-p`: the user's directive first, then the preset's."""
    for key in ("sbatch_directives", "system_sbatch"):
        for directive in directive_texts(global_options.get(key)):
            if directive_key(directive) in ("partition", "p"):
                value = _directive_value(directive)
                if value:
                    return value
    return None


def sets_nodelist(global_options: dict[str, Any]) -> bool:
    """Whether the user's own sbatch directives already name the job's nodes."""
    return any(
        directive_key(directive) in ("nodelist", "w")
        for directive in directive_texts(global_options.get("sbatch_directives"))
    )


def directive_texts(directives: Any) -> list[str]:
    """One text per sbatch directive, accepting the legacy dict form."""
    if isinstance(directives, dict):
        return [
            f"--{key}" if value is True else f"--{key}={value}"
            for key, value in directives.items()
            if value is not False and value is not None
        ]
    if isinstance(directives, list):
        return [str(item) for item in directives]
    return []


def directive_key(directive: str) -> str:
    """The option name of one directive, parsed as `generate_header` parses it."""
    clean = directive.strip().lstrip("-")
    if not clean:
        return ""
    return clean.split("=")[0] if "=" in clean else clean.split()[0]


def _directive_value(directive: str) -> str | None:
    """The value after `=` or the first space of a directive, when it has one."""
    clean = directive.strip().lstrip("-")
    if "=" in clean:
        value = clean.split("=", 1)[1].strip()
    else:
        parts = clean.split(None, 1)
        value = parts[1].strip() if len(parts) > 1 else ""
    return value or None


def _switch_facts(
    settings: ExecutionSettings, scheduler: Any, log: CrabLogger | None
) -> tuple[TopologyFacts | None, str | None]:
    """The switch facts and their source: the scheduler's tree first, else the preset's map."""
    if settings.scheduler == "slurm":
        reader = getattr(scheduler, "topology_text", None)
        text = reader() if callable(reader) else None
        if text is not None:
            try:
                facts = parse_slurm_topology(text)
            except ValueError as error:
                if log is not None:
                    log.warning(f"Could not read the scheduler's switch topology: {error}")
            else:
                if facts.chains:
                    return facts, "slurm"
    if settings.switches:
        return facts_from_switch_map(dict(settings.switches)), "preset"
    return None, None


def _group_switches(
    layout: Layout, groups: dict[str, list[str]], facts: TopologyFacts | None
) -> dict[str, tuple[str | None, str | None]]:
    """Each group's leaf switch and the level above it, from its first placed host."""
    switches: dict[str, tuple[str | None, str | None]] = {}
    for name in layout.groups:
        chain = facts.chains.get(groups[name][0], ()) if facts is not None and groups[name] else ()
        switches[name] = (chain[0] if chain else None, chain[1] if len(chain) > 1 else None)
    return switches


def _switch_text(leaf: str | None, above: str | None) -> str:
    """The ` (leaf ..., above ...)` suffix of a group line, empty without switch facts."""
    if leaf is None:
        return ""
    if above is None:
        return f" (leaf {leaf})"
    return f" (leaf {leaf}, above {above})"


def _unmet(
    layout: Layout, facts: str | None, reason: str, unavailable: str | None = None
) -> LayoutPick:
    """An unmet pick with every group empty and one reason."""
    return LayoutPick(
        layout=layout,
        groups={name: [] for name in layout.groups},
        met=False,
        reasons=[reason],
        states={},
        facts=facts,
        group_switches={name: (None, None) for name in layout.groups},
        unavailable=unavailable,
    )
