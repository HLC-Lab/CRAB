#!/usr/bin/env python3
"""Show one run of the final tests on one screen: is it complete, what failed, and the numbers.

    examples/nplb/results.py            # the newest run under data/nplb_h100_gpu
    examples/nplb/results.py FOLDER     # another run

One row per victim and condition, one column per message size. A cell is the median time of the slowest
rank in ms, `x` how many times slower than the same victim alone, and `+-` how far the runs of that cell
are apart (largest minus smallest run median, in percent of the median). For the pairwise exchange alone
the cell also has the speed of the slowest GPU pair in Gb/s; one 400G port gives about 360, and less means
that two connections share a link. "Engine run finished" in the log does not mean that the apps worked, so
the first line counts the result files against the config. Exit 0 when the run is complete, else 1.
Stdlib only.
"""

from __future__ import annotations

import csv
import json
import re
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANSI = re.compile(r"\x1b\[[0-9;]*m")
WIDTH = 100
UNITS = {1 << 20: "MiB", 1 << 10: "KiB"}


def size_text(size: int) -> str:
    unit = next((u for u in UNITS if size >= u), None)
    return f"{size // unit} {UNITS[unit]}" if unit else f"{size} B"


def run_medians(path: Path) -> list[float]:
    """The median of the slowest rank's time in every run of one result file, in seconds."""
    runs: dict[str, list[float]] = {}
    try:
        with path.open(newline="") as handle:
            for row in csv.DictReader(handle):
                column = next(name for name in row if name.endswith("_Max-Duration_s"))
                runs.setdefault(row["run_id"], []).append(float(row[column]))
    except (OSError, StopIteration, KeyError, ValueError):
        return []
    return [statistics.median(values) for values in runs.values()]


def cell(medians: list[float], alone: list[float], size: int, with_speed: bool) -> str:
    if not medians:
        return "no data"
    middle = statistics.median(medians)
    text = f"{middle * 1e3:.3f}"
    if with_speed:
        text += f" {size * 8 / middle / 1e9:.0f}Gb/s"
    elif alone:
        text += f" x{middle / statistics.median(alone):.2f}"
    if len(medians) > 1:
        text += f" +-{100 * (max(medians) - min(medians)) / middle:.0f}%"
    return text


def problems(log: str) -> list[str]:
    """The error lines of the job log, without colours, time stamps and repeats."""
    found: list[str] = []
    for line in ANSI.sub("", log).splitlines():
        if re.search(r"\b(ERROR|FATAL)\b|Traceback|CANCELLED|DUE TO TIME LIMIT", line):
            text = re.sub(r"^\[[\d:]+\]\s*(ERROR|FATAL)\s*CRAB\s*", "", line)
            text = re.sub(r"\s*│\s*", " ", text).strip()
            if text not in found:
                found.append(text)
        elif found and line.startswith("  - ") and line.strip() not in found:
            found.insert(0, line.strip())  # why the node check refused: before the list of tests
    return found


def main(argv: list[str]) -> int:
    if len(argv) > 1 or argv[:1] in (["-h"], ["--help"]):
        print((__doc__ or "").strip())
        return 0 if argv[:1] in (["-h"], ["--help"]) else 2
    if argv:
        folder = Path(argv[0])
    else:
        runs = [p.parent for p in (ROOT / "data" / "nplb_h100_gpu").glob("*/config.json")]
        if not runs:
            print("no run under data/nplb_h100_gpu yet")
            return 1
        folder = max(runs, key=lambda p: (p / "config.json").stat().st_mtime)
    experiments = json.loads((folder / "config.json").read_text())["experiments"]
    logs = [folder / "slurm_output.log", folder / "slurm_error.log"]
    log = "\n".join(p.read_text(errors="replace") for p in logs if p.is_file())

    rows: list[tuple[str, list[str]]] = []
    sizes: list[int] = []
    alone: dict[tuple[str, int], list[float]] = {}
    want = have = 0
    for name, body in experiments.items():
        _, victim, condition = name.split("_", 2)
        cells = []
        for key, app in body["apps"].items():
            if not app.get("collect"):
                continue
            size = int(app["args"].split("-msgsize ")[1].split()[0])
            if size not in sizes:
                sizes.append(size)
            medians = run_medians(folder / name / f"data_app_{key}.csv")
            runs_wanted = int(body.get("local_options", {}).get("minruns", 1))
            want += runs_wanted
            have += min(len(medians), runs_wanted)
            is_alone = condition == "alone"
            if is_alone:
                alone[victim, size] = medians
            speed = is_alone and victim.startswith("perm")
            base = [] if is_alone else alone.get((victim, size), [])
            cells.append(cell(medians, base, size, speed))
        rows.append((f"{victim} {condition}", cells))

    finished = "All experiments finished" in log
    errors = problems(log)
    complete = finished and have == want and not errors
    state = "finished" if finished else "started" if log else "waiting in the queue"
    print(f"{folder.name}: {state}, {have} of {want} results")
    width = (WIDTH - 19) // max(1, len(sizes))
    print(f"{'ms':<19}" + "".join(f"{size_text(size):<{width}}" for size in sizes))
    for label, cells in rows:
        print((f"{label:<19}" + "".join(f"{text:<{width}}" for text in cells)).rstrip())
    if errors:
        print(f"{len(errors)} error lines, the first ones:")
        for text in errors[:8]:
            print("  " + text[: 2 * (WIDTH - 2)])
    print("VERDICT: " + ("OK, complete" if complete else "NOT complete" if not errors else "FAIL"))
    return 0 if complete else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
