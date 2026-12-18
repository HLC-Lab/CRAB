"""Checks that turn silently ignored config values into errors before anything runs.

Only rules the engine would otherwise get wrong live here. Everything else stays permissive,
because configs are hand-edited and unknown app keys are wrapper attributes.
"""

from __future__ import annotations

from typing import Any

from crab.core.allocation.chains import resolve_chains
from crab.core.allocation.layout import Layout, group_counts, parse_layout
from crab.core.execution.launch_checks import (
    check_launcher_options,
    check_managed_directives,
    check_ppn,
    check_preset_fit,
)
from crab.core.execution.placement_checks import allocate_on_paper, check_experiment
from crab.core.execution.settings import ExecutionSettings
from crab.core.execution.tokens import has_token
from crab.fsutil import relative_path_word

_BOOL_OPTIONS = ("convergeall", "retain_files", "save_app_output")
OUTPUT_FORMATS = ("csv",)
_LEGACY_ALLOCATION_KEYS = ("allocationmode", "partitionsplit", "partitionlayout", "allocationsplit")
# Slurm reads these once for the whole job, so an experiment's local_options cannot change them.
_JOB_LEVEL_OPTIONS = ("numnodes", "sbatch_directives", "walltime", "exclusive")
# Of those, these are refused in local_options instead of warned about.
_JOB_ONLY_OPTIONS = ("exclusive",)
_EXPERIMENT_KEYS = ("description", "local_options", "apps")
_LAYOUT_GUIDE = (
    'Use the `layout` block instead: mode "shared" is one group in layout.groups and no app '
    '"on" (every app gets all groups); split [60, 40] is two groups with "share": 60 and '
    '"share": 40, one per app via "on": ["<group>"]; partitions become layout.groups and '
    'each app\'s "partition": "X" becomes "on": ["X"]; mode linear|interleaved|random '
    'becomes layout "order": "linear"|"interleaved"|"random" (with "stride" for '
    'interleaved and "seed" for random); cores becomes layout "cores": "disjoint"|"shared".'
)


def parse_bool(value: Any, name: str) -> bool:
    """A config boolean: JSON true/false, or the strings "true"/"false" in any case.

    Strings are accepted because SbatchMan substitutes swept values as text.

    Raises:
        ValueError: for anything else (e.g. "yes", 1, "").
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in ("true", "false"):
        return value.strip().lower() == "true"
    raise ValueError(f"{name} must be true or false, got {value!r}")


def _experiments(config: dict[str, Any]) -> dict[str, Any]:
    """The experiments to check, including the legacy top-level `applications` form."""
    if "experiments" in config:
        return config["experiments"] or {}
    legacy = config.get("applications")
    if isinstance(legacy, dict):
        return {"default_ex": legacy if "apps" in legacy else {"apps": legacy}}
    return {}


def _check_layout(global_opts: dict[str, Any]) -> Layout | None:
    """Parse `global_options.layout` and check its node counts against `numnodes`.

    With every group giving `nodes`, a missing `numnodes` is the groups' sum (the engine fills
    it in); with a `share` group it is required.
    """
    if "layout" not in global_opts:
        return None
    layout = parse_layout(global_opts["layout"], "global_options")
    numnodes = global_opts.get("numnodes")
    if numnodes is not None:
        if has_token(numnodes):
            return layout  # the token is resolved when the job is submitted
        try:
            total = int(numnodes)
        except (TypeError, ValueError):
            return layout  # the engine reports an invalid numnodes itself
        try:
            group_counts(layout, total)
        except ValueError as error:
            raise ValueError(f"global_options: {error}") from None
    else:
        try:
            group_counts(layout, None)
        except ValueError as error:
            raise ValueError(f"global_options: {error}") from None
    return layout


def apply_layout_numnodes(config: dict[str, Any]) -> None:
    """Fill a missing `numnodes` with the sum of a layout's groups, before the job runs."""
    global_opts = config.get("global_options")
    if not isinstance(global_opts, dict) or "layout" not in global_opts:
        return
    if global_opts.get("numnodes") is not None:
        return
    layout = parse_layout(global_opts["layout"], "global_options")
    global_opts["numnodes"] = sum(group_counts(layout, None).values())


