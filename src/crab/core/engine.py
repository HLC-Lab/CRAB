from __future__ import annotations

import datetime
import json
import os
import re
import time
from typing import Any

from crab import paths
from crab.core.allocation.layout import Layout, check, group_counts, parse_layout, resolve
from crab.core.allocation.pick import (
    LayoutPick,
    directive_texts,
    pick_layout_nodes,
    sets_nodelist,
)
from crab.core.allocation.topology import TopologyFacts, facts_from_switch_map, parse_slurm_topology
from crab.core.config_checks import apply_layout_numnodes, check_config
from crab.core.execution.job_geometry import job_tasks_per_node, needs_job_geometry
from crab.core.execution.placement_parse import gpu_count_of, is_gpu_ppn, resolve_ppn
from crab.core.execution.resolved import (
    RESOLVED_KEY,
    check_resolved_for,
    has_bind,
    resolved_header,
)
from crab.core.execution.scheduler.select import scheduler_for
from crab.core.execution.settings import SLURM_DEFAULT, ExecutionSettings, to_json
from crab.core.experiment import ExperimentRunner
from crab.core.provenance import write_provenance
from crab.log import CrabLogger

CRAB_ROOT = str(paths.crab_home())

_VARIABLE = re.compile(r"\$(\w+|\{[^}]*\})")


def _expand_variables(text: str, variables: dict[str, str]) -> str:
    """Replace `$VAR` and `${VAR}` that `variables` knows; an unknown one stays as typed."""

    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        if name.startswith("{"):
            name = name[1:-1]
        return variables.get(name, match.group(0))

    return _VARIABLE.sub(replace, text)


def resolve_datapath(global_options: dict[str, Any], environment: dict[str, Any]) -> str:
    """The absolute results folder: `datapath` expanded, relative to CRAB home, normalised.

    `$VAR` is looked up in the process environment overlaid with the preset `environment`
    (the preset wins); `~` is the home of the current user. Nothing in `os.environ` changes.

    Raises:
        ValueError: if the path keeps a `$` (a variable that is not set) or a `~user` it cannot expand.
    """
    if "datapath" not in global_options:
        return os.path.join(CRAB_ROOT, "data")
    raw = global_options["datapath"]
    variables = {**os.environ, **{key: str(value) for key, value in environment.items()}}
    expanded = os.path.expanduser(_expand_variables(raw, variables))
    if "$" in expanded:
        raise ValueError(
            f"global_options.datapath {raw!r} uses an environment variable that is not set"
        )
    if expanded.startswith("~"):
        raise ValueError(f"global_options.datapath {raw!r} names a home folder that does not exist")
    return os.path.normpath(os.path.join(CRAB_ROOT, expanded))


# Version of the config.json format this engine reads. A config without the field predates it
# and is version 1. Bump only with a migration for the previous version.
CONFIG_SCHEMA_VERSION = 2


def check_config_schema_version(config: dict[str, Any]) -> None:
    """Refuse a config written for a newer or unknown config format.

    Raises:
        ValueError: if `schema_version` is present but not an integer >= 1, or newer than this engine.
    """
    if "schema_version" not in config:
        return
    version = config["schema_version"]
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise ValueError(f"schema_version must be an integer of at least 1, got {version!r}")
    if version > CONFIG_SCHEMA_VERSION:
        raise ValueError(
            f"This config has schema_version {version}, but this CRAB reads up to "
            f"{CONFIG_SCHEMA_VERSION}. Run `crab update` on this machine."
        )


def _layout_facts(
    settings: ExecutionSettings,
    scheduler: Any,
    hosts: list[str],
    log: CrabLogger,
) -> tuple[TopologyFacts | None, str | None]:
    """The switch facts for a layout: the scheduler's tree, else the preset's `switches` map."""
    if settings.scheduler == "slurm":
        topology_text = getattr(scheduler, "topology_text", None)
        text = topology_text() if callable(topology_text) else None
        if text is not None:
            try:
                facts = parse_slurm_topology(text)
            except ValueError as error:
                log.warning(f"Could not read the scheduler's switch topology: {error}")
            else:
                if all(host in facts.chains for host in hosts):
                    return facts, "slurm"
                log.info(
                    "The scheduler's switch topology does not list every job node; "
                    "using the preset's switches map"
                )
    if settings.switches:
        return facts_from_switch_map(dict(settings.switches)), "preset"
    return None, None


