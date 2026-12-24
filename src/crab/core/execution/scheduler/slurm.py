"""Slurm: the `#SBATCH` header, the job script, `sbatch`, job status and cancel, and node lists."""

from __future__ import annotations

import math
import os
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import datetime
from typing import Any

from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist
from crab.core.allocation.node_detail import NodeJob
from crab.core.allocation.node_facts import NodeFactsHidden, is_denied
from crab.core.allocation.queue import SQUEUE_FORMAT, QueueJob, parse_squeue
from crab.core.execution.scheduler.base import CancelResult, JobStatus, worker_command
from crab.log import CrabLogger

# A command runner returns stdout as text. It raises FileNotFoundError when the
# binary is absent and subprocess.CalledProcessError on a non-zero exit: both
# are caught by the scheduler methods for graceful degradation. Injectable for tests.
CommandRunner = Callable[[list[str]], str]
# Runs a command that may take long and returns stdout; it raises subprocess.TimeoutExpired when
# the command does not finish in the given seconds, and CalledProcessError on a non-zero exit.
TimedRunner = Callable[[list[str], float], str]
# Runs a command that must keep its stderr and exit code (`sbatch --test-only` prints its answer
# on stderr, and a refusal is an exit code). Returns (exit code, stdout, stderr); it raises
# FileNotFoundError when the binary is absent and subprocess.TimeoutExpired on a timeout.
CapturedRunner = Callable[[list[str], float], tuple[int, str, str]]

# The `sinfo -o` columns of the node facts: hostlist, features, GRES, CPUs, memory, partition, state.
_NODE_FACTS_FORMAT = "%N|%f|%G|%c|%m|%P|%T"

# sinfo may put a flag after a node state: `*` not responding, `~` powered off, `#` powering up,
# `!` pending power down, `%` powering down, `$` in a maintenance reservation, `@` pending reboot,
# `^` reboot issued, `-` planned by backfill for a higher priority job, `?` degraded.
_STATE_FLAGS = "*~#!%$@^-?"
# States (and their longer forms) whose nodes cannot host work. Compared on a lower-case
# state with `_` and `-` removed, so `pow_dn`, `power_down` and `powered-down` all match `pow`.
_UNUSABLE_PREFIXES = ("down", "drain", "drng", "fail", "maint", "resv", "unk", "boot", "pow")


def _default_runner(cmd: list[str]) -> str:
    # stderr is piped, not shown: a failed call carries it in the error, which is how a refusal by
    # the site's PrivateData (`Access/permission denied`) is told from any other failure.
    return subprocess.check_output(cmd, text=True, stderr=subprocess.PIPE)


def _default_timed_runner(cmd: list[str], timeout: float) -> str:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=True).stdout


def _default_captured_runner(cmd: list[str], timeout: float) -> tuple[int, str, str]:
    done = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    return done.returncode, done.stdout, done.stderr


def _split_nodelist(s: str) -> list[str]:
    """Split a sinfo nodelist on top-level commas only (not inside brackets)."""
    result, depth, current = [], 0, []
    for ch in s:
        if ch == "[":
            depth += 1
            current.append(ch)
        elif ch == "]":
            depth -= 1
            current.append(ch)
        elif ch == "," and depth == 0:
            if current:
                result.append("".join(current))
            current = []
        else:
            current.append(ch)
    if current:
        result.append("".join(current))
    return result


def _expand_nodelist_token(token: str) -> list[str]:
    """Expand 'prefix[r1,r2]' into ['prefix[r1]', 'prefix[r2]']; pass plain tokens through."""
    start, end = token.find("["), token.rfind("]")
    if start == -1 or end == -1 or end < start:
        return [token]
    prefix, inner = token[:start], token[start + 1 : end]
    return [f"{prefix}[{r}]" for r in inner.split(",") if r]


