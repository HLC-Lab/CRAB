#!/usr/bin/env python3
"""Show one run of the GPU comm-only suites on one screen: complete or not, times, what failed.

    examples/nplb/gpu_report.py [--counters FILE] [--log FILE] FOLDER

FOLDER is the run folder of h100/gpu_a2a_comm.json, gpu_ag_comm.json or a smoke file of them (experiments
`ppn<N>_alone` and `ppn<N>_vs_<aggressor>`); the final tests are read by results.py. The screen holds the
verdict, one row per message size with, per ppn, the time alone (the median of the slowest rank's time
per run) and `x` the slowdown against the aggressor, the first error line of the failed apps and the NIC
counters. --counters is the saved output of `gpu_preflight.sh counters diff` with a first line
`snapshot: <when>`; --log appends the uncut detail to a file. `gpu_lab.sh report` runs this with both.
Only reads the run folder. Exit 0 when the verdict is OK, 1 for FAIL or NOT complete, 2 when FOLDER cannot
be read. Stdlib only.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
import statistics
import sys
import time
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import follow  # noqa: E402
from results import problems, run_medians, size_text  # noqa: E402

WIDTH = 100
SCREEN_LINES = 38
MAX_FAILURES = 8
EXPERIMENT = re.compile(r"^ppn(\d+)_(alone|vs_(\w+))$")
SIZE_ARG = re.compile(r"(?:^|\s)-msgsize\s+(\d+)")
# A stop from outside, wherever it is written; the rest must be how the worker log ends, because the
# output of a failed app (dumped into that log) has ERROR lines while the job goes on.
STOPPED = re.compile(r"CANCELLED|DUE TO TIME LIMIT|oom-kill")
DIED = re.compile(r"\bFATAL\b|Worker fatal error|Worker terminated|Worker interrupted|Traceback")
CONTROL = re.compile(r"[\x00-\x1f\x7f]+")
FOLDERS = re.compile(r"(?:/[^\s/]+)+/")
COUNTER_LINES = ("ports with traffic:", "ECN/CNP activity:", "proxy:")
NO_SNAPSHOT = "NIC counters: no snapshot before the run; next: examples/nplb/nplb diag counters snapshot HOST..."


class ReportError(Exception):
    """A folder that cannot be reported: the message goes to stderr, exit 2."""


@dataclass(frozen=True)
class App:
    experiment: str
    key: str
    ppn: int
    alone: bool
    size: int | None
    collect: bool
    runs: int  # results wanted from it


@dataclass(frozen=True)
class Run:
    folder: Path
    name: str
    nodes: str
    aggressor: str
    experiments: list[str]
    apps: list[App]
    times: dict[tuple[int, bool, int], float]  # (ppn, alone, size) -> median seconds
    have: int
    missing: list[App]
    failures: list[str]


def cut(text: str) -> str:
    return follow.cut_text(text.rstrip(), WIDTH)


def clean(text: str) -> str:
    return CONTROL.sub(" ", follow.ANSI.sub("", text)).strip()


def read_text(path: Path) -> str:
    try:
        return follow.ANSI.sub("", path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return ""


def fmt_time(seconds: float) -> str:
    """Three significant digits in us, ms or s."""
    value, unit = seconds * 1e6, "us"
    if value >= 999.5:
        value, unit = seconds * 1e3, "ms"
    if value >= 999.5:
        value, unit = seconds, "s"
    decimals = 3 if value < 0.9995 else 2 if value < 9.995 else 1 if value < 99.95 else 0
    return f"{value:.{decimals}f} {unit}"


def medians_of(path: Path) -> list[float]:
    """run_medians of PATH; [] also for a row that was cut off while it was written."""
    try:
        values = run_medians(path)
    except (TypeError, csv.Error):
        return []
    return [value for value in values if math.isfinite(value) and value > 0]


def load(folder: Path) -> Run:
    """Reads config.json, the result CSVs and the error logs of a run folder.

    Raises ReportError when FOLDER is no run folder of a GPU comm-only suite.
    """
    path = folder / "config.json"
    if not path.is_file():
        raise ReportError(f"{folder} is not a run folder (no config.json)")
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
        options = config.get("global_options", {})
        apps: list[App] = []
        experiments = list(config["experiments"])
        aggressor = "a2a"
        for name, body in config["experiments"].items():
            found = EXPERIMENT.match(name)
            if not found:
                raise ReportError(
                    f"{folder.name} is not a GPU comm-only run (experiment {name}): "
                    f"use examples/nplb/results.py {folder}"
                )
            aggressor = found.group(3) or aggressor
            runs = body.get("local_options", {}).get("minruns") or options.get("minruns") or 1
            for key, app in body["apps"].items():
                size = SIZE_ARG.search(app.get("args", ""))
                apps.append(
                    App(
                        name,
                        str(key),
                        int(found.group(1)),
                        found.group(2) == "alone",
                        int(size.group(1)) if size else None,
                        bool(app.get("collect")),
                        int(float(runs)),
                    )
                )
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as err:
        raise ReportError(f"cannot read {path}: {type(err).__name__}") from err
    if not apps:
        raise ReportError(f"{path} has no experiments with apps")

    times: dict[tuple[int, bool, int], float] = {}
    have = 0
    missing: list[App] = []
    for app in apps:
        if not app.collect:
            continue
        medians = medians_of(folder / app.experiment / f"data_app_{app.key}.csv")
        have += min(len(medians), app.runs)
        if len(medians) < app.runs:
            missing.append(app)
        if medians and app.size:
            times[app.ppn, app.alone, app.size] = statistics.median(medians)
    return Run(
        folder,
        str(options.get("name", "?")),
        str(options.get("numnodes", "?")),
        aggressor,
        experiments,
        apps,
        times,
        have,
        missing,
        failed_apps(folder, experiments, apps),
    )


def label(experiment: str, key: str, size: int | None) -> str:
    return f"{experiment} app {key} ({size_text(size) if size else '?'})"


def failed_apps(folder: Path, experiments: list[str], apps: list[App]) -> list[str]:
    """One line per error_app_<id>.log, which the engine writes for a failed app only."""
    sizes = {(app.experiment, app.key): app.size for app in apps}
    found = []
    for name in experiments:
        keys = [
            path.stem.removeprefix("error_app_") for path in (folder / name).glob("error_app_*.log")
        ]
        for key in sorted(keys, key=lambda k: (int(k) if k.isdigit() else -1, k)):
            error = clean(follow.first_error_line(folder, name, key)) or "(empty error log)"
            found.append(f"{label(name, key, sizes.get((name, key)))}: {error}")
    return found


def died_line(out: str, err: str) -> str:
    """The line that says the worker is gone, "" when the logs do not say so."""
    last = follow.last_line(out)
    for line in [*err.splitlines(), last]:
        if STOPPED.search(line):
            return line
    if DIED.search(last):
        return last
    return follow.last_line(err) if "Traceback" in err else ""


def age(path: Path) -> str:
    try:
        seconds = max(0, int(time.time() - path.stat().st_mtime))
    except OSError:
        return "?"
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{seconds // 60}m"
    return f"{seconds // 3600}h{seconds % 3600 // 60:02d}m"


def verdict(run: Run) -> tuple[str, str]:
    """(OK, FAIL or NOT complete; the reason when the counts do not say it)."""
    out = read_text(run.folder / "slurm_output.log")
    err = read_text(run.folder / "slurm_error.log")
    word = "FAIL" if run.failures else "NOT complete"
    if "All experiments finished" not in out and "Engine run finished" not in out:
        dead = died_line(out, err)
        if dead:
            return "FAIL", f"worker died: {clean((problems(dead) or [dead])[0])}"
        if not out and not err:
            return word, "waiting in the queue: no job log yet"
        changed = age(run.folder / "slurm_output.log")
        return word, f"still running, or stopped without a final line; log changed {changed} ago"
    if run.missing:
        if run.failures:
            return "FAIL", ""
        errors = problems(out + "\n" + err)
        if errors:
            return "FAIL", clean(errors[0])
        count = len(run.missing)
        return word, f"finished, but {count} result{' is' if count == 1 else 's are'} missing"
    return ("FAIL" if run.failures else "OK"), ""


def table(run: Run) -> list[str]:
    victims = [app for app in run.apps if app.collect]
    ppns = sorted({app.ppn for app in victims})
    sizes = sorted({app.size for app in victims if app.size})
    header = f"{'size':<9}"
    for ppn in ppns:
        header += f"{f'ppn{ppn} alone':>12}{f'x vs {run.aggressor}':>10}"
    lines = [header]
    for size in sizes:
        line = f"{size_text(size):<9}"
        for ppn in ppns:
            alone = run.times.get((ppn, True, size))
            versus = run.times.get((ppn, False, size))
            slow = f"x{versus / alone:.2f}" if alone and versus else "-"
            line += f"{fmt_time(alone) if alone else '-':>12}{slow:>10}"
        lines.append(line)
    return lines


def short_traffic(line: str) -> str:
    """A list of ports that does not fit becomes a count per node."""
    if len(line) <= WIDTH:
        return line
    ports = line.partition(":")[2].split()
    nodes = Counter(port.split("/")[0] for port in ports)
    counts = ", ".join(f"{node} {count}" for node, count in nodes.items())
    return f"ports with traffic: {len(ports)} ({counts})"


def counter_lines(path: Path | None) -> list[str]:
    if path is None:
        return [NO_SNAPSHOT]
    lines = read_text(path).splitlines()
    since = next((line[10:] for line in lines if line.startswith("snapshot: ")), "?")
    output = [line for line in lines if line.strip() and not line.startswith("snapshot: ")]
    summary = [
        short_traffic(line) if line.startswith("ports with traffic:") else line
        for line in output
        if line.startswith(COUNTER_LINES)
    ]
    if not summary:
        first = FOLDERS.sub("", output[0]) if output else "no output of the counters diff"
        return [f"WARN NIC counters: {first}"]
    warnings = [f"WARN NIC counters: {line}" for line in output if line.startswith("unreachable")]
    return [f"NIC counters since the snapshot of {since}:", *summary, *warnings]


def screen(run: Run, counters: Path | None) -> tuple[list[str], bool]:
    """The lines of the screen (one is left free for the pointer of gpu_lab.sh), and verdict OK."""
    word, reason = verdict(run)
    want = sum(app.runs for app in run.apps if app.collect)
    head = [
        f"gpu_lab report  {run.folder.resolve().name}  {run.name}  {run.nodes} nodes",
        f"VERDICT: {word}  {run.have} of {want} results, {len(run.failures)} failed apps",
    ]
    if reason:
        head.append(reason)
    sections = [head, table(run)]
    if run.failures:
        failures = ["failed apps (first error line of each):"]
        failures += [f"  {line}" for line in run.failures[:MAX_FAILURES]]
        if len(run.failures) > MAX_FAILURES:
            failures.append(f"  and {len(run.failures) - MAX_FAILURES} more")
        sections.append(failures)
    sections.append(counter_lines(counters))
    blanks = sum(map(len, sections)) + len(sections) <= SCREEN_LINES
    lines: list[str] = []
    for section in sections:
        if lines and blanks:
            lines.append("")
        lines += [cut(line) for line in section]
    return lines, word == "OK"


def detail(run: Run) -> list[str]:
    """What the screen cuts, for the log."""
    logs = "\n".join(
        read_text(run.folder / name) for name in ("slurm_output.log", "slurm_error.log")
    )
    return [
        f"\n== run folder {run.folder.resolve()} ==",
        "\n== apps with results missing ==",
        *(label(app.experiment, app.key, app.size) for app in run.missing),
        "\n== failed apps ==",
        *run.failures,
        "\n== error lines of the job logs ==",
        *problems(logs),
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="gpu_report.py", description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--counters", type=Path)
    parser.add_argument("--log", type=Path)
    args = parser.parse_args(argv)
    try:
        run = load(args.folder)
    except ReportError as err:
        print(f"gpu_report: {err}", file=sys.stderr)
        return 2
    lines, good = screen(run, args.counters)
    if args.log:
        with args.log.open("a", encoding="utf-8") as handle:
            handle.write("\n".join(detail(run)) + "\n")
    print("\n".join(lines))
    return 0 if good else 1


if __name__ == "__main__":
    raise SystemExit(main())
