import argparse
import importlib
import importlib.util
import math
import os
import subprocess
import sys

import argcomplete
from argcomplete.completers import FilesCompleter


def _minutes_arg(value: str) -> float:
    """A duration in minutes on the command line: a finite number >= 0."""
    try:
        minutes = float(value)
    except ValueError:
        minutes = math.nan
    if not math.isfinite(minutes) or minutes < 0:
        raise argparse.ArgumentTypeError(
            f"invalid idle wait {value!r}: must be a number of minutes >= 0"
        )
    return minutes


def _interval_arg(value: str) -> float:
    """A sampling interval in seconds on the command line: a finite number from 0.1 to 60."""
    try:
        seconds = float(value)
    except ValueError:
        seconds = math.nan
    if not math.isfinite(seconds) or not 0.1 <= seconds <= 60:
        raise argparse.ArgumentTypeError(
            f"invalid interval {value!r}: must be a number of seconds from 0.1 to 60"
        )
    return seconds


def _preset_completer(prefix, parsed_args, **kwargs):
    """Dynamically loads the merged presets for tab-autocompletion."""
    from pathlib import Path

    from crab import paths
    from crab.cli.presets import load_all_presets

    base_dir = paths.crab_home()
    try:
        all_presets = load_all_presets(Path(base_dir))
        return [name for name in all_presets if name.startswith(prefix)]
    except Exception:
        return []


def handle_run(args):
    from crab.cli.orchestrator import execute_orchestrator

    only = args.only.split(",") if getattr(args, "only", None) else None
    execute_orchestrator(
        args.app_config_file,
        args.preset,
        args.log_level,
        as_json=getattr(args, "json", False),
        only=only,
        idle_wait=getattr(args, "idle_wait", None),
    )


# --- Machine-readable introspection seam (consumed by the web dashboard) ---


def handle_info(args):
    from crab import release_line
    from crab.cli import contract

    data = contract.gather_info()
    data["crab_line"] = release_line.RELEASE_LINE

    def human(d):
        print(f"CRAB {release_line.display_version()}  (contract schema v{d['schema']})")
        print(f"root: {d['crab_root']}")
        print(f"layout: {d['layout']}")
        print(f"overrides: {d['presets_overrides']}")
        if not any(source["exists"] for source in d["presets_sources"]):
            print("no shared presets folder exists: run `crab update` to fetch crab-wrappers")
        if "presets_error" in d:
            print(f"presets error: {d['presets_error']}")
        print("presets:")
        for p in d["presets"]:
            needs = f"  (needs setup: {', '.join(p['needs'])})" if p["needs"] else ""
            print(f"  {p['name']:<14} {p['description']}{needs}")

    contract.emit(data, args.json, human)


def handle_list_benchmarks(args):
    from crab.cli import contract

    data = contract.gather_benchmarks()

    def human(d):
        print(f"Installed benchmarks ({len(d['benchmarks'])}):")
        for b in d["benchmarks"]:
            arch = f" [{b['target_arch']}]" if b.get("target_arch") else ""
            print(f"  {b['id']}{arch}  ({b.get('type')})")
        print(f"\nWrappers ({len(d['wrappers'])}):")
        for w in d["wrappers"]:
            tag = "" if w["loadable"] else "  (unloadable)"
            print(f"  {w['relpath']}{tag}")

    contract.emit(data, args.json, human)


def handle_nodes(args):
    from crab.cli import contract

    data = contract.gather_nodes(preset=args.preset)

    def human(d):
        if "error" in d:
            return
        if d.get("scheduler") == "local":
            print("hosts:")
            for h in d["hosts"]:
                cores = "?" if h["cores"] is None else h["cores"]
                print(f"  {h['name']:<18} cores={cores}")
            return
        if not d["available"]:
            print(f"sinfo unavailable: {d.get('note', 'n/a')}")
            return
        print("partitions:")
        for p in d["partitions"]:
            print(f"  {p['name']:<18} avail={p.get('avail', '?')} nodes={p.get('nodes', '?')}")
        print(f"node tokens: {len(d['nodes'])}")

    contract.emit(data, args.json, human)
    if "error" in data:
        print(f"crab: {data['error']}", file=sys.stderr)
        sys.exit(1)