def _layout_record(
    global_opts: dict[str, Any],
    hosts: list[str],
    settings: ExecutionSettings,
    scheduler: Any,
    log: CrabLogger,
    output_dir: str | None = None,
) -> dict[str, Any]:
    """Resolve and check the job's `layout` once; return the `crab_run.json` record.

    With `strict` (the default), the first unmet rule fails the job here, before any
    experiment, after logging every reason. The record is written to `<output_dir>/crab_run.json`
    first, so a failed job still says which hosts it got and why that was not enough.

    Raises:
        RuntimeError: the layout is not met and `strict` is true, or labels have no facts.
    """
    raw = global_opts["layout"]
    layout = parse_layout(raw, "global_options")
    try:
        numnodes = int(global_opts["numnodes"])
    except (KeyError, TypeError, ValueError):
        numnodes = None
    counts = group_counts(layout, numnodes)
    facts, source = _layout_facts(settings, scheduler, hosts, log)
    try:
        resolution = resolve(layout, counts, hosts, facts)
    except ValueError as error:
        log.error(f"Layout not met: {error}")
        raise RuntimeError(f"the job's node layout could not be met: {error}") from error
    verdict = check(layout, resolution.groups, facts)
    record = {
        "requested": raw,
        "groups": resolution.groups,
        "met": verdict.met,
        "reasons": verdict.reasons,
        "achieved": verdict.achieved,
        "facts": source,
    }
    if not verdict.met:
        if layout.strict:
            _write_failed_layout(output_dir, record)
            for reason in verdict.reasons:
                log.error(f"Layout not met: {reason}")
            raise RuntimeError(
                "the job's node layout could not be met: " + "; ".join(verdict.reasons)
            )
        for reason in verdict.reasons:
            log.warning(f"Layout not met: {reason}")
    return record


def _write_failed_layout(job_dir: str | None, record: dict[str, Any]) -> None:
    """Write a strict job's layout record to `crab_run.json` before it fails.

    Best effort: a missing or unwritable job folder never hides the layout error itself.
    """
    if not job_dir or not os.path.isdir(job_dir):
        return
    try:
        with open(os.path.join(job_dir, "crab_run.json"), "w") as f:
            json.dump({"layout": record}, f, indent=2)
    except OSError:
        pass


def _switch_layout(global_opts: dict[str, Any]) -> Layout | None:
    """The job's layout when it places at least one group by switch label, else None."""
    raw = global_opts.get("layout")
    if not isinstance(raw, dict):
        return None
    layout = parse_layout(raw, "global_options")
    if not any(group.switch is not None for group in layout.groups.values()):
        return None
    return layout


def _options_with_nodelist(global_opts: dict[str, Any], nodelist: str) -> dict[str, Any]:
    """A copy of the options whose directives name the picked nodes.

    The user's config dict is never changed: the `submit` call gets this copy instead.
    """
    directives = directive_texts(global_opts.get("sbatch_directives"))
    return {**global_opts, "sbatch_directives": [*directives, f"--nodelist={nodelist}"]}


def _write_layout_pick(job_dir: str, pick: LayoutPick) -> None:
    """Write the pre-submit pick to `<job_dir>/layout_pick.json`."""
    with open(os.path.join(job_dir, "layout_pick.json"), "w") as f:
        json.dump(pick.to_json(), f, indent=2)


