"""Pick a layout's hosts from the cluster before submitting a Slurm job.

`pick_layout_nodes` reads the switch facts (the scheduler's topology, else the preset's
`switches` map) and the usable nodes (`sinfo`, idle first), then places every group with the
same `resolve` the job-start check uses. The run then submits with an explicit `--nodelist`
when the placement is met, because Slurm's own `--switches` request may be dropped silently.
`crab validate` calls the same function read-only, so it reports the nodes a run would get.

Nothing here submits, writes a file or changes the config: the caller decides.
"""

from __future__ import annotations

import math
import subprocess
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from crab.core.allocation.hostlist import compress_hostlist
from crab.core.allocation.layout import (
    Layout,
    Resolution,
    group_counts,
    parse_layout,
    resolve,
    uses_switch_facts,
)
from crab.core.allocation.node_facts import NodeFactsHidden
from crab.core.allocation.topology import (
    TopologyFacts,
    facts_from_switch_map,
    parse_slurm_topology,
)
from crab.core.execution.settings import ExecutionSettings
from crab.log import CrabLogger

_UNUSABLE_READ = "could not read the cluster's nodes (sinfo):"
_NODES_HIDDEN = (
    "This cluster hides node details from users (Slurm PrivateData=nodes), so CRAB "
    "cannot pick nodes before the run."
)


@dataclass(frozen=True)
class LayoutPick:
    """The hosts picked for a layout, why they were picked, and their scheduler states.

    ``facts`` names where the switch facts came from ("slurm" or "preset"), ``unavailable``
    is set when the cluster's nodes could not be read at all, and ``group_switches`` holds
    the leaf switch and the level above it of each group's first host, for the log lines,
    and ``host_switches`` the same pair for every picked host.
    ``expected_start`` is the free-time threshold the placement waited for (a POSIX
    timestamp), or None when the pick ran at once or no end times were known.
    """

    layout: Layout
    groups: dict[str, list[str]]
    met: bool
    reasons: list[str]
    states: dict[str, str]
    facts: str | None
    group_switches: dict[str, tuple[str | None, str | None]]
    unavailable: str | None = None
    expected_start: float | None = None
    host_switches: dict[str, tuple[str | None, str | None]] = field(default_factory=dict)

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
        if self.expected_start is None:
            return f"layout: the job will wait for busy nodes: {busy}"
        wait = _wait_text(self.expected_start - time.time())
        return f"layout: the job will wait for busy nodes (expected free in about {wait}): {busy}"

    def preview_json(self) -> dict[str, Any]:
        """The pick as `crab validate --json` reports it: per group, hosts and switches."""
        groups: list[dict[str, Any]] = []
        for name in self.layout.groups:
            hosts = self.groups.get(name, [])
            groups.append(
                {
                    "name": name,
                    "hosts": compress_hostlist(hosts),
                    "count": len(hosts),
                    "leaves": self._distinct_switches(hosts, 0),
                    "above": self._distinct_switches(hosts, 1),
                }
            )
        return {
            "met": self.met,
            "unavailable": self.unavailable,
            "reasons": list(self.reasons),
            "facts": self.facts,
            # False for an unmet pick (its hosts are the best placement found, not what would
            # run: a non-strict job submits without a nodelist) and for an empty one.
            "all_idle": self.met and bool(self.hosts()) and self.all_idle(),
            "busy": dict(self.busy_nodes()),
            "expected_start": (
                datetime.fromtimestamp(self.expected_start)
                .astimezone()
                .isoformat(timespec="seconds")
                if self.expected_start is not None
                else None
            ),
            "groups": groups,
        }

    def _distinct_switches(self, hosts: list[str], level: int) -> list[str]:
        """The distinct switches at `level` (0 leaf, 1 above) of `hosts`, in host order."""
        found: dict[str, None] = {}
        for host in hosts:
            switch = self.host_switches.get(host, (None, None))[level]
            if switch is not None:
                found.setdefault(switch)
        return list(found)

    def to_json(self) -> dict[str, Any]:
        """The `<job_dir>/layout_pick.json` record."""
        return {
            "groups": {name: list(self.groups.get(name, [])) for name in self.layout.groups},
            "met": self.met,
            "reasons": list(self.reasons),
            "states": dict(self.states),
            "facts": self.facts,
            "expected_start": (
                datetime.fromtimestamp(self.expected_start)
                .astimezone()
                .isoformat(timespec="seconds")
                if self.expected_start is not None
                else None
            ),
        }


