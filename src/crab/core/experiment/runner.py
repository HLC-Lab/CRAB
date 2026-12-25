import os
import shutil
import time
from dataclasses import asdict
from typing import Any

from crab.core.allocation.allocator import NodeAllocator
from crab.core.allocation.layout import Layout, group_counts, parse_layout, resolve
from crab.core.config_checks import parse_bool
from crab.core.data.msg_size import msg_size_of
from crab.core.data.parse import collect_run, setup_containers
from crab.core.data.utils import log_data
from crab.core.execution.bind_resolve import RESOLVER_VERSION
from crab.core.execution.node_check_run import AppDevices, run_node_check
from crab.core.execution.placement import Placement, place_experiment
from crab.core.execution.placement_parse import app_ppn, gpu_count_of
from crab.core.execution.settings import (
    SLURM_DEFAULT,
    ExecutionSettings,
    LauncherSpec,
    resolve_launcher,
)
from crab.core.execution.topology import device_env, topology_sha256
from crab.core.provenance import record_experiment_allocation, record_placement
from crab.log import CrabLogger

from ..data import check_CI
from ..process import cancel_leftover_steps, stop_processes
from ..process.signals import hold_sigterm
from .app_output import save_app_output
from .apps import load_apps
from .artifacts import copy_artifacts
from .registry import write_registry_row
from .schedule import build_schedule, kill_f_apps, run_events