def _layout_submit_opts(
    global_opts: dict[str, Any],
    settings: ExecutionSettings,
    scheduler: Any,
    job_dir: str,
    log: CrabLogger,
) -> dict[str, Any]:
    """Pick a switch layout's nodes before submit and name them in the job's directives.

    Only a Slurm job whose layout uses switch labels takes part, and a user `--nodelist`/`-w`
    is kept as typed. The pick is always written to `layout_pick.json`. A strict layout that
    cannot be met raises before anything is submitted; a non-strict one submits without a node
    list, and the job-start check records what the job got.
    """
    if settings.scheduler != "slurm":
        return global_opts
    layout = _switch_layout(global_opts)
    if layout is None:
        return global_opts
    if sets_nodelist(global_opts):
        log.info(
            "Layout: the job places its own nodes (--nodelist or --switches); no pre-submit pick"
        )
        return global_opts

    pick = pick_layout_nodes(scheduler, settings, global_opts, log)
    _write_layout_pick(job_dir, pick)
    if pick.met:
        for line in pick.group_lines():
            log.info(line)
        log.info(pick.node_note())
        return _options_with_nodelist(global_opts, pick.nodelist())

    for reason in pick.reasons:
        if layout.strict:
            log.error(f"Layout not met: {reason}")
        else:
            log.warning(f"Layout not met: {reason}")
    if layout.strict:
        raise RuntimeError(
            "the job's node layout could not be met, so nothing was submitted: "
            + "; ".join(pick.reasons)
        )
    return global_opts