def pick_layout_nodes(
    scheduler: Any,
    settings: ExecutionSettings,
    global_options: dict[str, Any],
    log: CrabLogger | None = None,
    now: float | None = None,
) -> LayoutPick:
    """Pick the hosts of `global_options["layout"]` among the cluster's usable nodes.

    The switch facts come from the scheduler's `topology_text()` when it has any, else from the
    preset's `switches` map. The candidates are the scheduler's usable nodes limited to the
    hosts those facts know, in the scheduler's order (idle first). A layout with switch labels
    and no facts, or a cluster whose nodes cannot be read (or are hidden from users by
    `PrivateData=nodes`), gives an unmet pick whose reasons say why.

    Idle nodes alone are tried first, so the job can start at once. When they cannot meet the
    layout, the scheduler's per-node end times pick the placement that frees first: the smallest
    threshold whose nodes meet the layout, so a full cluster does not send the job to a cell
    that stays busy for hours.

    Args:
        scheduler: a scheduler with `usable_nodes`, under Slurm `topology_text`, and
            `node_free_times` when it can report running jobs' end times.
        settings: the preset's execution settings, for the scheduler kind and the switch map.
        global_options: the job's options; `layout`, `numnodes` and the sbatch directives are
            read, never changed.
        log: receives the topology warning when `scontrol show topology` output is malformed.
        now: the current POSIX time; None reads the clock (tests pass a fixed value).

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
    with_labels = uses_switch_facts(layout)

    states: dict[str, str] = {}
    candidates: list[str] = []
    if not (with_labels and facts is None):
        try:
            usable = scheduler.usable_nodes(partition_from(global_options))
        except NodeFactsHidden:
            return _unmet(layout, facts=source, reason=_NODES_HIDDEN, unavailable=_NODES_HIDDEN)
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            note = f"{_UNUSABLE_READ} {error}"
            return _unmet(layout, facts=source, reason=note, unavailable=note)
        states = dict(usable)
        candidates = [host for host, _state in usable if facts is not None and host in facts.chains]

    expected_start: float | None = None
    try:
        # Idle nodes alone first, so the job can start at once; otherwise the placement whose
        # busy nodes free first, so a full cluster does not add hours of avoidable waiting.
        idle = [host for host in candidates if states.get(host, "").lower() == "idle"]
        resolution = resolve(layout, counts, idle, facts)
        if not resolution.met:
            expected_start, resolution = _earliest_resolution(
                layout, counts, candidates, facts, scheduler, states, now
            )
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
        expected_start=expected_start,
        host_switches=_host_switches(picked, facts),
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
    """Whether the user's own sbatch directives already place the job's nodes.

    A node list (`--nodelist`, `-w`) or a switch count (`--switches`) hands the placement to
    the user and the scheduler; the job-start check still verifies the layout.
    """
    return any(
        directive_key(directive) in ("nodelist", "w", "switches")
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


def _host_switches(
    hosts: list[str], facts: TopologyFacts | None
) -> dict[str, tuple[str | None, str | None]]:
    """Each host's leaf switch and the level above it."""
    switches: dict[str, tuple[str | None, str | None]] = {}
    for host in hosts:
        chain = facts.chains.get(host, ()) if facts is not None else ()
        switches[host] = (chain[0] if chain else None, chain[1] if len(chain) > 1 else None)
    return switches


def _switch_text(leaf: str | None, above: str | None) -> str:
    """The ` (leaf ..., above ...)` suffix of a group line, empty without switch facts."""
    if leaf is None:
        return ""
    if above is None:
        return f" (leaf {leaf})"
    return f" (leaf {leaf}, above {above})"


def _earliest_resolution(
    layout: Layout,
    counts: dict[str, int],
    candidates: list[str],
    facts: TopologyFacts | None,
    scheduler: Any,
    states: dict[str, str],
    now: float | None,
) -> tuple[float | None, Resolution]:
    """The earliest-starting placement, or today's all-candidate fallback.

    An idle host is free now; a busy host's free time comes from the scheduler's
    `node_free_times`, and a host with no known end is +infinity. Feasibility only grows with
    the free-time threshold, so a binary search over the distinct times finds the smallest one
    whose candidate subset meets the layout. That subset keeps the scheduler's order, so the
    placement stays the same one `resolve` would pick among the nodes free by then. When no
    threshold works, or the scheduler cannot report end times, the whole candidate list is
    resolved as before.
    """
    moment = time.time() if now is None else now
    reader = getattr(scheduler, "node_free_times", None)
    busy = any(states.get(host, "").lower() != "idle" for host in candidates)
    free_times: dict[str, float] = {}
    if busy and callable(reader):
        try:
            free_times = dict(reader())
        except (OSError, subprocess.SubprocessError, ValueError):
            free_times = {}
    free_at = {
        host: (moment if states.get(host, "").lower() == "idle" else free_times.get(host, math.inf))
        for host in candidates
    }
    thresholds = sorted({free_at[host] for host in candidates if math.isfinite(free_at[host])})

    low, high = 0, len(thresholds)
    found: tuple[float, Resolution] | None = None
    while low < high:
        middle = (low + high) // 2
        threshold = thresholds[middle]
        attempt = resolve(
            layout, counts, [host for host in candidates if free_at[host] <= threshold], facts
        )
        if attempt.met:
            found = (threshold, attempt)
            high = middle
        else:
            low = middle + 1
    if found is not None:
        return found
    return None, resolve(layout, counts, candidates, facts)


def _wait_text(seconds: float) -> str:
    """A wait rounded to minutes: `1 h 05 min`, `45 min` or `0 min`."""
    minutes = max(0, round(seconds / 60))
    hours, rest = divmod(minutes, 60)
    if hours and rest:
        return f"{hours} h {rest:02d} min"
    if hours:
        return f"{hours} h"
    return f"{rest} min"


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
