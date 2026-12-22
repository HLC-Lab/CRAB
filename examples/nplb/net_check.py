#!/usr/bin/env python3
"""Why the final tests fail or crawl: MPI start inside a Slurm job, NIC settings, traffic per node pair.

    examples/nplb/net_check.py [HOST...]      (default: the nodes in $NODES, set by lab_setup.sh)
    examples/nplb/net_check.py --quick        only the traffic of the final tests' two pairs, on one line

Run it on the first of the nodes with an empty queue. It takes all the nodes in one Slurm job (salloc)
for one to two minutes, changes nothing, and prints one screen:
  1. can mpirun start a process on every other node, with Slurm's srun and with ssh;
  2. trust mode, PFC priorities, MTU and forced traffic class of the RDMA ports, per node;
  3. a 64 MiB all-to-all between every two nodes and a 64 MiB pairwise exchange on the two pairs of the
     final tests, one after the other, each with what the NICs of the two nodes counted meanwhile:
     tmo = sender timeouts, seq = NACKs for lost or reordered packets, ooo = packets received out of
     order, drop = packets dropped by a NIC, ecn = congestion marks, pause = PFC pause frames received.
The launch line, library path and variables are those of the preset nplb_h100_gpu. Exit 0 when all is
well, 1 otherwise, 2 for bad usage.
Env: LAB (default /root/crab/lab), SSH (default ssh), SBATCH_PARTITION (set by lab_setup.sh).
"""

from __future__ import annotations

import itertools
import json
import os
import re
import statistics
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAB = os.environ.get("LAB", "/root/crab/lab")
WIDTH = 100
SIZE = 64 << 20
SLOW_A2A_MS = 40.0  # October, two nodes on the same leaves: 15.7 ms
SLOW_PERM_GBPS = 300.0  # October: 360 Gb/s
RUN_TIMEOUT_S = 25
PORTS = "0 2 4 8 10 12 14 16"  # the port next to GPU 0..7
CORES = "0,1,2,3,40,41,42,43"
COLUMNS = {
    "tmo": ("local_ack_timeout_err",),
    "seq": ("packet_seq_err",),
    "ooo": ("out_of_sequence",),
    "drop": ("rx_discards_phy", "tx_discards_phy", "rx_out_of_buffer"),
    "ecn": ("np_ecn_marked_roce_packets",),
    "pause": tuple(f"rx_prio{n}_pause" for n in range(8)),
}
# Every active mlx5 port but the two unused CX5 ones, as "device netdev".
EACH_PORT = """
for p in /sys/class/infiniband/mlx5_*; do
    d=${p##*/}
    case $d in mlx5_6 | mlx5_7) continue ;; esac
    grep -q ACTIVE "$p/ports/1/state" 2>/dev/null || continue
    n=$(ls "$p/device/net" 2>/dev/null | head -n 1)
    one "$p" "$n" &
done
wait
"""
READ_COUNTERS = (
    """
one() {
    for f in "$1"/ports/1/hw_counters/*; do echo "${f##*/} $(cat "$f" 2>/dev/null)"; done
    timeout 10 ethtool -S "$2" 2>/dev/null | tr -d ':' | grep -E 'discards_phy|out_of_buffer|prio[0-7]_pause '
}
"""
    + EACH_PORT
)
READ_SETTINGS = (
    """
one() {
    q=$(timeout 15 mlnx_qos -i "$2" 2>/dev/null)
    t=$(sed -n 's/.*trust state: *//p' <<<"$q" | head -n 1)
    e=$(sed -n 's/^[[:space:]]*enabled//p' <<<"$q" | head -n 1 | tr -d '[:space:]')
    c=$(tr '\\n' ' ' <"$1/tc/1/traffic_class" 2>/dev/null)
    echo "SET trust=${t:-?} pfc=${e:-?} mtu=$(cat "/sys/class/net/$2/mtu" 2>/dev/null) class=${c:-none}"
}
"""
    + EACH_PORT
)
RANK = (
    f"p=({PORTS}); r=$OMPI_COMM_WORLD_LOCAL_RANK; export UCX_NET_DEVICES=mlx5_${{p[$r]}}:1 "
    'CUDA_VISIBLE_DEVICES=$r; exec "$@"'
)


def preset() -> tuple[str, list[str], dict[str, str]]:
    """mpirun, its flags and the environment of the preset the tests run with."""
    body = json.loads((HERE / "presets" / "nplb_h100_gpu.json").read_text())["nplb_h100_gpu"]
    launcher = body["launchers"]["mpirun"]
    env = {k: os.path.expandvars(v).replace("/root/crab/lab", LAB) for k, v in body["env"].items()}
    env.update(
        UCX_MAX_RNDV_RAILS="1", UCX_IB_ROCE_REACHABILITY_MODE="all", CUDA_DEVICE_ORDER="PCI_BUS_ID"
    )
    return launcher["command"].replace("/root/crab/lab", LAB), launcher["flags"], env


