#!/usr/bin/env python3
"""Give every node the same RDMA flow control settings, then show what else differs between the nodes.

    examples/nplb/nic_fix.py [--dry-run] [HOST...]     (default: the nodes in $NODES, set by lab_setup.sh)

Run it with an empty queue; it takes about a minute and prints one screen:
  1. flow control: the trust mode and PFC priorities most ports have are set with mlnx_qos on the ports
     that differ (until the next reboot of the node), and read again. Nothing else is changed;
     --dry-run only shows them.
  2. what still differs between the ports or the nodes: QoS table, ECN, PCIe link, port rate, GIDs,
     address, firmware, PCIe access control (ACS), IOMMU, kernel, driver;
  3. pings from every GPU's port to every GPU's port of the other nodes, and the first failure;
  4. the full message of an MPI run between the first node and each node.
Exit 0 when nothing differs and everything answers, 1 otherwise, 2 for bad usage.
Env: LAB (default /root/crab/lab), SSH (default ssh).
"""

from __future__ import annotations

import os
import re
import sys
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from net_check import CORES, EACH_PORT, LAB, PORTS, RANK, WIDTH, call, preset, remote

GPU_PORTS = [f"mlx5_{number}" for number in PORTS.split()]
READ = (
    """
one() {
    d=${1##*/}
    p() { echo "PORT|$d|$1|$2"; }
    q=$(timeout 15 mlnx_qos -i "$2" 2>/dev/null)
    t=$(sed -n 's/.*trust state: *//p' <<<"$q" | head -n 1)
    e=$(sed -n 's/^[[:space:]]*enabled//p' <<<"$q" | head -n 1 | tr -d '[:space:]')
    p flow "trust=${t:-?} pfc=${e:-?}"
    p qos-table "$(grep -v 'trust state\\|enabled' <<<"$q" | tr -s '[:space:]' ' ')"
    p ecn "$(cat /sys/class/net/"$2"/ecn/roce_[nr]p/enable/* 2>/dev/null | tr -d '\\n')"
    p pcie "$(cat "$1/device/current_link_speed" 2>/dev/null) x$(cat "$1/device/current_link_width" 2>/dev/null)"
    p read-request "$(timeout 10 lspci -s "$(basename "$(readlink -f "$1/device")")" -vv 2>/dev/null | grep -o 'MaxReadReq [0-9]*' | head -n 1)"
    p rate "$(cat "$1/ports/1/rate" 2>/dev/null)"
    p mtu "$(cat "/sys/class/net/$2/mtu" 2>/dev/null)"
    p firmware "$(cat "$1/fw_ver" 2>/dev/null)"
    a=$(ip -4 -o addr show dev "$2" 2>/dev/null | awk '{print $4; exit}')
    p address "${a:+/${a#*/}}"
    g=
    for f in "$1"/ports/1/gids/*; do
        i=${f##*/}
        [[ $(cat "$f" 2>/dev/null) == 0000:0000:0000:0000:0000:ffff:* ]] || continue
        [[ $(cat "$1/ports/1/gid_attrs/types/$i" 2>/dev/null) == *v2* ]] && g+="$i "
    done
    p gid-v2-ipv4 "$g"
    echo "IP|$d|$2|${a%/*}"
}
"""
    + EACH_PORT
    + """
n() { echo "NODE|$1|$2"; }
n kernel "$(uname -r)"
n driver "$(cat /sys/module/mlx5_core/version 2>/dev/null)"
n nvidia "$(cat /sys/module/nvidia/version 2>/dev/null)"
n peermem "$(grep -c '^nvidia_peermem' /proc/modules)"
n acs-ports-on "$(timeout 20 lspci -vvv 2>/dev/null | grep -c 'ACSCtl:.*SrcValid+')"
n iommus "$(ls /sys/class/iommu 2>/dev/null | wc -l)"
n gpu-link "$(nvidia-smi --query-gpu=pcie.link.gen.max,pcie.link.width.current --format=csv,noheader 2>/dev/null | sort | uniq -c | tr -s ' \\n' ' ')"
n routing-rules "$(ip rule 2>/dev/null | wc -l)"
"""
)