def _node_detail_human(d):
    """Print the short summary of a `crab fabric --node` answer."""
    if not d["available"]:
        for note in d["notes"]:
            print(note)
        return
    profile = d["profile"]
    cpus = "?" if profile["cpus"] is None else profile["cpus"]
    gpu_type = f" ({profile['gpu_type']})" if profile["gpu_type"] else ""
    print(f"{d['host']}: {d['state'] or 'state unknown'}")
    print(f"profile ({d['sources']['profile']}): cpus={cpus}, {profile['gpus']} GPUs{gpu_type}")
    if d["job"]:
        print(f"your job: {d['job']['id']} {d['job']['name']}")
    print(f"topology: {'declared by the preset' if d['topology'] else 'none declared'}")
    if d["probe"]:
        node = d["probe"]
        print(
            f"probe ({d['sources']['probe']}, {d['probed_at']}): "
            f"{len(node['gpus'])} GPUs, {len(node['nics'])} NIC ports"
        )
    else:
        print("probe: none")
    for note in d["notes"]:
        print(f"note: {note}")


def _fabric_human(d):
    """Print the short summary of a `crab fabric` answer (static, `--state` or `--node`)."""
    from crab.core.allocation.hostlist import expand_hostlist

    if "error" in d:
        return
    if "node_detail_version" in d:
        _node_detail_human(d)
        return
    if d.get("available") is False:
        print(f"sinfo unavailable: {d.get('note', 'n/a')}")
        return
    if "states" in d:
        for bucket, hosts in d["states"].items():
            print(f"{bucket}: {len(expand_hostlist(hosts))} hosts")
        if "note" in d:
            print(d["note"])
        return
    fabric = d["fabric"]
    print(f"hosts: {len(expand_hostlist(fabric['hosts']))}")
    print(f"scheduler: {d['scheduler']}")
    print(f"source: {fabric['source']}")
    print("levels:")
    for level in fabric["levels"]:
        count = sum(1 for g in fabric["groups"] if g["level"] == level["index"])
        print(f"  {level['name']}: {count} groups")
    print("profiles:")
    for p in fabric["profiles"]:
        cpus = "?" if p["cpus"] is None else p["cpus"]
        gpu_type = f" ({p['gpu_type']})" if p["gpu_type"] else ""
        print(
            f"  {p['id']}: {len(expand_hostlist(p['hosts']))} hosts, "
            f"{p['gpus']} GPUs{gpu_type}, cpus={cpus}"
        )
    if fabric["notes"]:
        print("notes:")
        for note in fabric["notes"]:
            print(f"  {note}")


def handle_fabric(args):
    import json

    from crab.cli import contract, fabric_extras

    stray = fabric_extras.stray_forecast_flag(args)
    if stray is not None:
        print(f"crab fabric: error: {stray} needs --forecast", file=sys.stderr)
        sys.exit(2)
    if args.node is not None:
        data = contract.gather_node_detail(args.node, preset=args.preset)
        human = _fabric_human
    elif args.pulse:
        data = contract.gather_pulse(preset=args.preset)
        human = fabric_extras.pulse_human
    elif args.forecast:
        data = contract.gather_forecast(**fabric_extras.forecast_kwargs(args))
        human = fabric_extras.forecast_human
    else:
        data = contract.gather_fabric(preset=args.preset, state=args.state)
        human = _fabric_human
    if args.json:
        print(json.dumps(data, separators=(",", ":")))
    else:
        human(data)
    if "error" in data:
        print(f"crab: {data['error']}", file=sys.stderr)
        sys.exit(1)


_JOBS_TABLE_ROWS = 40


def _jobs_human(d):
    """Print the short table of a `crab jobs` answer: running jobs, then pending ones."""
    if "error" in d:
        return
    if d.get("available") is False:
        print(f"queue unavailable: {d.get('note', 'n/a')}")
        return
    counts = d["counts"]
    print(
        f"running: {counts['running']}, pending: {counts['pending']}, "
        f"nodes busy: {counts['nodes_busy']}"
    )
    if d["visibility"] == "own":
        print("the site hides other users' jobs: own jobs only")
    elif d["visibility"] == "mine":
        print(f"jobs of {d['user']} only")
    elif d["visibility"] == "unknown":
        print("could not tell whether the site hides other users' jobs")
    rows = d["running"] + d["pending"]
    print(f"{'id':<16} {'user':<10} {'state':<8} {'nodes':>5}  {'left / start':<20} name")
    for job in rows[:_JOBS_TABLE_ROWS]:
        when = job["left"] if job["state"] == "RUNNING" else job["start"]
        print(
            f"{job['id']:<16} {job['user']:<10} {job['state']:<8} {job['node_count']:>5}  "
            f"{when or '-':<20} {job['name']}"
        )
    if len(rows) > _JOBS_TABLE_ROWS:
        print(f"{len(rows) - _JOBS_TABLE_ROWS} more")