def without_plm(flags: list[str]) -> list[str]:
    """The flags without `--mca plm VALUE`: how mpirun starts its daemons is what step 1 compares."""
    at = next((i for i in range(len(flags) - 1) if flags[i : i + 2] == ["--mca", "plm"]), None)
    return flags if at is None else flags[:at] + flags[at + 3 :]


def call(argv: list[str], seconds: float, env: dict[str, str], stdin: str = "") -> tuple[int, str]:
    """Exit code and output (both streams); 124 when the time ran out, with the output so far."""
    command = ["timeout", "-k", "5", str(seconds), *argv]
    try:
        done = subprocess.run(
            command,
            input=stdin,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            errors="replace",
            env={**os.environ, **env},
            check=False,
        )
    except OSError as error:
        return 127, str(error)
    return done.returncode, done.stdout


def reason(code: int, text: str) -> str:
    """The most telling line of a failed command."""
    lines = [line.strip() for line in text.splitlines() if re.search(r"[A-Za-z]", line)]
    telling = [
        line
        for line in lines
        if re.search(r"srun|slurm|fatal|error|denied|cannot|not found|no such|refused", line, re.I)
    ]
    end = "time ran out" if code == 124 else f"exit {code}"
    return f"{end}: {(telling or lines or ['no output'])[0]}"


def remote(host: str, script: str, seconds: float = 40) -> str:
    ssh = os.environ.get("SSH", "ssh").split()
    argv = [*ssh, "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", host, "bash -s"]
    return call(argv, seconds, {}, script)[1]


def counters(hosts: list[str]) -> dict[str, Counter[str]]:
    """Per host, every counter summed over its ports."""

    def read(host: str) -> Counter[str]:
        total: Counter[str] = Counter()
        for line in remote(host, READ_COUNTERS).splitlines():
            name, _, value = line.strip().partition(" ")
            if value.strip().isdigit():
                total[name] += int(value)
        return total

    with ThreadPoolExecutor(len(hosts)) as pool:
        return dict(zip(hosts, pool.map(read, hosts), strict=True))


def short(number: int) -> str:
    for unit, size in (("G", 10**9), ("M", 10**6), ("k", 10**3)):
        if number >= size:
            return f"{number / size:.0f}{unit}"
    return str(number)


def slowest_rank(text: str) -> float | None:
    """The median over the iterations of the slowest rank's seconds in Blink's table."""
    lines = [line.strip() for line in text.splitlines()]
    if "Average,Minimum,Maximum,Median,MainRank" not in lines:
        return None
    rows = lines[lines.index("Average,Minimum,Maximum,Median,MainRank") + 1 :]
    values = [
        float(row.split(",")[2]) for row in rows if re.fullmatch(r"[\d.e+-]+(,[\d.e+-]+){4}", row)
    ]
    return statistics.median(values) if values else None


def show(text: str) -> None:
    print(text[:WIDTH], flush=True)


def start_check(hosts: list[str]) -> dict[str, list[str]]:
    """Step 1. The nodes each way of starting failed on."""
    mpirun, flags, env = preset()
    ways = {"srun": [], "ssh": ["--mca", "plm", "^slurm"]}
    tests = list(itertools.product(hosts[1:], ways))

    def start(test: tuple[str, str]) -> tuple[int, str]:
        host, way = test
        argv = [mpirun, "-n", "1", "-H", host, "--bind-to", "none", *without_plm(flags), *ways[way]]
        return call([*argv, "echo", "started"], 30, env)

    with ThreadPoolExecutor(len(tests)) as pool:
        answers = list(pool.map(start, tests))
    failed: dict[str, list[str]] = {way: [] for way in ways}
    show("1. MPI start inside a Slurm job")
    for (host, way), (code, text) in zip(tests, answers, strict=True):
        good = code == 0 and "started" in text.split()
        if not good:
            failed[way].append(host)
        show(f"{host} {way:<5}" + ("OK" if good else f"FAIL {reason(code, text)}"))
    return failed


def settings_check(hosts: list[str]) -> bool:
    """Step 2. True when every port of every node has the same settings."""
    show("2. NIC settings (ports, settings)")
    with ThreadPoolExecutor(len(hosts)) as pool:
        texts = list(pool.map(lambda host: remote(host, READ_SETTINGS), hosts))
    seen = set()
    for host, text in zip(hosts, texts, strict=True):
        found = Counter(line[4:].strip() for line in text.splitlines() if line.startswith("SET "))
        for setting, ports in found.most_common(3):
            show(f"{host} {ports:>2}  {setting}")
        if not found:
            show(f"{host} no answer: {reason(1, text)}")
        seen |= set(found) or {host}
    return len(seen) == 1