def everywhere(hosts: list[str], scripts: dict[str, str]) -> dict[str, list[list[str]]]:
    """The `A|B|C` lines each host prints for its script, split."""
    with ThreadPoolExecutor(len(hosts)) as pool:
        texts = list(pool.map(lambda host: remote(host, scripts[host], 90), hosts))
    return {
        host: [line.split("|") for line in text.splitlines() if "|" in line]
        for host, text in zip(hosts, texts, strict=True)
    }


def show(text: str) -> None:
    print(text[: 2 * WIDTH], flush=True)


def read(hosts: list[str]) -> dict[str, list[list[str]]]:
    return everywhere(hosts, dict.fromkeys(hosts, READ))


def flow_fix(hosts: list[str], facts: dict[str, list[list[str]]], dry: bool) -> bool:
    """Set the most common trust mode and PFC priorities on the ports that differ. True: changed."""
    flows = {
        (host, line[1]): line[3] for host in hosts for line in facts[host] if line[2:3] == ["flow"]
    }
    known = Counter(value for value in flows.values() if "?" not in value)
    if not known:
        show("no port could be read (is mlnx_qos installed?)")
        return False
    good = known.most_common(1)[0][0]
    trust, pfc = re.fullmatch(r"trust=(\S+) pfc=(\d+)", good).groups()  # type: ignore[union-attr]
    scripts = {}
    for host in hosts:
        names = {line[1]: line[2] for line in facts[host] if line[0] == "IP"}
        odd = {dev: value for (node, dev), value in flows.items() if node == host and value != good}
        for value, count in Counter(odd.values()).items():
            show(f"{host} {count} ports: {value} -> {good}{' (not changed)' if dry else ''}")
        if odd:
            scripts[host] = "\n".join(
                f"mlnx_qos -i {names[dev]} --trust {trust} --pfc {','.join(pfc)} 2>&1 >/dev/null | "
                f"head -n 1 | sed 's/^/ERR|{dev}|/'"
                for dev in odd
            )
    if not scripts:
        show(f"all OK: {good}")
    if not scripts or dry:
        return False
    for host, lines in everywhere(list(scripts), scripts).items():
        for line in lines[:2]:
            show(f"{host} {' '.join(line[1:])}")
    return True


def differences(hosts: list[str], facts: dict[str, list[list[str]]]) -> int:
    """Print every fact that is not the same everywhere; how many there are."""
    values: dict[str, dict[str, dict[str, list[str]]]] = defaultdict(lambda: defaultdict(dict))
    for host in hosts:
        for line in facts[host]:
            if line[0] == "PORT":
                values[line[2]][host].setdefault("|".join(line[3:]), []).append(line[1])
            elif line[0] == "NODE":
                values[line[1]][host].setdefault("|".join(line[2:]), []).append("")
    found = 0
    for fact, by_host in values.items():
        count: Counter[str] = Counter()
        for seen in by_host.values():
            count.update({value: len(devs) for value, devs in seen.items()})
        if len(count) == 1:
            continue
        found += 1
        usual = count.most_common(1)[0][0]
        if fact == "qos-table":  # one long line: show only its words that differ
            show("qos-table differs:")
        else:
            show(f"{fact}: most {usual.strip() or 'none'}")
        for host, seen in by_host.items():
            for value, devs in seen.items():
                if value == usual:
                    continue
                if fact == "qos-table":
                    mine, theirs = value.split(), usual.split()
                    at = next((i for i, (a, b) in enumerate(zip(mine, theirs)) if a != b), 0)  # noqa: B905
                    show(f"    {host} {len(devs)} ports: {' '.join(mine[max(0, at - 3) : at + 9])}")
                    show(f"    most: {' '.join(theirs[max(0, at - 3) : at + 9])}")
                    continue
                ports = f" on {len(devs)} ports" if devs[0] else ""
                names = f" ({' '.join(devs)})" if devs[0] and len(devs) < 5 else ""
                show(f"    {host}: {value.strip() or 'none'}{ports}{names}")
    if not found:
        show("nothing")
    return found