def handle_jobs(args):
    import json

    from crab.cli import contract

    data = contract.gather_jobs(preset=args.preset, mine=args.mine, usage=args.usage)
    if args.json:
        print(json.dumps(data, separators=(",", ":")))
    else:
        _jobs_human(data)
    if "error" in data:
        print(f"crab: {data['error']}", file=sys.stderr)
        sys.exit(1)


_TRAFFIC_TABLE_ROWS = 40


def _traffic_human(d):
    """Print the short table of a `crab traffic` answer: one row per host and NIC."""
    if "error" in d:
        return
    if d.get("available") is False:
        print(f"traffic unavailable: {d.get('note', 'n/a')}")
        return
    if d["measured"]:
        print(f"measured {len(d['hosts'])} nodes over {d['interval_s']:g} s")
        print(f"{'host':<16} {'nic':<14} {'out Gb/s':>9} {'in Gb/s':>9} {'wait/s':>10}")
        rows = [(host, nic) for host, entry in d["hosts"].items() for nic in entry["nics"]]
        for host, nic in rows[:_TRAFFIC_TABLE_ROWS]:
            cells = [nic["gbps_out"], nic["gbps_in"], nic["xmit_wait_per_s"]]
            out, inn, wait = ("-" if value is None else f"{value:g}" for value in cells)
            print(f"{host:<16} {nic['name']:<14} {out:>9} {inn:>9} {wait:>10}")
        if len(rows) > _TRAFFIC_TABLE_ROWS:
            print(f"{len(rows) - _TRAFFIC_TABLE_ROWS} more")
    else:
        print("nothing measured")
    for entry in d["failed"]:
        print(f"failed: {entry['host'] or 'job ' + entry['job']}: {entry['reason']}")
    if d["skipped_jobs"]:
        print(f"{d['skipped_jobs']} more running jobs were not sampled")
    if d["links_source"]:
        stale = " (stale)" if d["links_stale"] else ""
        print(f"admin link loads: {len(d['links'])} links{stale}")
    for note in d["notes"]:
        print(f"note: {note}")


def handle_traffic(args):
    import json
    import socket
    from pathlib import Path

    from crab.cli import contract
    from crab.core.execution.nic_counters import take_sample
    from crab.core.execution.probe_sysfs import DEFAULT_SYSFS

    if args.sample:
        # Runs ON a compute node (see `crab.core.allocation.traffic`): one JSON line, no logs.
        host = os.environ.get("SLURMD_NODENAME") or socket.gethostname()
        sysfs = Path(args.sysfs) if args.sysfs else Path(DEFAULT_SYSFS)
        print(json.dumps(take_sample(sysfs, host, args.interval), separators=(",", ":")))
        return
    data = contract.gather_traffic(preset=args.preset, interval_s=args.interval)
    if args.json:
        print(json.dumps(data, separators=(",", ":")))
    else:
        _traffic_human(data)
    if "error" in data:
        print(f"crab: {data['error']}", file=sys.stderr)
        sys.exit(1)


def handle_status(args):
    from crab.cli import contract

    data = contract.gather_status(args.job_ids)

    def human(d):
        for j in d["jobs"]:
            print(f"  {j['job_id']:<12} {j['state']:<12} ({j.get('source', '')})")

    contract.emit(data, args.json, human)


def handle_history(args):
    from crab.cli import contract

    data = contract.gather_history(system=args.system)

    def human(d):
        print(f"{len(d['experiments'])} experiment(s):")
        for e in d["experiments"]:
            print(
                f"  [{e['status']:<9}] {e['system']}/{e['job_name']}/{e['experiment_name']}  "
                f"{e['timestamp']}  apps={e['apps_list']}"
            )

    contract.emit(data, args.json, human)


def handle_cancel(args):
    from crab.cli import contract

    data = contract.gather_cancel(args.job_id)

    def human(d):
        if d["cancelled"]:
            print(f"Cancelled job {d['job_id']}.")
        else:
            print(f"Could not cancel job {d['job_id']}: {d['detail']}")

    contract.emit(data, args.json, human)