def traffic_check(hosts: list[str], quick: bool = False) -> list[str]:
    """Step 3. The runs that failed or were slow, as `a2a node1-node2`; `quick`: the runs that failed."""
    mpirun, flags, env = preset()
    pairs = list(itertools.combinations(hosts, 2))
    tests = [("a2a", pair) for pair in pairs]
    if len(hosts) == 4:  # the interleaved layout of the final tests
        tests += [("perm", (hosts[0], hosts[2])), ("perm", (hosts[1], hosts[3]))]
    if quick:
        tests = [("a2a", (hosts[0], hosts[2])), *tests[-2:]]
    results, total = [], Counter[str]()
    programs = {"a2a": ("alltoall_comm_only", 3, 1), "perm": ("pairwise_b", 200, 20)}
    if not quick:
        show("3. 64 MiB between two nodes, and what their NICs counted")
    bad = []
    before = counters(hosts)
    for kind, pair in tests:
        program, count, warmup = programs[kind]
        line = [mpirun, "-n", "16", "-H", ",".join(host for host in pair for _ in range(8))]
        line += ["--cpu-list", CORES, "--bind-to", "cpu-list:ordered"]
        for name in ("LD_LIBRARY_PATH", "UCX_MAX_RNDV_RAILS", "UCX_IB_ROCE_REACHABILITY_MODE"):
            line += ["-x", name]
        line += ["-x", "CUDA_DEVICE_ORDER", *without_plm(flags), "--mca", "plm", "^slurm"]
        line += ["bash", "-c", RANK, "rank", f"{LAB}/blink-gpu/build-cuda/bin/{program}"]
        line += ["-msgsize", str(SIZE), "-iter", str(count), "-warmup", str(warmup), "-grty", "1"]
        code, text = call([*line, "-maxsamples", str(count), "-gpu"], RUN_TIMEOUT_S, env)
        after = counters(hosts)
        moved = {
            column: sum(after[h][name] - before[h][name] for h in pair for name in names)
            for column, names in COLUMNS.items()
        }
        before = after
        total.update(moved)
        seconds = slowest_rank(text) if code == 0 else None
        name = f"{kind} {'-'.join(pair)}"
        if seconds is None:
            good, result = False, "FAIL"
        elif kind == "perm":
            speed = SIZE * 8 / seconds / 1e9
            good, result = speed >= SLOW_PERM_GBPS, f"{speed:.0f} Gb/s"
        else:
            good, result = seconds * 1e3 <= SLOW_A2A_MS, f"{seconds * 1e3:.1f} ms"
        results.append(f"{kind} {result}")
        if quick:
            bad += [name] if seconds is None else []
            continue
        counted = " ".join(f"{column} {short(value)}" for column, value in moved.items())
        show(f"{name:<21}{result:<10}{'' if good else 'SLOW' if seconds else '':<5}{counted}")
        if seconds is None:
            show(f"    {reason(code, text)}")
        if not good:
            bad.append(name)
    if quick:
        counted = (f"{name} {short(value)}" for name, value in total.items())
        print(", ".join(results) + "  " + " ".join(counted))
    return bad


def inside(hosts: list[str]) -> int:
    start = time.monotonic()
    failed = start_check(hosts)
    same = settings_check(hosts)
    bad = traffic_check(hosts)
    show(f"done in {time.monotonic() - start:.0f} s")
    problems = [f"{way} start fails on {' '.join(names)}" for way, names in failed.items() if names]
    if not same:
        problems.append("NIC settings differ")
    if bad:
        problems.append("slow or failed: " + ", ".join(bad))
    print("VERDICT: " + ("; ".join(problems) if problems else "OK"))
    return 1 if problems else 0


def main(argv: list[str]) -> int:
    if argv[:1] in (["-h"], ["--help"]):
        print((__doc__ or "").strip())
        return 0
    if argv[:2] == ["--inside", "--quick"]:
        return 1 if traffic_check(argv[2:], quick=True) else 0
    if argv[:1] == ["--inside"]:
        return inside(argv[1:])
    quick = argv[:1] if argv[:1] == ["--quick"] else []
    hosts = argv[len(quick) :] or os.environ.get("NODES", "").split()
    if len(hosts) < 2 or (quick and len(hosts) != 4):
        print("net_check: no hosts; run '. examples/nplb/lab_setup.sh' first", file=sys.stderr)
        return 2
    job = ["salloc", "-Q", "--immediate=30", "--exclusive", "--time=10", "--ntasks-per-node=8"]
    job += [f"--nodes={len(hosts)}", f"--nodelist={','.join(hosts)}"]
    if os.environ.get("SBATCH_PARTITION"):
        job.append(f"--partition={os.environ['SBATCH_PARTITION']}")
    try:
        return subprocess.run(
            [*job, sys.executable, __file__, "--inside", *quick, *hosts]
        ).returncode
    except OSError as error:
        print(f"net_check: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