class SlurmScheduler:
    """Submits CRAB jobs to Slurm.

    Args:
        logger: receives the submit messages and the header warnings.
        crab_root: the CRAB home (kept for the scheduler interface; the job script no longer
            reads it). The script sources `<sys.prefix>/bin/activate` when the running
            interpreter is a venv's and that file exists.
        runner: runs the status, cancel and node-description commands (`squeue`, `sacct`,
            `scancel`, `sinfo`) and returns stdout; defaults to a real subprocess call. On a
            non-zero exit it raises `CalledProcessError` with the command's stderr, so a node
            read can tell a permission denial from any other failure.
        timed_runner: runs the one command with a time limit (`srun` for a node probe) and
            returns stdout; defaults to a real subprocess call.
        captured_runner: runs a command and returns (exit code, stdout, stderr) without raising
            on a non-zero exit (`sbatch --test-only`); defaults to a real subprocess call.
    """

    def __init__(
        self,
        logger: CrabLogger,
        crab_root: str,
        runner: CommandRunner | None = None,
        timed_runner: TimedRunner | None = None,
        captured_runner: CapturedRunner | None = None,
    ) -> None:
        self.log = logger
        self.crab_root = crab_root
        self._run = runner or _default_runner
        self._run_timed = timed_runner or _default_timed_runner
        self._run_captured = captured_runner or _default_captured_runner

    def generate_header(
        self,
        global_opts: dict[str, Any],
        data_directory: str,
        tasks_per_node: int | None = None,
    ) -> list[str]:
        """Generates the list of #SBATCH lines handling defaults, overrides, and security.

        `tasks_per_node` is the job's `--ntasks-per-node` (the largest per-node load, see
        `job_geometry`); None falls back to the global `ppn`.
        """
        # 1. Protected parameters (the framework always wins).
        # Map: key -> value computed by the framework.
        _numnodes = global_opts.get("numnodes")
        _tasks = global_opts.get("ppn", 1) if tasks_per_node is None else tasks_per_node
        protected_defaults = {
            "nodes": f"--nodes={_numnodes}" if _numnodes is not None else None,
            "ntasks-per-node": f"--ntasks-per-node={_tasks}",
            # Common aliases to block
            "N": None,
            "n": None,  # Block -n too, in case the user passes it
        }

        # 2. Overridable defaults.
        # Map: unique key -> full directive string.
        raw_info = str(global_opts.get("extrainfo", "job"))
        safe_info = "".join([c if c.isalnum() else "_" for c in raw_info])[:10]

        directives_map = {
            "job-name": f"--job-name=crab_{safe_info}",
            "output": f"--output={os.path.join(data_directory, 'slurm_output.log')}",
            "error": f"--error={os.path.join(data_directory, 'slurm_error.log')}",
            "time": f"--time={global_opts.get('walltime', '00:10:00')}",
        }

        # Add the protected values to the map (as the base)
        for k, v in protected_defaults.items():
            if v:
                directives_map[k] = v

        # System defaults passed by the orchestrator
        system_defaults = global_opts.get("system_sbatch", [])

        # Parse the system defaults first (lower priority than the user, higher than the base)
        for raw in system_defaults:
            directive = str(raw).strip()
            if "\n" in directive or "\r" in directive:
                self.log.warning(
                    f"Skipping system_sbatch directive containing newlines: {directive!r}"
                )
                continue
            key = directive.lstrip("-").split("=")[0]
            # Never override the protected keys
            if key not in protected_defaults:
                directives_map[key] = directive

        # 3. User directives (from the JSON, final override)
        user_directives = global_opts.get("sbatch_directives", [])

        # Legacy support: a dict instead of a list is converted
        if isinstance(user_directives, dict):
            converted = []
            for k, v in user_directives.items():
                if v is True:
                    converted.append(f"--{k}")
                elif v is False:
                    continue
                else:
                    converted.append(f"--{k}={v}")
            user_directives = converted

        for raw_directive in user_directives:
            directive = str(raw_directive).strip()

            # A. Security check (newline injection)
            if "\n" in directive or "\r" in directive:
                self.log.warning(f"Skipping directive containing newlines: {directive}")
                continue

            # B. Key extraction
            # Example: "--account=ABC" -> "account"
            # Example: "--exclusive" -> "exclusive"
            # Example: "-J jobname" -> "J"
            clean_str = directive.lstrip("-")
            if "=" in clean_str:
                key = clean_str.split("=")[0]
            else:
                key = clean_str.split()[
                    0
                ]  # Handles rare cases like "-J name" passed as a single string

            # C. Conflict resolution
            if key in protected_defaults:
                self.log.warning(
                    f"User directive '{directive}' ignored. '{key}' is managed by CRAB."
                )
                continue

            if key in ["output", "error", "o", "e"]:
                self.log.warning(
                    f"User overrode log path with '{directive}'. Standard logging might be lost."
                )

            # D. Apply (last write wins for user defaults, except protected)
            directives_map[key] = directive

        # A job-level `exclusive: true` asks for the whole node; a user directive already has it.
        if global_opts.get("exclusive") is True and "exclusive" not in directives_map:
            directives_map["exclusive"] = "--exclusive"

        # 4. Rendering: the complete directive strings
        return [f"#SBATCH {v}" for v in directives_map.values()]

    def job_script(
        self,
        job_dir: str,
        global_opts: dict[str, Any],
        tasks_per_node: int | None = None,
        command: str | None = None,
    ) -> str:
        """The text of `crab_job.sh` for `job_dir`; `command` None runs the CRAB worker on it."""
        lines = ["#!/bin/bash", ""]
        lines += self.generate_header(global_opts, job_dir, tasks_per_node)

        venv = os.path.join(sys.prefix, "bin", "activate")
        if sys.prefix != sys.base_prefix and os.path.exists(venv):
            lines += ["", f"source {venv}"]

        # The setup lines passed by the orchestrator in the config
        system_header = global_opts.get("system_header", [])
        if system_header:
            lines += ["", "# --- System Setup (Modules & Environment) ---"]
            for line in system_header:
                if "\n" in str(line) or "\r" in str(line):
                    self.log.warning(f"Skipping system_header line containing newlines: {line!r}")
                    continue
                lines.append(str(line))

        lines += ["", command if command is not None else worker_command(job_dir)]
        return "\n".join(lines) + "\n"

    def submit(
        self,
        job_dir: str,
        global_opts: dict[str, Any],
        tasks_per_node: int | None = None,
        command: str | None = None,
    ) -> str | None:
        """Write `crab_job.sh` into `job_dir`, submit it with `sbatch` and return the job id.

        `tasks_per_node` sizes `--ntasks-per-node`; None keeps the global `ppn`. `command` is what
        the script runs, instead of the CRAB worker (`crab probe --submit`).

        An interrupt after sbatch accepted the job cancels it with `scancel`.

        Raises:
            RuntimeError: if sbatch refuses the job; the message carries Slurm's reason.
        """
        job_dir = os.path.abspath(job_dir)
        script_path = os.path.join(job_dir, "crab_job.sh")
        script = self.job_script(job_dir, global_opts, tasks_per_node, command)
        with open(script_path, "w") as f:
            f.write(script)

        self.log.info(f"Submitting: sbatch {script_path}")
        job_id = None
        try:
            out = subprocess.check_output(
                ["sbatch", script_path], text=True, stderr=subprocess.STDOUT, cwd=job_dir
            )
            m = re.search(r"Submitted batch job (\d+)", out)
            job_id = m.group(1) if m else None
            self.log.info(out.strip())
        except subprocess.CalledProcessError as exc:
            # The output holds Slurm's reason (e.g. an invalid account); without it the user
            # only sees "exit status 1".
            reason = (exc.output or "").strip() or "no message"
            raise RuntimeError(f"sbatch refused the job (exit {exc.returncode}): {reason}") from exc
        except (KeyboardInterrupt, SystemExit):
            if job_id:
                self.log.warning(f"Interrupted: cancelling Slurm job {job_id}")
                subprocess.run(["scancel", job_id], check=False)
            raise
        return job_id

    def node_list(self) -> list[str]:
        """The hostnames of the current Slurm allocation, expanded with `scontrol`.

        Raises:
            RuntimeError: if SLURM_NODELIST is unset, or scontrol prints no hostname.
            subprocess.CalledProcessError: if scontrol exits non-zero.
        """
        nodelist = os.environ.get("SLURM_NODELIST")
        if not nodelist:
            raise RuntimeError(
                "SLURM_NODELIST is not set: are you running inside a Slurm allocation?"
            )
        result = subprocess.run(
            ["scontrol", "show", "hostnames", nodelist],
            stdout=subprocess.PIPE,
            text=True,
            check=True,
        )
        nodes = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        if not nodes:
            raise RuntimeError(f"`scontrol show hostnames {nodelist}` printed no hostname")
        return nodes

    def topology_text(self) -> str | None:
        """The cluster's switch tree from `scontrol show topology`, or None when unreadable.

        A missing `scontrol`, a non-zero exit or empty output gives None: the engine then
        falls back to the preset's `switches` map.
        """
        try:
            text = self._run(["scontrol", "show", "topology"])
        except (OSError, subprocess.SubprocessError):
            return None
        return text if text.strip() else None

    def _run_node_read(self, command: list[str]) -> str:
        """Run a `sinfo` node read; a refusal by the site's `PrivateData` raises `NodeFactsHidden`."""
        try:
            return self._run(command)
        except subprocess.CalledProcessError as error:
            if is_denied(error):
                raise NodeFactsHidden(
                    "Slurm hides node details from users (PrivateData=nodes)"
                ) from error
            raise

    def node_facts_text(self) -> str | None:
        """Node hardware and state from one grouped `sinfo` call, or None when unreadable.

        `-e` keeps nodes that differ apart; without it one line would carry `257566+`. `-a` keeps the
        nodes of hidden and group-only partitions: they are part of the machine, and without their
        facts they would read as unknown. Which of them this user may use is `open_nodes_text`.

        The columns are `%N|%f|%G|%c|%m|%P|%T` (hostlist, features, GRES, CPUs, memory,
        partition, state). A missing `sinfo`, a non-zero exit or empty output gives None.

        Raises:
            NodeFactsHidden: the site refused the call ("Access/permission denied"): it hides
                node details from users, which is not the same as a broken `sinfo`.
        """
        try:
            text = self._run_node_read(["sinfo", "-a", "-h", "-e", "-o", _NODE_FACTS_FORMAT])
        except NodeFactsHidden:
            raise
        except (OSError, subprocess.SubprocessError):
            return None
        return text if text.strip() else None

    def open_nodes_text(self) -> str | None:
        """The nodes a plain `sinfo` lists to this user, as hostlists, or None when it fails.

        Without `-a`, `sinfo` leaves out hidden partitions and partitions whose `AllowGroups`
        excludes the user, so a node in none of the others is one the user cannot count on
        reaching. Limits by account or QOS are not seen. Empty text is a real answer.
        """
        # SINFO_ALL turns every sinfo into `sinfo -a`; --hide takes it back.
        hide = ["--hide"] if "SINFO_ALL" in os.environ else []
        try:
            return self._run(["sinfo", *hide, "-h", "-o", "%N"])
        except (OSError, subprocess.SubprocessError):
            return None

    def partition_nodes_text(self) -> str | None:
        """The partitions and nodes a plain `sinfo` lists to this user (``%P|%N`` lines, the
        default partition marked `*`), or None when it fails. See `open_nodes_text`.
        """
        hide = ["--hide"] if "SINFO_ALL" in os.environ else []
        try:
            return self._run(["sinfo", *hide, "-h", "-o", "%P|%N"])
        except (OSError, subprocess.SubprocessError):
            return None

    def queue_text(self, user: str | None = None) -> str | None:
        """The running and pending jobs from one `squeue` call, or None when it fails.

        The command is ``squeue -a -h -t R,PD -o %i|%u|%j|%T|%D|%N|%M|%l|%L|%r|%S|%Y|%P|%b`` (id,
        user, name, state, node count, nodes, elapsed, limit, time left, reason, start time,
        scheduled nodes, partition, GRES per node), plus ``-u <user>`` when `user` is given. An
        empty queue prints nothing: that is ``""``, not a failure. A missing `squeue` or a
        non-zero exit gives None.

        `-a` is needed: without it `squeue` leaves out the jobs of partitions this user cannot use
        (or hidden ones), although they hold the same nodes.
        """
        command = ["squeue", "-a", "-h", "-t", "R,PD", "-o", SQUEUE_FORMAT]
        if user is not None:
            command += ["-u", user]
        try:
            return self._run(command)
        except (OSError, subprocess.SubprocessError):
            return None

    def node_line(self, host: str) -> str | None:
        """What `sinfo -N -n HOST` says about one node, in the columns of `node_facts_text`.

        One line per partition the node is in, hidden partitions included (`-a`). An unknown node prints nothing (that is ``""``);
        a missing `sinfo` or a non-zero exit gives None.

        Raises:
            NodeFactsHidden: the site refused the call ("Access/permission denied").
        """
        try:
            return self._run_node_read(
                ["sinfo", "-a", "-N", "-n", host, "-h", "-o", _NODE_FACTS_FORMAT]
            )
        except NodeFactsHidden:
            raise
        except (OSError, subprocess.SubprocessError):
            return None

    def node_lines(self, hosts: Sequence[str], timeout: float) -> str | None:
        """What `sinfo -N` says about several nodes, in the columns of `node_facts_text`, or
        None when it fails or takes more than `timeout` seconds."""
        names = compress_hostlist(hosts)
        try:
            return self._run_timed(
                ["sinfo", "-a", "-N", "-n", names, "-h", "-o", _NODE_FACTS_FORMAT], timeout
            )
        except (OSError, subprocess.SubprocessError):
            return None

    def own_job_on(self, host: str, user: str) -> NodeJob | None:
        """`user`'s first running job on the node, or None when there is none.

        The command is ``squeue -u USER -t R -h -o %A|%u|%j|%N`` (job id, user, name, nodelist;
        `%A` is the job's own id, also for a job array task). There is no ``-w HOST``: a site that
        hides node details answers it with "Access/permission denied", because squeue must load
        node records to resolve it. Each job's nodelist is expanded here instead, and the first
        job whose nodes include `host` wins. A line that is not readable, or whose nodelist does
        not parse, is skipped. No job gives None.

        Raises:
            OSError, subprocess.SubprocessError: `squeue` is missing or exits non-zero, so the
                caller cannot tell whether there is a job.
        """
        text = self._run(["squeue", "-u", user, "-t", "R", "-h", "-o", "%A|%u|%j|%N"])
        for line in text.splitlines():
            job_id, _, rest = line.strip().partition("|")
            job_user, _, rest = rest.partition("|")
            # The name may hold a bar; the nodelist never does, so it is the last field.
            name, _, nodes = rest.rpartition("|")
            if not (job_id and job_user and nodes):
                continue
            try:
                held = expand_hostlist(nodes)
            except ValueError:
                continue
            if host in held:
                return NodeJob(id=job_id, user=job_user, name=name)
        return None

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str:
        """Run `argv` on the node inside the user's running job, and return its stdout.

        The command is ``srun --overlap --jobid JOB -w HOST -N1 -n1 <argv>``: one task that shares
        the job's resources, so it starts at once and takes none from the job. It submits nothing.

        Raises:
            subprocess.TimeoutExpired: it did not finish in `timeout` seconds.
            subprocess.CalledProcessError: it exited non-zero.
            OSError: `srun` is missing.
        """
        command = ["srun", "--overlap", "--jobid", job, "-w", host, "-N1", "-n1", *argv]
        return self._run_timed(command, timeout)

    def config_text(self) -> str | None:
        """The output of `scontrol show config`, or None when it is unreadable or empty.

        The queue reads its ``PrivateData`` line to learn whether other users' jobs are hidden.
        """
        try:
            text = self._run(["scontrol", "show", "config"])
        except (OSError, subprocess.SubprocessError):
            return None
        return text if text.strip() else None

    # ------------------------------------------------------------------ #
    # what a plain user can read where the site hides jobs and nodes
    # ------------------------------------------------------------------ #
    def sdiag_text(self) -> str:
        """The output of `sdiag`: whole-machine job counters and scheduler cycle times.

        Raises:
            OSError: `sdiag` is missing.
            subprocess.CalledProcessError: it exited non-zero (the error holds its stderr).
        """
        return self._run(["sdiag"])

    def partition_text(self) -> str:
        """The output of `scontrol show partition`: every partition's size, state and time limit.

        Raises:
            OSError: `scontrol` is missing.
            subprocess.CalledProcessError: it exited non-zero (the error holds its stderr).
        """
        return self._run(["scontrol", "show", "partition"])

    def test_only(self, argv: list[str], timeout: float = 30.0) -> tuple[int, str, str]:
        """Run an `sbatch --test-only` command and return (exit code, stdout, stderr).

        Nothing is submitted: Slurm validates the request and prints its start estimate on stderr.
        Any command without `--test-only` is refused, so this seam can never submit a job.

        Raises:
            ValueError: `argv` is not an `sbatch --test-only` command.
            OSError: `sbatch` is missing.
            subprocess.TimeoutExpired: it did not finish in `timeout` seconds.
        """
        if not argv or argv[0] != "sbatch" or "--test-only" not in argv:
            raise ValueError("only `sbatch --test-only` can run here: it must submit nothing")
        return self._run_captured(argv, timeout)

    def job_usage_text(self, job_id: str) -> str:
        """The live usage of one of the user's own running jobs, one line per step.

        The command is ``sstat -j JOB -a -n -P --format=JobID,AveCPU,MaxRSS``.

        Raises:
            OSError: `sstat` is missing.
            subprocess.CalledProcessError: it exited non-zero (the site may refuse it).
        """
        return self._run(["sstat", "-j", job_id, "-a", "-n", "-P", "--format=JobID,AveCPU,MaxRSS"])

    def job_energy_text(self, job_id: str) -> str:
        """The consumed energy of a job in joules: ``sacct -j JOB -n -X -P -o JobID,ConsumedEnergyRaw``.

        Raises:
            OSError: `sacct` is missing.
            subprocess.CalledProcessError: it exited non-zero (accounting may be off or refused).
        """
        return self._run(["sacct", "-j", job_id, "-n", "-X", "-P", "-o", "JobID,ConsumedEnergyRaw"])

    def node_free_times(self) -> dict[str, float]:
        """The latest end time of the running jobs on each node, as POSIX timestamps.

        Reads `squeue` for every user's running and completing jobs, expands each job's node
        list and keeps the latest end time per host. Slurm prints `%e` as
        `YYYY-MM-DDTHH:MM:SS` in local time, or `N/A`/`Unknown` when the job has no end yet:
        those count as +infinity, so such a node is never the earliest free. A missing or
        failing `squeue` gives an empty map, and the pre-submit pick keeps its old choice.
        """
        try:
            output = self._run(["squeue", "-a", "-h", "-t", "R,CG", "-o", "%N|%e"])
        except (OSError, subprocess.SubprocessError):
            return {}
        free: dict[str, float] = {}
        for line in output.splitlines():
            hostlist, _, raw_end = line.partition("|")
            hostlist = hostlist.strip()
            if not hostlist:
                continue
            try:
                hosts = expand_hostlist(hostlist)
            except ValueError:
                continue
            end = _end_time(raw_end)
            for host in hosts:
                if host not in free or end > free[host]:
                    free[host] = end
        return free

    def status(self, ids: list[str]) -> list[JobStatus]:
        """The state of each job id, in input order.

        Tries `squeue` first (active/pending jobs); for ids not in the queue, falls back to
        `sacct` (completed/purged). Unknown ids report state "UNKNOWN" (source "none") rather
        than failing the whole call.
        """
        states: dict[str, JobStatus] = {}

        if ids:
            try:
                out = self._run(["squeue", "-h", "-o", "%i|%T", "-j", ",".join(ids)])
                for line in out.splitlines():
                    jid, _, state = line.strip().partition("|")
                    if jid:
                        states[jid] = JobStatus(jid, state or "UNKNOWN", "squeue")
            except (FileNotFoundError, subprocess.CalledProcessError):
                pass

        for jid in ids:
            if jid in states:
                continue
            try:
                out = self._run(["sacct", "-j", jid, "-n", "-P", "-o", "JobID,State,ExitCode"])
            except (FileNotFoundError, subprocess.CalledProcessError):
                states[jid] = JobStatus(jid, "UNKNOWN", "none")
                continue
            found = None
            for line in out.splitlines():
                cols = line.split("|")
                # The primary job row has JobID exactly == jid (not jid.batch/.extern).
                if cols and cols[0].strip() == jid:
                    found = JobStatus(
                        jid,
                        cols[1].strip() if len(cols) > 1 else "UNKNOWN",
                        "sacct",
                        cols[2].strip() if len(cols) > 2 else None,
                    )
                    break
            states[jid] = found or JobStatus(jid, "UNKNOWN", "none")

        return [states[j] for j in ids]

    def cancel(self, job_id: str) -> CancelResult:
        """Cancel one job with `scancel`.

        A missing or already-terminal job reports `cancelled=False` with a detail hint rather
        than raising.
        """
        try:
            self._run(["scancel", job_id])
        except FileNotFoundError:
            return CancelResult(False, "scancel is not available on this host.")
        except subprocess.CalledProcessError as exc:
            return CancelResult(
                False, f"scancel exited {exc.returncode}; the job may already be gone."
            )
        return CancelResult(True, None)

    def describe_nodes(self) -> dict[str, Any]:
        """Partitions and node tokens from `sinfo`.

        Degrades to `available: False` (with a `note`) when `sinfo` is missing or fails, e.g. on
        a non-Slurm host.
        """
        result: dict[str, Any] = {
            "available": False,
            "partitions": [],
            "nodes": [],
        }

        try:
            part_out = self._run(["sinfo", "-h", "-o", "%R|%a|%D"])
        except (FileNotFoundError, subprocess.CalledProcessError) as exc:
            result["note"] = f"sinfo unavailable: {type(exc).__name__}"
            return result

        result["available"] = True
        seen: set[str] = set()
        for line in part_out.splitlines():
            parts = line.split("|")
            if not parts or not parts[0].strip():
                continue
            name = parts[0].strip()
            if name in seen:
                continue
            seen.add(name)
            entry: dict[str, str | int] = {"name": name}
            if len(parts) > 1:
                entry["avail"] = parts[1].strip()
            if len(parts) > 2:
                try:
                    entry["nodes"] = int(parts[2].strip())
                except ValueError:
                    pass
            result["partitions"].append(entry)

        try:
            node_out = self._run(["sinfo", "-h", "-o", "%N"])
            tokens: list[str] = []
            for line in node_out.splitlines():
                for top in _split_nodelist(line.strip()):
                    tokens.extend(_expand_nodelist_token(top))
            result["nodes"] = tokens
        except (FileNotFoundError, subprocess.CalledProcessError):
            pass  # partitions still useful without the node breakdown

        return result

    def usable_nodes(self, partition: str | None = None) -> list[tuple[str, str]]:
        """The nodes `sinfo` reports usable, with their states, idle first then mix.

        Hostlists are expanded into their single nodes; a node `sinfo` lists twice keeps its
        first row. Nodes in a down, drain, drng, fail, maint, resv, unk, boot or powered-down
        state are left out. The rest keep their `sinfo` order within each state rank: idle
        nodes first, then mix (some cores busy), then allocated and the other states.

        Args:
            partition: limits the listing to one partition; None asks every partition.

        Raises:
            NodeFactsHidden: the site refused the call ("Access/permission denied").
            OSError, subprocess.SubprocessError: `sinfo` is missing or exits non-zero; the caller
                decides whether that is fatal (the pre-submit pick falls back to a note).
        """
        command = ["sinfo", "-h", "-N", "-o", "%N|%t"]
        if partition:
            command += ["-p", partition]
        output = self._run_node_read(command)

        seen: set[str] = set()
        ranked: list[tuple[int, int, str, str]] = []
        position = 0
        for line in output.splitlines():
            hostlist, _, raw_state = line.partition("|")
            hostlist = hostlist.strip()
            state = _clean_state(raw_state)
            if not hostlist or not state:
                continue
            for host in expand_hostlist(hostlist):
                if host in seen:
                    continue
                seen.add(host)
                if not _is_usable_state(state):
                    continue
                ranked.append((_state_rank(state), position, host, state))
                position += 1
        ranked.sort()
        return [(host, state) for _, _, host, state in ranked]

    # ------------------------------------------------------------------ #
    # traffic sampling (`crab traffic`): the user's own running jobs
    # ------------------------------------------------------------------ #
    def own_running_jobs(self, user: str) -> list[QueueJob] | None:
        """The running jobs of `user`, largest first, or None when `squeue` fails.

        The command is the queue call with ``-u USER`` and the job's unique id `%A` in front of
        each line (``%A|`` + `SQUEUE_FORMAT`). A job that is pending, still starting or
        completing, or that belongs to another user, is left out. No job gives an empty list.

        `QueueJob.id` is the unique id `%A`, the only form `srun --jobid` takes: an array task
        listed as ``7_3`` by `%i` comes back with its own id. A heterogeneous job component
        (``123+0``) keeps its `%i` id, with its ``+``, so the caller can tell and skip it.
        """
        command = ["squeue", "-h", "-t", "R,PD", "-o", f"%A|{SQUEUE_FORMAT}", "-u", user]
        try:
            text = self._run(command)
        except (OSError, subprocess.SubprocessError):
            return None
        unique: dict[str, str] = {}
        lines: list[str] = []
        for line in text.splitlines():
            unique_id, _, rest = line.partition("|")
            if not rest.strip():
                continue
            unique[rest.partition("|")[0].strip()] = unique_id.strip()
            lines.append(rest)
        found = []
        for job in parse_squeue("\n".join(lines), user).running:
            if not job.mine or job.slurm_state != "RUNNING":
                continue
            if "+" not in job.id and unique.get(job.id):
                job = replace(job, id=unique[job.id])
            found.append(job)
        return found

    def sample_via_job(self, job: str, nodes: int, argv: list[str], timeout: float) -> str:
        """Run `argv` once on every node of the user's running job, and return its stdout.

        The command is ``srun --overlap --time=MINUTES --kill-on-bad-exit=1 --jobid JOB
        --ntasks-per-node=1 -N NODES <argv>``: one task per node that shares the job's resources,
        so it starts at once and takes none from the job. It submits nothing. `--time` is
        `timeout` rounded up to whole minutes (Slurm's own limit on the step, so a step the login
        side gave up on does not linger on the nodes); `--kill-on-bad-exit=1` ends the step when
        one task fails.

        Raises:
            subprocess.TimeoutExpired: it did not finish in `timeout` seconds.
            subprocess.CalledProcessError: it exited non-zero (its `stdout` holds what some nodes printed).
            OSError: `srun` is missing.
        """
        minutes = max(1, math.ceil(timeout / 60))
        command = [
            "srun",
            "--overlap",
            f"--time={minutes}",
            "--kill-on-bad-exit=1",
            "--jobid",
            job,
            "--ntasks-per-node=1",
            "-N",
            str(nodes),
            *argv,
        ]
        return self._run_timed(command, timeout)

    # ------------------------------------------------------------------ #
    # end of traffic sampling
    # ------------------------------------------------------------------ #


def _end_time(raw: str) -> float:
    """A squeue `%e` end time as a POSIX timestamp; an unknown end is +infinity."""
    text = raw.strip()
    if text.lower() in ("", "n/a", "unknown"):
        return math.inf
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return math.inf


def _clean_state(raw: str) -> str:
    """A sinfo state without its trailing flag characters."""
    return raw.strip().rstrip(_STATE_FLAGS).strip()


def _is_usable_state(state: str) -> bool:
    """Whether a node in this state can host a job (allocated can, run out later)."""
    key = state.lower().replace("_", "").replace("-", "")
    return not key.startswith(_UNUSABLE_PREFIXES)


def _state_rank(state: str) -> int:
    """Sort rank for a usable state: idle first, then mix, then everything else."""
    key = state.lower()
    if key == "idle":
        return 0
    if key == "mix":
        return 1
    return 2