def handle_logs(args):
    import json

    from crab.cli import contract

    if args.layout:
        data = contract.gather_layout_record(args.data_dir)

        def human(d):
            if d["layout"] is not None:
                print(json.dumps(d["layout"], indent=2))
            elif d["note"]:
                print(f"No layout record in this job: {d['note']}")
            else:
                print("No layout record in this job.")

    elif args.experiment:
        data = contract.gather_experiment_logs(args.data_dir, args.experiment)

        def human(d):
            if not d["files"]:
                print("No per-app error logs (nothing failed in this experiment).")
            for f in d["files"]:
                note = " (truncated to last bytes)" if f["truncated"] else ""
                print(f"[app {f['app_id']}] {f['path']}{note}:")
                print(f["content"])

    else:
        data = contract.gather_logs(args.data_dir)

        def human(d):
            for stream in ("stdout", "stderr"):
                s = d[stream]
                if not s["exists"]:
                    print(f"[{stream}] {s['path']}: not written yet")
                    continue
                note = " (truncated to last bytes)" if s["truncated"] else ""
                print(f"[{stream}] {s['path']}{note}:")
                print(s["content"])

    contract.emit(data, args.json, human)


def handle_setup(args):
    from crab.cli import wrappers_clone
    from crab.cli.progress_render import reporting
    from crab.setup.wizard import run as run_wizard

    with reporting(args):
        wrappers_clone.ensure_wrappers_clone(print)
    run_wizard()


def _local_install_args(extra: str, root=None) -> list[str] | None:
    """pip command installing CRAB with an optional extra, or None for an explicit root without one.

    A checkout installs itself editable; a pip install asks for the `crab-hpc` distribution.
    Never `pip install crab[...]`: `crab` on PyPI is an unrelated package.
    """
    if root is None:
        from crab import paths

        root = paths.checkout_root()
        if root is None:
            return [sys.executable, "-m", "pip", "install", f"crab-hpc[{extra}]"]
    if not os.path.isfile(os.path.join(root, "pyproject.toml")):
        return None
    return [sys.executable, "-m", "pip", "install", "-e", f"{root}[{extra}]"]


_WEB_EXTRA_PACKAGES = ("fastapi", "uvicorn", "asyncssh")


def _missing_web_packages() -> list[str]:
    """Web-extra packages the dashboard needs at startup that are not importable."""
    return [name for name in _WEB_EXTRA_PACKAGES if importlib.util.find_spec(name) is None]


def handle_web(args):
    """
    Launch the web dashboard with lazy loading and auto-installation
    of optional dependencies (offers to install them on first use).
    """
    try:
        if _missing_web_packages():
            # crab.web.run imports uvicorn lazily, so importing it alone would not notice.
            raise ImportError("web extra not installed")
        # Delayed import to avoid the 'import tax' on every CLI invocation.
        from crab.web.run import run_server
    except ImportError:
        print("[!] Web dashboard dependencies (fastapi, uvicorn, asyncssh) are not installed.")
        try:
            confirm = input(
                "Would you like to install the 'web' optional dependencies now? (y/N): "
            ).lower()
        except EOFError:
            return

        if confirm == "y":
            print(f"[*] Installing web dependencies into {sys.prefix}...")
            try:
                install_args = _local_install_args("web")
                if install_args is None:
                    raise RuntimeError("no CRAB checkout found to install from")
                from crab import paths

                subprocess.check_call(install_args, cwd=paths.neutral_dir())
                print("[+] Installation successful. Launching dashboard...")
                importlib.invalidate_caches()
                from crab.web.run import run_server
            except Exception as e:
                print(f"[ERROR] Auto-installation failed: {e}")
                from crab import paths

                if paths.is_checkout():
                    print("Please run 'pip install -e .[web]' from your CRAB checkout to fix this.")
                else:
                    print("Please run 'pipx install --force \"crab-hpc[web]\"' to fix this.")
                return
        else:
            print("Aborting. The web dashboard requires optional dependencies to run.")
            return

    run_server(
        host=args.host, port=args.port, open_browser=not args.no_browser, verbose=args.verbose
    )


def handle_worker(args):
    from crab.cli.orchestrator import execute_worker

    execute_worker(args.workdir, args.log_level)


def handle_export(args):
    from crab.cli.export import handle_export as _handle_export

    _handle_export(args)