def _check_app_on(apps: dict[str, Any], exp: str, layout: Layout | None) -> None:
    """Every app's `on` names existing groups of its layout, and never on a chained app."""
    keys = sorted(apps.keys(), key=lambda x: int(x) if x.isdigit() else x)  # runner.py order
    starts = [str(apps[key].get("start", "0")) for key in keys]
    try:
        reuse = resolve_chains(starts)
    except ValueError as error:
        raise ValueError(f"experiment {exp}: {error}") from None
    for index, key in enumerate(keys):
        app = apps[key]
        if "on" not in app:
            continue
        where = f"experiment {exp}: app {key}"
        if layout is None:
            raise ValueError(f"{where}: on needs a layout (global or in this experiment)")
        if index in reuse:
            raise ValueError(
                f"{where}: on cannot be set on an app that starts after another "
                f"(start {starts[index]!r}); it runs on that app's nodes"
            )
        on = app["on"]
        if not isinstance(on, list) or not on:
            raise ValueError(f"{where}: on must be a non-empty list of group names, got {on!r}")
        named: list[str] = []
        for name in on:
            if not isinstance(name, str) or not name:
                raise ValueError(f"{where}: on group names must be non-empty strings")
            if name in named:
                raise ValueError(f"{where}: on names group {name!r} twice")
            if name not in layout.groups:
                raise ValueError(
                    f"{where}: on names group {name!r}, which is not in the layout's groups: "
                    f"{', '.join(layout.groups)}"
                )
            named.append(name)


def _share_warning(layout: Layout, where: str, warnings: list[str]) -> None:
    """Warn when share groups cover less than 100% and leave nodes idle."""
    shares = [group.share for group in layout.groups.values() if group.share is not None]
    if not shares:
        return
    total = sum(shares)
    if total < 99.9:
        warnings.append(
            f"{where}: layout.groups shares sum to {total:g}; {100 - total:g}% of the nodes "
            "stay idle"
        )


def _refuse_allocation(opts: dict[str, Any], where: str) -> None:
    """Refuse the removed `allocation` block with the layout mapping."""
    if "allocation" in opts:
        raise ValueError(f"{where}: allocation was removed and would be ignored. {_LAYOUT_GUIDE}")


def _check_legacy_allocation(opts: dict[str, Any], where: str) -> None:
    found = [key for key in _LEGACY_ALLOCATION_KEYS if key in opts]
    if not found:
        return
    raise ValueError(
        f"{where}: {', '.join(found)} no longer "
        f"{'exists' if len(found) == 1 else 'exist'} and would be ignored. {_LAYOUT_GUIDE}"
    )


def _check_no_partition(apps: dict[str, Any], exp: str) -> None:
    """Refuse the removed app `partition` key with the layout `on` form."""
    keys = sorted(apps.keys(), key=lambda x: int(x) if x.isdigit() else x)  # runner.py order
    for key in keys:
        app = apps[key]
        if isinstance(app, dict) and "partition" in app:
            value = app["partition"]
            hint = f'"on": ["{value}"]' if isinstance(value, str) else '"on": ["X"]'
            raise ValueError(
                f'experiment {exp}: app {key}: "partition" was removed; use layout.groups and '
                f"the app's {hint} instead"
            )


def _check_experiment_layout(
    local_opts: dict[str, Any],
    global_opts: dict[str, Any],
    global_layout: Layout | None,
    exp: str,
    warnings: list[str],
) -> Layout | None:
    """Parse an experiment's own `local_options.layout` and fit its groups to the job's nodes."""
    if "layout" not in local_opts:
        return None
    layout = parse_layout(local_opts["layout"], f"experiment {exp}: local_options", experiment=True)
    numnodes = global_opts.get("numnodes")
    if numnodes is None and global_layout is not None:
        try:
            numnodes = sum(group_counts(global_layout, None).values())
        except ValueError:
            numnodes = None
    if has_token(numnodes):
        pass
    elif numnodes is None:
        try:
            group_counts(layout, None)
        except ValueError as error:
            raise ValueError(f"experiment {exp}: local_options: {error}") from None
    else:
        try:
            total = int(numnodes)
        except (TypeError, ValueError):
            total = None
        if total is not None:
            try:
                group_counts(layout, total)
            except ValueError as error:
                raise ValueError(f"experiment {exp}: local_options: {error}") from None
    _share_warning(layout, f"experiment {exp}: local_options", warnings)
    return layout


