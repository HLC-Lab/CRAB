"""examples/nplb/nic_fix.py: equal flow control on every node, and what else differs, on fake commands.

The remote scripts run here against a fake sysfs per node in tmp_path; nothing reaches another machine.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "examples" / "nplb" / "nic_fix.py"
HOSTS = ("n1", "n2", "n3")
GOOD = "dscp 0 1 0 0 1 0 1 0 0"

# Runs the remote script on the fake sysfs of the host.
FAKE_SSH = """#!/usr/bin/env bash
while [[ $1 == -o ]]; do shift 2; done
export HOST=$1
sed "s#/sys/class/infiniband#$WORLD/$HOST/ib#g; s#/sys/class/net#$WORLD/$HOST/net#g" | bash -s
"""
# State file <world>/<host>/<netdev>.qos: "trust dcbx pfc0 .. pfc7".
FAKE_QOS = """#!/usr/bin/env bash
file=$WORLD/$HOST/$2.qos
if [[ ${3:-} == --trust ]]; then
    echo "$HOST $*" >> "$WORLD/qos.log"
    [[ -e $WORLD/readonly ]] && { echo "Operation not permitted" >&2; exit 1; }
    echo "$4 0 ${6//,/ }" > "$file"
    exit
fi
read -r trust _ pfc < "$file"
printf 'DCBX mode: OS controlled\\nPriority trust state: %s\\nPFC configuration:\\n' "$trust"
printf '\\tpriority    0   1   2   3   4   5   6   7\\n\\tenabled     %s\\n' "${pfc// /   }"
"""
FAKE_PING = """#!/usr/bin/env bash
[[ -e $WORLD/$HOST/noroute ]] && { echo "ping: connect: Network is unreachable"; exit 2; }
[[ $6 == 10.* && $HOST == n3 ]] && ! grep -q "from $6 " "$WORLD/$HOST/rules" && exit 1
exit 0
"""
FAKE_IP = """#!/usr/bin/env bash
case "$*" in
    "-4 -o addr show dev "*) echo "3: $6    inet 10.${6#*eth}.${HOST#n}.1/24 scope global $6" ;;
    "route get"*) echo "RTNETLINK answers: Network is unreachable" ;;
    "rule add "* | "route replace "*)
        echo "$HOST $*" >> "$WORLD/ip.log"
        [[ $1 == rule ]] && echo "$4: ${*:5}" >> "$WORLD/$HOST/rules" ;;
    *"rule show" | rule) cat "$WORLD/$HOST/rules" ;;
    *"route show table 254") cat "$WORLD/$HOST/main" 2>/dev/null ;;
    *"route show table 1"*) t=${*: -1}; n=$((t - 100))
        echo "default via 10.$n.${HOST#n}.254 dev eth$n proto static " ;;
esac
"""
FAKE_MPIRUN = """#!/usr/bin/env bash
if [[ -e $WORLD/n3/noroute && "$*" == *n3,* ]]; then
    echo "[1.5] [n3:1:0]  ib_device.c:1385 UCX  ERROR   ibv_create_ah(dlid=49152 sl=0 dgid=::ffff:10.0.0.1 traffic_class=106) for UD on mlx5_0 failed: Network is unreachable"
    exit 1
