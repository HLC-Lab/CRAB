"""Schedule building and the event loop of a single run of an experiment."""

import time
from dataclasses import dataclass
from typing import Any

from crab.core.execution.settings import LauncherSpec

from ..process import end_job, run_job, stop_processes
from ..process.manager import _collect_stderr, _warn_if_stderr_open
from .failures import write_error_log


@dataclass
class Schedule:
    """How the apps of an experiment start and stop within one run."""

    dependency_map: dict[int, int]
    static_schedule: list[tuple[int, str, float]]
    rel_durations: dict[int, float]  # seconds from the app's launch to its stop


@dataclass
class RunOutcome:
    """What the event loop of one run reports back to the run loop."""

    run_successful: bool
    experiment_status: str


def build_schedule(apps: list[Any]) -> Schedule:
    # Schedule Logic Preparation
    dependency_map = {}
    static_schedule = []
    rel_durations = {}

    # Build Schedule
    for i, app in enumerate(apps):
        # Start
        if app.start_string.startswith("s"):
            dependency_map[i] = int(app.start_string[1:])
        else:
            static_schedule.append((i, "s", float(app.start_string)))

        # End
        if app.config_end and app.config_end != "f":
            rel_durations[i] = float(app.config_end)

    return Schedule(dependency_map, static_schedule, rel_durations)


def run_events(
    apps: list[Any],
    launchers: list[LauncherSpec],
    schedule: Schedule,
    run_log: Any,
    data_path: Any,
    exp_dir: str,
    timeout: float,
    global_start: float,
    run_start: float,
    experiment_status: str,
) -> RunOutcome:
    """Runs the apps of one run until every one is done or the hard timeout hits."""
    dependency_map = schedule.dependency_map
    static_schedule = schedule.static_schedule
    rel_durations = schedule.rel_durations
    run_successful = True

    # Reset ephemeral schedule for this run
    curr_schedule = sorted(static_schedule, key=lambda x: x[2])
    curr_deps = dependency_map.copy()
    running = set()
    finished = set()

    def schedule_end(aid: int) -> None:
        # From the launch itself, which can be later than planned.
        if aid in rel_durations:
            curr_schedule.append((aid, "k", time.time() - run_start + rel_durations[aid]))
            curr_schedule.sort(key=lambda x: x[2])

    f_app_ids = {i for i, app in enumerate(apps) if str(app.config_end) == "f"}

    # Inner Event Loop
    while True:
        now = time.time() - run_start

        # 1. Time-based events
        while curr_schedule and curr_schedule[0][2] <= now:
            aid, action, _ = curr_schedule.pop(0)
            if action == "s":
                if aid not in running:
                    app_log = run_log.enter(f"App {aid}")
                    concurrent = bool(len(static_schedule) > 1 or dependency_map or rel_durations)

                    merged_pre_commands = apps[aid].get_pre_commands()

                    run_job(
                        apps[aid],
                        launchers[aid],
                        logger=app_log,
                        pre_commands=merged_pre_commands,
                        live_stream=concurrent,
                        data_path=data_path,
                    )

                    running.add(aid)
                    schedule_end(aid)
            elif action == "k":
                if aid in running:
                    end_job(apps[aid], run_log)
                    running.remove(aid)
                    finished.add(aid)
        # 2. Check process status
        for aid in list(running):
            proc = apps[aid].process
            if proc.poll() is not None:
                app_log = run_log.enter(f"App {aid}")
                try:
                    # Ensure silent thread is finished reading
                    if hasattr(apps[aid], "_stream_thread") and apps[aid]._stream_thread:
                        apps[aid]._stream_thread.join(timeout=2.0)

                    # Both pipes are drained by reader threads; stderr is in their buffer,
                    # not in the pipe (communicate() would return b"").
                    err = _collect_stderr(apps[aid])
                    _warn_if_stderr_open(apps[aid], app_log)

                    # Reconstruct stdout from the buffer
                    out = b"".join(getattr(apps[aid], "raw_stdout_buffer", []))

                    apps[aid].set_output(out, err)

                    exit_code = proc.returncode
                    if exit_code != 0:
                        app_log.error(f"FAILED  exit={exit_code}")
                        run_successful = False

                        if experiment_status != "TIMEOUT":
                            experiment_status = "FAILED"

                        # Extract both streams
                        stdout_text = (
                            out.decode("utf-8", errors="replace") if isinstance(out, bytes) else out
                        )
                        stderr_text = (
                            err.decode("utf-8", errors="replace") if isinstance(err, bytes) else err
                        )

                        # Forward BOTH streams to the console if they exist
                        if stdout_text.strip():
                            app_log.app_output("STDOUT Dump:", stdout_text)
                        if stderr_text and stderr_text.strip():
                            app_log.app_output("STDERR Dump:", stderr_text)

                        write_error_log(exp_dir, aid, exit_code, stdout_text, stderr_text, app_log)
                    else:
                        app_log.info("FINISHED  exit=0")
                        # REMOVED: The logic that forwarded 'out' to app_log.app_output
                        # Data is now silently waiting in self.apps[aid].stdout for the CSV parser.

                except Exception as e:
                    app_log.error(f"Failed reading output: {e}")
                    run_successful = False
                    if experiment_status != "TIMEOUT":
                        experiment_status = "FAILED"
                    apps[aid].process = None  # nothing readable to collect

                running.remove(aid)
                finished.add(aid)
                # Its planned stop would keep the loop, and so the run, open until then.
                curr_schedule[:] = [e for e in curr_schedule if e[:2] != (aid, "k")]

        # 3. Check Dependencies
        started_deps = []
        for waiter, target in curr_deps.items():
            if target in finished:
                dep_log = run_log.enter(f"App {waiter}")

                merged_pre_commands = apps[waiter].get_pre_commands()

                run_job(
                    apps[waiter],
                    launchers[waiter],
                    logger=dep_log,
                    pre_commands=merged_pre_commands,
                    live_stream=True,
                    data_path=data_path,
                )

                running.add(waiter)
                schedule_end(waiter)
                started_deps.append(waiter)
        for s in started_deps:
            del curr_deps[s]

        if not curr_schedule and not curr_deps and not (running - f_app_ids):
            break

        # Check if the global elapsed time has exceeded the timeout
        if (time.time() - global_start) >= timeout:
            run_log.error(f"HARD TIMEOUT: Experiment exceeded {timeout}s mid-run.")
            experiment_status = "TIMEOUT"
            labels = {apps[aid].process.pid: f"App {aid}" for aid in running}
            stop_processes([apps[aid].process for aid in running], run_log, labels=labels)
            break  # Break the inner loop, forcing a teardown

        time.sleep(0.05)

    return RunOutcome(run_successful, experiment_status)


def kill_f_apps(apps: list[Any], run_log: Any) -> None:
    # Stop the "f" apps still running now that all other work is done: one shared grace, then
    # end_job collects each one's output.
    leftover = [
        app
        for app in apps
        if str(app.config_end) == "f" and app.process is not None and app.process.poll() is None
    ]
    if leftover:
        labels = {app.process.pid: f"App {app.id_num}" for app in leftover}
        stop_processes([app.process for app in leftover], run_log, labels=labels)
        for app in leftover:
            end_job(app, run_log)