def _check_options(opts: dict[str, Any], exp: str) -> None:
    for key in _BOOL_OPTIONS:
        if key in opts:
            parse_bool(opts[key], f"experiment {exp}: {key}")

    if "outformat" in opts and opts["outformat"] not in OUTPUT_FORMATS:
        raise ValueError(
            f"experiment {exp}: outformat {opts['outformat']!r} is not supported, use csv"
        )


def _check_ignored_keys(exp: dict[str, Any], exp_name: str, warnings: list[str]) -> None:
    """Warn about experiment-level keys the engine never reads; refuse job-level ones."""
    local = exp.get("local_options") or {}
    for key in _JOB_ONLY_OPTIONS:
        if key in local:
            raise ValueError(
                f"experiment {exp_name}: local_options.{key} is not allowed; it applies to the "
                "whole job and is set in global_options"
            )
    for key in _JOB_LEVEL_OPTIONS:
        if key in local:
            warnings.append(
                f"experiment {exp_name}: local_options.{key} is ignored; it applies to the "
                "whole job and is set in global_options"
            )
    for key in exp:
        if key not in _EXPERIMENT_KEYS:
            warnings.append(
                f"experiment {exp_name}: {key} is ignored here; an experiment takes only "
                f"{', '.join(_EXPERIMENT_KEYS)}"
            )


def _check_waits_for_f_app(apps: dict[str, Any], exp: str, warnings: list[str]) -> None:
    """Warn about `start: "sN"` on an app N that has `end: "f"`.

    An `f` app is stopped only once every other app is done, and a waiting app starts only when
    its target has finished, so the run sits until the experiment timeout unless the `f` app
    exits on its own (schedule.py run_events).
    """
    keys = sorted(apps.keys(), key=lambda x: int(x) if x.isdigit() else x)  # runner.py order
    for key in keys:
        start = str(apps[key].get("start", "0"))
        target = start[1:]
        if not start.startswith("s") or not target.isdigit() or int(target) >= len(keys):
            continue  # not a chain, or a bad target that resolve_chains reports
        if str(apps[keys[int(target)]].get("end", "")) == "f":
            warnings.append(
                f"experiment {exp}: app {key} starts after app {target}, which has end 'f' and "
                "is stopped only when every other app is done; unless it exits on its own the "
                f"run waits for the timeout. Give app {target} a numeric end"
            )


def _check_app_keys(apps: dict[str, Any], exp: str) -> None:
    """App keys are '0', '1', ...: the engine orders apps by them and `start: "sN"` names one."""
    bad = [key for key in apps if not (isinstance(key, str) and key.isascii() and key.isdigit())]
    if bad:
        raise ValueError(
            f"experiment {exp}: app keys must be numeric strings ('0', '1', ...), "
            f"got {', '.join(repr(key) for key in bad)}"
        )


def _check_collected_end(app: dict[str, Any], where: str, warnings: list[str]) -> None:
    """Warn when a collected app is stopped by `end`: CRAB kills it, and a killed app's
    output is skipped without a message (collect_run ignores a non-zero return code)."""
    end = app.get("end")
    if end is None or str(end).strip() == "" or has_token(end):
        return
    if not parse_bool(app.get("collect", False), f"{where}: collect"):
        return
    warnings.append(
        f"{where}: collect is on and end is {str(end).strip()!r}; if the app is still running "
        "when it is stopped, its output is not collected for that run"
    )


def _check_default_nodes(
    apps: dict[str, Any], numnodes: Any, exp: str, effective: Layout | None
) -> None:
    """Under the default (no layout) an app with no chain head node is refused."""
    if effective is not None or not apps or has_token(numnodes):
        return
    try:
        total = int(numnodes)
    except (TypeError, ValueError):
        return  # missing or a {var} token: the engine reports a missing numnodes itself
    keys = sorted(apps.keys(), key=lambda x: int(x) if x.isdigit() else x)  # runner.py order
    starts = [str(apps[k].get("start", "0")) for k in keys]
    try:
        node_lists = allocate_on_paper(
            None, starts, [f"n{i}" for i in range(total)], ons=[apps[k].get("on") for k in keys]
        )
    except (TypeError, ValueError) as exc:
        raise ValueError(f"experiment {exp}: layout: {exc}") from exc
    for key, nodes in zip(keys, node_lists, strict=True):
        if not nodes:
            raise ValueError(
                f"experiment {exp}: app {key} would get 0 of {total} nodes. Raise numnodes or "
                "add a layout; under a layout give each app a group, unless it starts after "
                "another app (start sN) and runs on that app's nodes"
            )