def pings(hosts: list[str], facts: dict[str, list[list[str]]]) -> int:
    """Ping from every GPU's port to every GPU's port of the other nodes; the number of failures."""
    ports = {
        host: [line[1:] for line in facts[host] if line[0] == "IP" and line[1] in GPU_PORTS]
        for host in hosts
    }
    scripts = {}
    for host in hosts:
        lines = [
            "one() {",
            '    o=$(ping -c 1 -W 2 -I "$2" "$4" 2>&1) && echo "OK|$3" && return',
            '    w=$(grep -m 1 -iE "unreach|unknown|invalid|cannot|denied|bind" <<<"$o")',
            '    r=$(ip route get "$4" oif "$2" 2>&1 | head -n 1 | tr -s " ")',
            '    echo "BAD|$3|$1 to $5: ${w:-no answer}; route: $r"',
            "}",
        ]
        for dev, net, _ in ports[host]:
            for other in hosts:
                if other != host:
                    lines += [
                        f"one {dev} {net} {other} {far[2] or 'none'} {far[0]} &"
                        for far in ports[other]
                    ]
            lines.append("wait")
        scripts[host] = "\n".join(lines)
    bad = 0
    for host, lines_found in everywhere(hosts, scripts).items():
        count: dict[str, Counter[str]] = defaultdict(Counter)
        first: dict[str, str] = {}
        for line in lines_found:
            count[line[1]][line[0]] += 1
            if line[0] == "BAD":
                first.setdefault(line[1], line[2])
        cells = []
        for other in hosts:
            if other != host:
                answered = count[other]["OK"]
                wanted = len(ports[host]) * len(ports[other])
                bad += wanted - answered
                cells.append(f"{other} {answered}/{wanted}")
        show(f"{host} to " + "  ".join(cells))
        for text in list(first.values())[:1]:
            show(f"    {text}")
    return bad


def mpi_runs(hosts: list[str]) -> int:
    """A tiny all-to-all between the first node and each other node; the number that failed."""
    mpirun, flags, env = preset()
    failed = 0
    for host in hosts[1:]:
        pair = ",".join(node for node in (hosts[0], host) for _ in range(8))
        line = [mpirun, "-n", "16", "-H", pair, "--cpu-list", CORES, "--bind-to"]
        line += ["cpu-list:ordered", "-x", "LD_LIBRARY_PATH", "-x", "UCX_MAX_RNDV_RAILS"]
        line += ["-x", "UCX_IB_ROCE_REACHABILITY_MODE", "-x", "CUDA_DEVICE_ORDER", *flags]
        line += ["bash", "-c", RANK, "rank", f"{LAB}/blink-gpu/build-cuda/bin/alltoall_comm_only"]
        code, text = call(
            [*line, "-msgsize", "65536", "-iter", "5", "-warmup", "1", "-gpu"], 25, env
        )
        show(f"{hosts[0]}-{host} " + ("OK" if code == 0 else f"FAIL exit {code}"))
        if code:
            failed += 1
            errors = [
                part for part in text.splitlines() if re.search(r"UCX +(ERROR|FATAL)", part, re.I)
            ]
            errors = [re.sub(r"^.*UCX +\w+ +", "", part) for part in errors]
            messages = Counter(re.sub(r"\(.*dgid=(\S+).*?\)", r"(\1)", part) for part in errors)
            for message, _ in messages.most_common(2):
                show(f"    {message}")
    return failed


def main(argv: list[str]) -> int:
    if argv[:1] in (["-h"], ["--help"]):
        print((__doc__ or "").strip())
        return 0
    dry = "--dry-run" in argv
    hosts = [word for word in argv if word != "--dry-run"] or os.environ.get("NODES", "").split()
    if len(hosts) < 2 or any(host.startswith("-") for host in hosts):
        print("nic_fix: no hosts; run '. examples/nplb/lab_setup.sh' first", file=sys.stderr)
        return 2
    show("1. flow control")
    facts = read(hosts)
    if flow_fix(hosts, facts, dry):
        facts = read(hosts)
        flow_fix(hosts, facts, True)
    show("2. what else differs")
    different = differences(hosts, facts)
    show("3. pings between the GPUs' ports")
    lost = pings(hosts, facts)
    show("4. MPI over RDMA")
    failed = mpi_runs(hosts)
    good = not (different or lost or failed)
    print(
        "VERDICT: OK"
        if good
        else f"VERDICT: {different} differences, {lost} pings lost, {failed} MPI runs failed"
    )
    return 0 if good else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