class Engine:
    def __init__(self, logger: CrabLogger):
        self.log = logger

    def run(
        self,
        config: dict[str, Any],
        environment: dict[str, Any],
        is_worker: bool = False,
        output_dir: str = None,
        only: list[str] | None = None,
        settings: ExecutionSettings | None = None,
    ):
        check_config_schema_version(config)
        settings = settings or SLURM_DEFAULT
        check_resolved_for(config, environment, settings)
        for warning in check_config(config, settings):
            self.log.warning(warning)
        apply_layout_numnodes(config)
        if is_worker:
            return self._run_worker(config, environment, output_dir, settings=settings)
        else:
            return self._run_orchestrator(config, environment, only=only, settings=settings)

    def _run_orchestrator(
        self,
        config: dict[str, Any],
        environment: dict[str, Any],
        only: list[str] | None = None,
        settings: ExecutionSettings = SLURM_DEFAULT,
    ):
        self.log.info("Engine running in ORCHESTRATOR mode")

        if "experiments" not in config:
            if "applications" in config:
                apps_data = config.pop("applications")
                if isinstance(apps_data, dict) and "apps" in apps_data:
                    # Object form: {"apps": {...}, "local_options": {...}}
                    config["experiments"] = {"default_ex": apps_data}
                else:
                    # Legacy flat format: {0: {...}, 1: {...}}
                    config["experiments"] = {"default_ex": {"apps": apps_data}}
            else:
                raise ValueError("Config must contain 'experiments' or 'applications'.")

        if only is not None:
            unknown = sorted(set(only) - set(config["experiments"].keys()))
            if unknown:
                raise ValueError(f"Unknown experiment key(s) in --only: {unknown}")
            config["experiments"] = {k: v for k, v in config["experiments"].items() if k in only}

        g_opts = config.get("global_options", {})
        data_path = resolve_datapath(g_opts, environment)
        if g_opts.get("numnodes") is None:
            raise ValueError("global_options.numnodes is required in the config file")

        os.makedirs(data_path, exist_ok=True)

        # 1. Base timestamp
        timestamp_str = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S-%f")

        # 2. Look up the custom name in the options
        custom_name = g_opts.get("name", "")

        if custom_name:
            # Sanitize: keep only alphanumerics, dashes and underscores,
            # and replace spaces and any other character with '_'
            safe_name = "".join(
                [c if c.isalnum() or c in ("-", "_") else "_" for c in str(custom_name)]
            )
            # Format: NAME_TIMESTAMP
            folder_name = f"{safe_name}_{timestamp_str}"
        else:
            # Legacy fallback: timestamp only
            folder_name = timestamp_str

        # 3. Build the final path; sanitize CRAB_SYSTEM to prevent path traversal
        raw_system = str(environment.get("CRAB_SYSTEM", "unknown"))
        safe_system = re.sub(r"[^\w\-]", "_", raw_system)
        runner_id = safe_system + "/" + folder_name
        data_directory = os.path.join(data_path, runner_id)
        # --------------------------------------

        os.makedirs(data_directory, exist_ok=True)

        # config.json stays free of any cluster: a replayed resolved config loses its header here.
        agnostic = {key: value for key, value in config.items() if key != RESOLVED_KEY}
        with open(os.path.join(data_directory, "config.json"), "w") as f:
            json.dump(agnostic, f, indent=4)
        header = resolved_header(environment, settings) if has_bind(config) else None
        if header is not None:
            with open(os.path.join(data_directory, "config.resolved.json"), "w") as f:
                json.dump({**agnostic, RESOLVED_KEY: header}, f, indent=4)
        with open(os.path.join(data_directory, "environment.json"), "w") as f:
            json.dump(environment, f, indent=4)
        with open(os.path.join(data_directory, "execution.json"), "w") as f:
            json.dump(to_json(settings), f, indent=4)

        tasks_per_node = job_tasks_per_node(config, settings)
        if tasks_per_node is None and needs_job_geometry(config):
            self.log.warning(
                "The batch job's tasks per node fall back to the global ppn: the per-node load "
                "of the apps could not be computed (a {var} token or an invalid value); "
                "check that the global ppn covers the busiest node"
            )
        submit_opts = g_opts
        ppn = g_opts.get("ppn")
        if is_gpu_ppn(ppn):
            submit_opts = {**g_opts, "ppn": resolve_ppn(ppn, gpu_count_of(settings))}
        scheduler = scheduler_for(settings, self.log, CRAB_ROOT)
        submit_opts = _layout_submit_opts(
            submit_opts, settings, scheduler, data_directory, self.log
        )
        job_id = scheduler.submit(data_directory, submit_opts, tasks_per_node=tasks_per_node)

        # Structured result for programmatic callers (e.g. `crab run --json`).
        return {
            "job_id": job_id,
            "data_dir": data_directory,
            "system": safe_system,
        }

    def _run_worker(
        self,
        config: dict[str, Any],
        environment: dict[str, Any],
        output_dir: str,
        settings: ExecutionSettings = SLURM_DEFAULT,
    ):
        self.log.info("Worker started")

        orig_env = os.environ.copy()

        # Expand all values against the original env snapshot before any mutation,
        # so that keys within `environment` do not cross-pollinate each other's expansions.
        expanded = {k: os.path.expandvars(str(v)) for k, v in environment.items()}
        os.environ.update(expanded)

        try:
            scheduler = scheduler_for(settings, self.log, CRAB_ROOT)
            full_node_list = scheduler.node_list()
            if settings.scheduler == "local":
                # A local job uses the first `numnodes` hosts; a Slurm list is the allocation.
                try:
                    full_node_list = full_node_list[
                        : int(config.get("global_options", {})["numnodes"])
                    ]
                except (KeyError, TypeError, ValueError):
                    pass
            self.log.info(f"Allocated {len(full_node_list)} node(s)")

            global_opts = config.get("global_options", {})
            layout_record = None
            if "layout" in global_opts:
                layout_record = _layout_record(
                    global_opts, full_node_list, settings, scheduler, self.log, output_dir
                )
            if layout_record is None:
                write_provenance(output_dir, config, full_node_list, settings)
            else:
                write_provenance(output_dir, config, full_node_list, settings, layout=layout_record)

            experiments = config.get("experiments", {})
            sorted_exp_ids = sorted(experiments.keys())
            total_exps = len(sorted_exp_ids)

            failed: list[str] = []
            for idx, exp_id in enumerate(sorted_exp_ids, 1):
                exp_config = experiments[exp_id]
                self.log.info(f"Starting experiment [{idx}/{total_exps}]: {exp_id}")

                runner = ExperimentRunner(
                    exp_name=exp_id,
                    config=exp_config,
                    global_options=global_opts,
                    node_list=full_node_list,
                    output_dir=output_dir,
                    logger=self.log,
                    settings=settings,
                    layout_groups=layout_record["groups"] if layout_record else None,
                )
                try:
                    runner.setup()
                    runner.execute(output_dir)
                    runner.save_results()
                except Exception as e:
                    self.log.error(f"Experiment {exp_id} failed: {e}")
                    import traceback

                    traceback.print_exc()
                    failed.append(exp_id)
                finally:
                    runner.teardown()
                    time.sleep(2)

            self.log.info("All experiments finished")
            # The other experiments still ran; the job itself must end failed (its exit status
            # is the Slurm job state and the local job's local_exit_code).
            if failed:
                raise RuntimeError(
                    f"{len(failed)} of {total_exps} experiments failed: {', '.join(failed)}"
                )

        finally:
            os.environ.clear()
            os.environ.update(orig_env)