def cli_router():
    from crab.release_line import display_version

    parser = argparse.ArgumentParser(prog="crab", description="CRAB Benchmarking Framework")
    parser.add_argument("--version", action="version", version=f"crab {display_version()}")
    # 'metavar' is used to hide the "worker" entry
    subparsers = parser.add_subparsers(
        title="commands",
        dest="command",
        metavar="{setup,run,validate,web,export,info,doctor,list-benchmarks,nodes,status,history,cancel,logs,parse,wrappers,receipts,presets,update}",
    )
    subparsers.required = True

    from crab.cli import doctor

    # `crab doctor` runs from here, before the other commands are set up and before the folder
    # variables are checked: it reports a bad CRAB_* value or a missing package itself, and
    # either one can stop the imports below.
    if sys.argv[1:2] == ["doctor"]:
        doctor.register(subparsers)
        args = parser.parse_args()
        args.func(args)
        return

    # 1. Setup Command
    parser_setup = subparsers.add_parser("setup", help="Launch the interactive setup wizard")
    parser_setup.set_defaults(func=handle_setup)

    # 2. Run Command
    parser_run = subparsers.add_parser("run", help="Run a benchmark experiment")
    parser_run.add_argument(
        "app_config_file", help="Path to the JSON benchmark config."
    ).completer = FilesCompleter(allowednames=(".json",))
    parser_run.add_argument(
        "-p", "--preset", help="Name of the preset to use."
    ).completer = _preset_completer
    parser_run.add_argument("--log-level", dest="log_level", default=None, help="Log verbosity.")
    parser_run.add_argument(
        "--json", action="store_true", help="Print the submit result as JSON (logs go to stderr)."
    )
    parser_run.add_argument(
        "--only",
        default=None,
        help="Comma-separated experiment key(s) to run, skipping the rest of the config.",
    )
    parser_run.add_argument(
        "--idle-wait",
        type=_minutes_arg,
        default=None,
        metavar="MIN",
        help="Wait up to MIN minutes for the layout's picked nodes to be idle before submitting.",
    )
    parser_run.set_defaults(func=handle_run)

    from crab.cli import validate

    validate.register(subparsers, _preset_completer)

    from crab.cli import presets_show

    presets_show.register(subparsers, _preset_completer)

    # 3. Web Command
    parser_web = subparsers.add_parser("web", help="Launch the local web dashboard")
    parser_web.add_argument("--host", default=None, help="Bind host (default: 127.0.0.1).")
    parser_web.add_argument("--port", type=int, default=None, help="Bind port (default: 8899).")
    parser_web.add_argument(
        "--no-browser", action="store_true", help="Do not open a browser on start."
    )
    parser_web.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="Verbose logging (startup + per-request access logs).",
    )
    parser_web.set_defaults(func=handle_web)

    # 4. Introspection commands (machine-readable seam for the web dashboard)
    def _add_json_flag(p):
        p.add_argument(
            "--json", action="store_true", help="Emit machine-readable JSON instead of text."
        )
        return p

    parser_info = subparsers.add_parser("info", help="Show version, root, and available presets")
    _add_json_flag(parser_info).set_defaults(func=handle_info)

    doctor.register(subparsers)  # for --help and completion; it runs from the branch above

    parser_lb = subparsers.add_parser(
        "list-benchmarks", help="List installed benchmarks and discovered wrappers"
    )
    _add_json_flag(parser_lb).set_defaults(func=handle_list_benchmarks)

    parser_nodes = subparsers.add_parser(
        "nodes", help="Show Slurm partitions and nodes (via sinfo), or a local preset's hosts"
    )
    parser_nodes.add_argument(
        "-p", "--preset", default=None, help="Show this preset's nodes (local: its hosts)."
    ).completer = _preset_completer
    _add_json_flag(parser_nodes).set_defaults(func=handle_nodes)

    parser_fabric = subparsers.add_parser(
        "fabric",
        help=(
            "Show the cluster's switch tree and node state (via scontrol and sinfo), "
            "or a local preset's hosts"
        ),
    )
    parser_fabric.add_argument(
        "-p", "--preset", default=None, help="Show this preset's fabric (local: its hosts)."
    ).completer = _preset_completer
    fabric_mode = parser_fabric.add_mutually_exclusive_group()
    fabric_mode.add_argument(
        "--state",
        action="store_true",
        help="Print only the node states (one sinfo call).",
    )
    fabric_mode.add_argument(
        "--node",
        default=None,
        metavar="HOST",
        help=(
            "Show one node: its Slurm profile, the preset's topology and the best probe (live "
            "through your own running job on it, else cached). Submits no job."
        ),
    )
    from crab.cli import fabric_extras

    fabric_extras.add_pulse_and_forecast(parser_fabric, fabric_mode)
    _add_json_flag(parser_fabric).set_defaults(func=handle_fabric)

    parser_jobs = subparsers.add_parser(
        "jobs",
        help="Show the cluster's running and pending jobs (one squeue call)",
    )
    parser_jobs.add_argument(
        "-p", "--preset", default=None, help="Use this preset (a local preset has no queue)."
    ).completer = _preset_completer
    parser_jobs.add_argument(
        "--mine",
        action="store_true",
        help="Show only your own jobs.",
    )
    parser_jobs.add_argument(
        "--usage",
        action="store_true",
        help=(
            "With --json: add the live usage of your own running jobs, from sstat (CPU and memory "
            "per step) and sacct (energy). A read the site refuses is left out."
        ),
    )
    _add_json_flag(parser_jobs).set_defaults(func=handle_jobs)

    parser_traffic = subparsers.add_parser(
        "traffic",
        help=(
            "Measure the NIC traffic of the nodes of your own running jobs "
            "(one srun --overlap step per job; submits nothing)"
        ),
    )
    parser_traffic.add_argument(
        "-p", "--preset", default=None, help="Use this preset (a local preset has no jobs)."
    ).completer = _preset_completer
    parser_traffic.add_argument(
        "--interval",
        type=_interval_arg,
        default=2.0,
        metavar="SECONDS",
        help="Seconds between the two counter readings (default: 2).",
    )
    parser_traffic.add_argument("--sample", action="store_true", help=argparse.SUPPRESS)
    parser_traffic.add_argument("--sysfs", default=None, help=argparse.SUPPRESS)
    _add_json_flag(parser_traffic).set_defaults(func=handle_traffic)

    parser_status = subparsers.add_parser(
        "status", help="Show the state of local-<n> and Slurm job ids"
    )
    parser_status.add_argument(
        "job_ids", nargs="*", help="Job ids to query: local-<n> (local) or digits (Slurm)."
    )
    _add_json_flag(parser_status).set_defaults(func=handle_status)

    parser_history = subparsers.add_parser(
        "history", help="List past experiments from metadata.csv"
    )
    parser_history.add_argument("-s", "--system", default=None, help="Limit to one system.")
    _add_json_flag(parser_history).set_defaults(func=handle_history)

    parser_cancel = subparsers.add_parser("cancel", help="Cancel a local-<n> or Slurm job")
    parser_cancel.add_argument(
        "job_id", help="Job id to cancel: local-<n> (local) or digits (Slurm)."
    )
    _add_json_flag(parser_cancel).set_defaults(func=handle_cancel)

    parser_logs = subparsers.add_parser(
        "logs", help="Read a job's captured stdout/stderr from its data directory"
    )
    parser_logs.add_argument("--data-dir", required=True, help="Job's data directory.")
    logs_mode = parser_logs.add_mutually_exclusive_group()
    logs_mode.add_argument(
        "--experiment",
        default=None,
        help="Read this experiment's per-app error logs instead of the job's slurm logs.",
    )
    logs_mode.add_argument(
        "--layout",
        action="store_true",
        help="Print the layout record saved in the job's crab_run.json instead of its logs.",
    )
    _add_json_flag(parser_logs).set_defaults(func=handle_logs)

    # 5. Export Command
    parser_export = subparsers.add_parser(
        "export", help="Export results as a self-contained HTML dashboard"
    )
    parser_export.add_argument(
        "data_dir", help="Path to the directory containing experiment results."
    ).completer = FilesCompleter()
    parser_export.add_argument(
        "-o", "--output", default=None, help="Output HTML file (default: crab_export.html)."
    )
    parser_export.set_defaults(func=handle_export)

    # 6. Wrapper tooling: crab parse, crab wrappers, crab receipts
    from crab.cli import wrappers_cmd

    wrappers_cmd.register(subparsers)

    from crab.cli import update

    update.register(subparsers)

    from crab.cli import probe

    probe.register(subparsers)

    # 7. Worker Command (Hidden)
    parser_worker = subparsers.add_parser("worker", help=argparse.SUPPRESS)
    parser_worker.add_argument("--workdir", required=True)
    parser_worker.add_argument("--log-level", dest="log_level", default=None)
    parser_worker.set_defaults(func=handle_worker)

    argcomplete.autocomplete(parser)
    args = parser.parse_args()

    from crab import paths

    try:
        paths.validate_env_paths()
    except ValueError as exc:
        print(f"crab: {exc}", file=sys.stderr)
        sys.exit(2)

    from crab.setup.memory import ReceiptError

    try:
        args.func(args)
    except ReceiptError as exc:
        print(f"crab: {exc}", file=sys.stderr)
        sys.exit(1)