fi
"""


@pytest.fixture
def world(tmp_path: Path) -> Path:
    commands = tmp_path / "bin"
    lab = tmp_path / "lab" / "ompi-cuda" / "bin"
    commands.mkdir()
    lab.mkdir(parents=True)
    quiet = "#!/usr/bin/env bash\n"
    for path, text in (
        (commands / "ssh", FAKE_SSH),
        (commands / "mlnx_qos", FAKE_QOS),
        (commands / "ping", FAKE_PING),
        (commands / "ip", FAKE_IP),
        (commands / "lspci", quiet),
        (commands / "nvidia-smi", quiet),
        (lab / "mpirun", FAKE_MPIRUN),
    ):
        path.write_text(text)
        path.chmod(0o755)
    for host in HOSTS:
        for number in (0, 1, 2, 6):  # 6 is one of the unused ports: never read or changed
            port = tmp_path / host / "ib" / f"mlx5_{number}"
            (port / "ports" / "1").mkdir(parents=True)
            (port / "ports" / "1" / "state").write_text("4: ACTIVE\n")
            (port / "ports" / "1" / "rate").write_text("400 Gb/sec (4X NDR)\n")
            (port / "device" / "net" / f"eth{number}").mkdir(parents=True)
            (tmp_path / host / f"eth{number}.qos").write_text(GOOD)
        own = [f"3200{n}: from 10.{n}.{host[1:]}.1 lookup 10{n}" for n in (0, 1, 2)]
        rules = ["0: from all lookup 255", *own, "32766: from all lookup 254"]
        (tmp_path / host / "rules").write_text("\n".join(rules) + "\n")
    return tmp_path


def run(world: Path, *words: str) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k != "NODES"}
    env |= {"PATH": f"{world / 'bin'}:{env['PATH']}", "WORLD": str(world)}
    env["LAB"] = str(world / "lab")
    command = [sys.executable, str(SCRIPT), *words]
    return subprocess.run(command, env=env, capture_output=True, text=True, timeout=60)


def test_equal_nodes_are_ok_and_nothing_is_changed(world: Path) -> None:
    done = run(world, *HOSTS)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "all OK: trust=dscp pfc=10010100" in done.stdout
    assert "n1 to n2 4/4  n3 4/4" in done.stdout  # ports 0 and 2 are next to a GPU, 1 is not
    assert done.stdout.splitlines()[-1] == "VERDICT: OK"
    assert not (world / "qos.log").exists()


def test_the_odd_node_gets_the_usual_flow_control(world: Path) -> None:
    for number in (0, 1, 2):
        (world / "n2" / f"eth{number}.qos").write_text("pcp 0 0 0 0 0 0 0 0 0")
    done = run(world, *HOSTS)
    assert "n2 3 ports: trust=pcp pfc=00000000 -> trust=dscp pfc=10010100" in done.stdout
    assert "all OK: trust=dscp pfc=10010100" in done.stdout
    assert done.returncode == 0, done.stdout + done.stderr
    calls = sorted((world / "qos.log").read_text().splitlines())
    assert calls == [f"n2 -i eth{n} --trust dscp --pfc 1,0,0,1,0,1,0,0" for n in (0, 1, 2)]


def test_a_dry_run_changes_nothing(world: Path) -> None:
    (world / "n2" / "eth0.qos").write_text("pcp 0 0 0 0 0 0 0 0 0")
    done = run(world, "--dry-run", *HOSTS)
    assert "n2 1 ports: trust=pcp pfc=00000000" in done.stdout and "(not changed)" in done.stdout
    assert not (world / "qos.log").exists()
    assert done.returncode == 1


def test_a_setting_that_does_not_stick_is_reported(world: Path) -> None:
    (world / "n2" / "eth0.qos").write_text("pcp 0 0 0 0 0 0 0 0 0")
    (world / "readonly").touch()
    done = run(world, *HOSTS)
    assert "n2 mlx5_0 Operation not permitted" in done.stdout
    assert done.returncode == 1


def test_it_names_the_port_that_differs_and_why_a_node_is_not_reached(world: Path) -> None:
    (world / "n1" / "ib" / "mlx5_2" / "ports" / "1" / "rate").write_text("200 Gb/sec (4X HDR)\n")
    (world / "n3" / "noroute").touch()
    done = run(world, *HOSTS)
    assert "rate: most 400 Gb/sec (4X NDR)" in done.stdout
    assert "    n1: 200 Gb/sec (4X HDR) on 1 ports (mlx5_2)" in done.stdout
    assert "n3 to n1 0/4  n2 0/4" in done.stdout
    assert "Network is unreachable; route: RTNETLINK" in done.stdout
    assert "n1-n3 FAIL exit 1" in done.stdout
    assert (
        "    ibv_create_ah(::ffff:10.0.0.1) for UD on mlx5_0 failed: Network is unr" in done.stdout
    )
    assert done.stdout.splitlines()[-1] == "VERDICT: 1 differences, 8 pings lost, 1 MPI runs failed"


def test_a_node_without_source_rules_gets_them_with_its_own_addresses(world: Path) -> None:
    (world / "n3" / "rules").write_text("0: from all lookup 255\n32766: from all lookup 254\n")
    (world / "n3" / "main").write_text("10.1.0.0/16 via 10.1.3.253 dev eth1 \n")
    done = run(world, *HOSTS)
    assert "n3 has 2 rules, most 5: 3 to add as on n1" in done.stdout
    assert "all OK: 5 rules" in done.stdout
    assert "n3 to n1 4/4  n2 4/4" in done.stdout
    assert done.returncode == 0, done.stdout + done.stderr
    assert (world / "ip.log").read_text().splitlines() == [
        "n3 route replace default via 10.0.3.254 dev eth0 proto static table 100",
        "n3 route replace default via 10.1.3.253 dev eth1 proto static table 101",
        "n3 route replace default via 10.2.3.254 dev eth2 proto static table 102",
        "n3 rule add priority 32000 from 10.0.3.1 lookup 100",
        "n3 rule add priority 32001 from 10.1.3.1 lookup 101",
        "n3 rule add priority 32002 from 10.2.3.1 lookup 102",
    ]


def test_a_dry_run_only_shows_the_missing_rules(world: Path) -> None:
    (world / "n3" / "rules").write_text("0: from all lookup 255\n32766: from all lookup 254\n")
    done = run(world, "--dry-run", *HOSTS)
    assert "3 to add as on n1 (not changed)" in done.stdout
    assert "n3 to n1 0/4  n2 0/4" in done.stdout
    assert not (world / "ip.log").exists()