def _check_binary(binary: Any, where: str) -> None:
    """An app's `binary` is a full path (`~` and `$VAR` allowed) or a command name, never relative."""
    if binary is None or binary == "":
        return
    if not isinstance(binary, str):
        raise ValueError(f"{where}: binary must be a string, got {binary!r}")
    word = relative_path_word(binary)
    if word is not None:
        raise ValueError(
            f"{where}: binary {word!r} is a relative path; give the full path (~ is fine) "
            "or a command name that is on PATH"
        )


def _check_datapath(global_opts: dict[str, Any]) -> None:
    """`datapath`, when given, is a non-empty string; the engine expands it and makes it absolute."""
    if "datapath" not in global_opts:
        return
    datapath = global_opts["datapath"]
    if not isinstance(datapath, str) or not datapath.strip():
        raise ValueError(f"global_options.datapath must be a non-empty string, got {datapath!r}")


def check_config(config: dict[str, Any], settings: ExecutionSettings | None = None) -> list[str]:
    """Raise ValueError on the first value the engine would ignore or misread.

    Returns warnings for allowed but unusual values (e.g. a split leaving nodes idle), for
    the caller to log. Options are checked as each experiment sees them: global options overlaid by its
    `local_options` (the same shallow merge as the runner). With `settings`, the config is also
    checked against what the preset can run.
    """
    global_opts = config.get("global_options") or {}
    warnings: list[str] = []
    check_managed_directives(global_opts)
    if "exclusive" in global_opts:
        exclusive = global_opts["exclusive"]
        if not isinstance(exclusive, bool):
            raise ValueError(f"global_options: exclusive must be true or false, got {exclusive!r}")
    layout = _check_layout(global_opts)
    preset_global = global_opts
    if layout is not None and global_opts.get("numnodes") is None:
        preset_global = {
            **global_opts,
            "numnodes": sum(group_counts(layout, None).values()),
        }
    check_ppn(global_opts, "global_options", settings)
    _check_datapath(global_opts)
    _refuse_allocation(global_opts, "global_options")
    _check_legacy_allocation(global_opts, "global_options")
    if layout is not None:
        _share_warning(layout, "global_options", warnings)
    for exp_name, exp in _experiments(config).items():
        local_opts = exp.get("local_options") or {}
        _refuse_allocation(local_opts, f"experiment {exp_name}: local_options")
        _check_legacy_allocation(local_opts, f"experiment {exp_name}: local_options")
        opts = {**global_opts, **local_opts}
        _check_ignored_keys(exp, exp_name, warnings)
        exp_layout = _check_experiment_layout(local_opts, global_opts, layout, exp_name, warnings)
        effective_layout = exp_layout if exp_layout is not None else layout
        _check_options(opts, exp_name)
        check_launcher_options(opts, exp_name)
        apps = exp.get("apps") or {}
        _check_app_keys(apps, exp_name)
        _check_no_partition(apps, exp_name)
        check_ppn(local_opts, f"experiment {exp_name}: local_options", settings)
        for app_key, app in apps.items():
            check_ppn(app, f"experiment {exp_name}: app {app_key}", settings)
        _check_app_on(apps, exp_name, effective_layout)
        if settings is not None:
            check_preset_fit(opts, preset_global, apps, settings, exp_name, warnings)
        _check_default_nodes(apps, global_opts.get("numnodes"), exp_name, effective_layout)
        _check_waits_for_f_app(apps, exp_name, warnings)
        placement_keys = ("start", "cpus", "env", "ppn", "nics", "gpus", "bind")
        if settings is not None and not has_token(
            [global_opts.get("numnodes"), opts.get("ppn")]
            + [[a.get(k) for k in placement_keys] for a in apps.values()]
        ):
            warnings += check_experiment(
                exp_name,
                apps,
                global_opts,
                settings,
                opts.get("launcher"),
                local_opts,
            )
        for app_key, app in (exp.get("apps") or {}).items():
            where = f"experiment {exp_name}: app {app_key}"
            if not str(app.get("path") or "").strip():
                raise ValueError(f"{where} has no wrapper path")
            if "collect" in app:
                parse_bool(app["collect"], f"{where}: collect")
            _check_collected_end(app, where, warnings)
            _check_binary(app.get("binary"), where)
    return warnings