class ExperimentRunner:
    """
    Manages the lifecycle of a single experiment within the job.
    Isolates setup, execution, and teardown.
    """

    def __init__(
        self,
        exp_name: str,
        config: dict[str, Any],
        global_options: dict[str, Any],
        node_list: list[str],
        output_dir: str,
        logger: CrabLogger,
        settings: ExecutionSettings | None = None,
        layout_groups: dict[str, list[str]] | None = None,
        layout_seed: int | None = None,
    ):
        self.name = exp_name
        self.config = config
        self.global_opts = global_options
        self.node_list = node_list
        self.log = logger.enter(exp_name)
        # A worker with no preset launches through Slurm's srun.
        self.settings = settings if settings is not None else SLURM_DEFAULT
        # The job's one layout placement (group -> hosts), shared by every experiment.
        self.layout_groups = layout_groups
        self.layout_seed = layout_seed

        # Paths
        self.exp_dir = os.path.join(output_dir, self.name)
        os.makedirs(self.exp_dir, exist_ok=True)

        # Configuration merge (shallow): a local `layout` key replaces the global one entirely.
        local_opts = self.config.get("local_options") or {}
        self.exp_opts = {**self.global_opts, **local_opts}

        # State
        self.apps = []
        self.launchers: list[LauncherSpec] = []
        self.data_containers = []
        # What allocate_experiment returned at setup: mode, seed(s) and each app's nodes.
        self.allocation_record: dict[str, Any] = {}
        # The experiment's ranks per node, which the registry records; an app may set its own.
        self.ppn = app_ppn({}, self.exp_opts, gpu_count_of(self.settings))
        # Epoch seconds when execute began; the registry timestamps a job folder with none by it.
        self.started_at: float | None = None

    def setup(self):
        """Loads apps, workload manager, and calculates node layout."""
        self.log.info("Setting up...")

        # 1. Load Applications
        self.apps = []
        loaded = load_apps(
            self.config.get("apps", {}),
            self.exp_opts,
            self.global_opts,
            self.log,
            self.apps,
            settings=self.settings,
        )
        wrapper_paths = loaded.wrapper_paths
        placed_keys = loaded.placed_keys
        placed_configs = loaded.placed_configs

        # Resolve each app's launcher now, so a bad override or option fails before any run
        launchers: list[LauncherSpec] = []
        for app, wrapper_path in zip(self.apps, wrapper_paths, strict=True):
            try:
                launchers.append(
                    resolve_launcher(
                        self.settings,
                        self.exp_opts,
                        app.get_launcher_override(),
                        app.launcher_hint,
                    )
                )
            except ValueError as error:
                raise ValueError(f"app {app.id_num} ({wrapper_path}): {error}") from error
        self.launchers = launchers

        # 2. Allocate Nodes
        layout, placement, seed = self._effective_layout()
        record = NodeAllocator.allocate_experiment(
            self.apps, self.node_list, layout, placement=placement, seed=seed
        )
        self.allocation_record, lines = record_experiment_allocation(
            os.path.dirname(self.exp_dir), self.name, self.apps, record
        )
        for line in lines:
            self.log.info(line)

        # Which cores and environment each app's ranks get (the warnings are logged by check_config)
        placed = place_experiment(
            self.name,
            placed_keys,
            placed_configs,
            [app.node_list for app in self.apps],
            self.exp_opts,
            self.settings,
            self.node_list,
            self.global_opts,
        )
        nic_env, gpu_env = device_env(self.settings.topology)
        for app, cpu_list, app_env, shared, co_run, nics, gpus in zip(
            self.apps,
            placed.cpu_lists,
            placed.envs,
            placed.shared_cores,
            placed.co_run,
            placed.nics,
            placed.gpus,
            strict=True,
        ):
            app.cpu_list = cpu_list
            app.app_env = app_env
            app.shared_cores = shared
            app.co_run = co_run
            app.nics = nics
            app.gpus = gpus
            app.nic_env = nic_env
            app.gpu_env = gpu_env

        self._check_nodes(placed, placed_keys, placed_configs)

        # 3. Initialize Data Containers
        for app in self.apps:
            if app.collect_flag:
                app.msg_size = msg_size_of(app.args, app.default_msg_size)
                self.data_containers.extend(setup_containers(app))

    def _job_numnodes(self) -> int | None:
        """The job's node count: `numnodes`, else the sum when the global layout gives counts."""
        raw = self.global_opts.get("numnodes")
        if raw is not None:
            try:
                return int(raw)
            except (TypeError, ValueError):
                pass
        raw_layout = self.global_opts.get("layout")
        if raw_layout is not None:
            layout = parse_layout(raw_layout, "global_options")
            try:
                return sum(group_counts(layout, None).values())
            except ValueError:
                return None
        return None

    def _effective_layout(
        self,
    ) -> tuple[Layout | None, dict[str, list[str]] | None, int | None]:
        """The layout that places this experiment's apps, its group hosts, and its seed.

        A local `layout` replaces the job's layout and re-splits the job's nodes; otherwise
        the job's resolved placement is used (or resolved here if no placement was passed).
        """
        local = self.config.get("local_options") or {}
        if "layout" in local:
            layout = parse_layout(
                local["layout"], f"experiment {self.name}: local_options", experiment=True
            )
            numnodes = self._job_numnodes()
            resolution = resolve(layout, group_counts(layout, numnodes), self.node_list, None)
            return layout, resolution.groups, resolution.seed
        raw = self.exp_opts.get("layout")
        if raw is None:
            return None, None, None
        layout = parse_layout(raw, "global_options")
        placement = self.layout_groups
        seed = self.layout_seed
        if placement is None:
            numnodes = self._job_numnodes()
            resolution = resolve(layout, group_counts(layout, numnodes), self.node_list, None)
            placement = resolution.groups
            if seed is None:
                seed = resolution.seed
        return layout, placement, seed

    def _check_nodes(self, placed: Placement, keys: list[str], configs: list[Any]) -> None:
        """Record the `bind` placement, check the nodes of those apps against the preset's topology and
        stop if one is off. The record is written first, so a failed check leaves its problems in it."""
        flagged = [(i, applied) for i, applied in enumerate(placed.binds) if applied is not None]
        topology = self.settings.topology if self.settings is not None else None
        if not flagged or topology is None:
            return
        devices = [
            AppDevices(
                tuple(self.apps[i].node_list),
                tuple(self.apps[i].nics or ()),
                tuple(self.apps[i].gpus or ()),
                tuple(self.apps[i].cpu_list or ()),
                key=keys[i],
                ppn=self.apps[i].ppn,
            )
            for i, _ in flagged
        ]
        notes: list[str] = []
        problems = run_node_check(
            topology, devices, self.launchers[flagged[0][0]], self.exp_dir, notes=notes
        )
        for note in notes:
            self.log.info(f"Node check note: {note}")
        nodes = sorted({node for device in devices for node in device.nodes})
        node_check: dict[str, Any] = {"nodes": nodes, "passed": not problems, "problems": problems}
        if notes:
            node_check["notes"] = notes
        record_placement(
            os.path.dirname(self.exp_dir),
            self.name,
            {
                "resolver_version": RESOLVER_VERSION,
                "topology_sha256": topology_sha256(topology),
                "apps": {
                    keys[i]: {
                        "bind": configs[i]["bind"],
                        "ppn": self.apps[i].ppn,
                        "ranks": [asdict(rank) for rank in applied.ranks],
                        "warnings": list(applied.warnings),
                    }
                    for i, applied in flagged
                },
                "node_check": node_check,
            },
        )
        if problems:
            raise RuntimeError(
                "node check failed before the first run: the preset's topology does not describe "
                "these nodes\n" + "\n".join(f"  - {problem}" for problem in problems)
            )
        self.log.info(f"Node check passed on {len(nodes)} node(s)")

    def execute(self, data_path):
        """Main execution loop (Run -> Wait -> Converge), then the results and the registry row."""
        self.log.info("Execution started")

        # Tracking states initialized before the loop iterations begin
        experiment_status = "COMPLETED"

        # Params
        min_runs = int(self.exp_opts.get("minruns", 10))
        max_runs = int(self.exp_opts.get("maxruns", 20))
        timeout = float(self.exp_opts.get("timeout", 1200.0))
        converge_all = parse_bool(self.exp_opts.get("convergeall", False), "convergeall")
        alpha = float(self.exp_opts.get("alpha", 0.05))
        beta = float(self.exp_opts.get("beta", 0.05))

        # Recupera l'header dalle opzioni globali (dove l'Orchestrator lo ha messo)
        # Default a lista vuota se non esiste. Header is strictly global.
        schedule = build_schedule(self.apps)

        runs = 0
        failed_runs = 0
        ok_runs = 0  # minruns counts these; maxruns and timeout count every started run
        global_start = time.time()
        self.started_at = global_start
        converged = False
        run_open = False  # a run has started and is not counted yet
        recorded = False  # the data and the registry row are written

        try:
            while True:
                # Exit conditions
                elapsed = time.time() - global_start
                if runs >= max_runs or (ok_runs >= min_runs and converged) or elapsed >= timeout:
                    break

                run_log = self.log.enter(f"Run {runs + 1}")
                run_log.info("Started")
                run_open = True

                run_start = time.time()

                # Each app gets its own absolute working directory for this run, so files it
                # writes relative to its cwd never collide with a co-running app's.
                run_root = os.path.abspath(os.path.join(self.exp_dir, f"run_{runs + 1}"))
                for app in self.apps:
                    app.run_dir = os.path.join(run_root, f"app_{app.id_num}")
                    # Where run_job records the launch and the binding report.
                    app.exp_dir = self.exp_dir
                    app.run_number = runs + 1
                    os.makedirs(app.run_dir, exist_ok=True)
                    # An app that does not run (or whose output can't be read) in this run
                    # must not be collected again with the previous run's output.
                    app.process = None
                    app.stdout = None
                    app.stderr = None
                    app.raw_stdout_buffer = []

                outcome = run_events(
                    self.apps,
                    self.launchers,
                    schedule,
                    run_log,
                    data_path,
                    self.exp_dir,
                    timeout,
                    global_start,
                    run_start,
                    experiment_status,
                )
                run_successful = outcome.run_successful
                experiment_status = outcome.experiment_status

                kill_f_apps(self.apps, run_log)

                # Every app is stopped by now (the HARD TIMEOUT break lands here too): a Slurm
                # step that outlived its app would block the next run's sruns on its nodes.
                cancel_leftover_steps(run_log)

                #! It is better to collect the data while we are polling, or we need to print some [INFO] logs to understand it is running or not
                #! read_data is defined from the wrapper, we need to make it clear
                # Collect Data: a parse failure fails the run like a non-zero exit.
                if not collect_run(self.apps, self.data_containers, run_log, run_id=runs + 1):
                    run_successful = False
                    if experiment_status != "TIMEOUT":
                        experiment_status = "FAILED"

                # Failed and successful runs alike, before any cleanup below.
                if parse_bool(self.exp_opts.get("save_app_output", True), "save_app_output"):
                    save_app_output(self.apps, self.exp_dir, runs + 1, run_log)

                # Before any cleanup below can remove the run directory.
                copy_artifacts(self.apps, self.exp_dir, runs + 1, run_log)

                # Remove app directories whose only visible content is the hidden
                # .wrappers/ build artefact (they look empty), then the run directory if
                # nothing is left in it.
                for app in self.apps:
                    _app_dir = getattr(app, "run_dir", None)
                    if _app_dir and os.path.isdir(_app_dir):
                        if not any(f for f in os.listdir(_app_dir) if not f.startswith(".")):
                            shutil.rmtree(_app_dir, ignore_errors=True)
                if os.path.isdir(run_root) and not os.listdir(run_root):
                    os.rmdir(run_root)

                # Clean Dirs Policy
                # Default to True for maximum data safety if the flag is missing
                retain_files = parse_bool(self.exp_opts.get("retain_files", True), "retain_files")

                if not retain_files and run_successful and os.path.exists(run_root):
                    # ignore_errors=True prevents transient parallel filesystem locks
                    # from crashing the orchestrator loop
                    shutil.rmtree(run_root, ignore_errors=True)

                runs += 1
                if run_successful:
                    ok_runs += 1
                else:
                    failed_runs += 1
                run_open = False
                if ok_runs >= min_runs:
                    converged = check_CI(self.data_containers, alpha, beta, converge_all, runs)
                    if converged:
                        self.log.info(f"Converged at run {runs} ({ok_runs} successful)")

            # Before the teardown below: a cancel that lands there finds everything written.
            with hold_sigterm():
                self.save_results()
                self._write_to_registry(experiment_status, runs, failed_runs)
                recorded = True

        except BaseException as e:
            # Keep what the completed runs measured; the run that raised counts as failed.
            # BaseException: a cancel or a walltime reaches the worker as WorkerTerminated.
            if not recorded:
                with hold_sigterm():
                    completed_runs = runs
                    if not isinstance(e, Exception):
                        self._drop_samples_after(completed_runs)
                    if run_open:
                        runs += 1
                        failed_runs += 1
                    self.log.error(
                        f"Experiment stopped in run {runs}: {str(e) or type(e).__name__}"
                    )
                    if completed_runs:
                        try:
                            self.save_results()
                        except Exception as save_error:
                            self.log.error(f"Could not save the completed runs: {save_error}")
                    self._write_to_registry("FAILED", runs, failed_runs)
            raise
        finally:
            self.teardown()

    def teardown(self):
        """Stops every app still running (SIGTERM, then SIGKILL after one shared grace)."""
        running = {}
        for app in self.apps:
            process = getattr(app, "process", None)
            if process and process.poll() is None:
                running[process.pid] = (process, f"App {app.id_num}")
        stop_processes(
            [process for process, _ in running.values()],
            self.log,
            labels={pid: name for pid, (_, name) in running.items()},
        )
        cancel_leftover_steps(self.log)

    def _drop_samples_after(self, last_run: int) -> None:
        """Forget what runs after `last_run` recorded: a signal can land between two appends, and
        log_data needs the containers of an app to line up sample by sample."""
        for container in self.data_containers:
            kept = sum(1 for run_id in container.run_ids if run_id <= last_run)
            for samples in (container.data, container.run_ids, container.valid):
                del samples[kept:]

    def save_results(self):
        """Persists data to disk."""
        if self.data_containers:
            out_fmt = self.exp_opts.get("outformat", "csv")
            prefix = os.path.join(self.exp_dir, "data")
            log_data(out_fmt, prefix, self.data_containers)
            self.log.info(f"Data saved to {self.exp_dir}")

    def _write_to_registry(self, status, total_runs, failed_runs):
        """Appends a data row for this experiment to the system-level metadata.csv."""
        # Target ppn across common layout dictionary keys
        ppn = getattr(self, "ppn", "unknown")
        write_registry_row(
            self.exp_dir,
            self.global_opts,
            ppn,
            self.apps,
            status,
            total_runs,
            failed_runs,
            lambda message: self.log.error(message),
            started_at=self.started_at,
            seed=self.allocation_record.get("seed", ""),
        )
