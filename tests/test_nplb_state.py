"""examples/nplb/state.py: SR, AR and NPLB of the lab, against fake switches and fake NIC helpers.

The fake ssh is a small switch: views, a candidate configuration that `commit` makes live, a prompt.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

NPLB = Path(__file__).resolve().parents[1] / "examples" / "nplb"
PASSWORD = "pw$@1"
NPLB_ON = [
    "nplb-er mode mode2",
    "mode2 enable",
    "id 1001 match nplb-er mode2 qos-local-id 13",
]
RAIL = "load-balance ecmp rail-group enable"
ADAPTIVE = "load-balance adaptive-orchestrator enable"

FAKE_SSH = f"""#!{sys.executable}
import os, subprocess, sys
from pathlib import Path
world = Path(os.environ["WORLD"])
address = sys.argv[-1].split("@")[1]
given = subprocess.run([os.environ["SSH_ASKPASS"]], capture_output=True, text=True).stdout.strip()
if given != {PASSWORD!r}:
    print("Permission denied (password)."); sys.exit(255)
file = world / address
live = file.read_text().splitlines()
new, view = list(live), []
def prompt():
    mark = "*" if new != live else "~"
    print("[" + mark + "-".join(["SW", *view[1:]]) + "]" if view else "<SW>", end="", flush=True)
print("Info: the last login"); prompt()
for line in sys.stdin:
    line = line.strip(); print(line)
    with (world / "typed").open("a") as log: log.write(address + " " + line + "\\n")
    if line == "quit":
        if not view: break
        view.pop()
    elif line == "return": view = []
    elif line == "system-view": view = ["sys"]
    elif line == "commit":
        if (world / "asks").exists():
            print("Warning: this may break things. Continue? [Y/N]:", end="", flush=True); continue
        live = list(new); file.write_text("\\n".join(live))
    elif line.startswith("display"):
        for group in [text for text in live if text.startswith("rail-group ") and "|" not in text]:
            print("\\n".join([group, *(" " + t.split("|")[1] for t in live if t.startswith(group + "|")), "#"]))
        print("\\n".join(text if "/" not in text else "interface " + text.split("/", 1)[0] + "/1\\n " + text.split("/", 1)[1] + "\\n#" for text in live if not text.startswith("rail-group ")))
    elif line in ("packet event monitor", "packet-loss self-heal"): view.append(line)
    elif line.startswith("interface "): view.append(line)
    elif line.startswith("undo rail-group ") and any(text.startswith(line[5:] + "|") for text in new):
        print("Error: The group has member ports. Delete them first.")
    elif line.startswith("undo rail-group "):
        print("Warning: the group is deleted. Continue? [Y/N]:", end="", flush=True)
        assert sys.stdin.readline().strip() == "y"
        print("y"); new = [text for text in new if text.split("|")[0] != line[5:]]
    elif line.startswith("rail-group "):
        view.append(line); new += [line] if line not in new else []
    elif view[-1:] and view[-1].startswith("rail-group "):
        if line.startswith("undo "): [new.remove(t) for t in list(new) if t.split(" index")[0] == view[-1] + "|" + line[5:]]
        elif any(text.endswith("|" + line) for text in new): print("Error: The interface is in another group.")
        else: new.append(view[-1] + "|" + line)
    elif line == "undo nplb-er mode mode2" and os.environ.get("SHORT_UNDO"):
        print("Error: Unrecognized command found.")
    elif line == "undo nplb-er mode":
        if "nplb-er mode mode2" in new: new.remove("nplb-er mode mode2")
        else: print("Error: The configuration does not exist.")
    elif line == "load-balance adaptive-orchestrator enable" and "nplb-er mode mode2" in new:
        print("Error: The commands are mutually exclusive.")
    elif line == "load-balance adaptive-orchestrator enable" and sum("rail-group " in t and "|" not in t for t in new) > 1:
        print("Error: The number of rail group is more than one.")
    elif view[-1:] and view[-1].startswith("interface ") and "nplb-er" in line:
        text = view[-1].split()[1].split("/")[0] + "/nplb-er mode2 enable"
        if line.startswith("undo "): new.remove(text)
        else: new.append(text)
    elif line.startswith("undo "):
        if line[5:] in new: new.remove(line[5:])
        else: print("Error: The configuration does not exist.")
    elif view and not (address == os.environ.get("STUCK") and line == "mode2 enable"):
        if line not in new: new.append(line)
        if line == "nplb-er mode mode2": view.append(line)
    prompt()
"""
FAKE_STATE = """echo "$*" >> "$WORLD/nics"
read -r sr ar < "$WORLD/nic"
for i in 1 2 3; do echo "n1  mlx5_$i  0000:1$i:00.0  SR=$sr AR=$ar"; done
"""
FAKE_SET = """read -r sr ar < "$WORLD/nic"
[[ %s == sr && $1 == 1 && $ar == 1 ]] && { echo refused; exit 1; }
echo "%s=$*" >> "$WORLD/nics"
echo "%s" > "$WORLD/nic"
"""


@pytest.fixture
def world(tmp_path: Path) -> Path:
    scripts = tmp_path / "examples" / "nplb"
    scripts.mkdir(parents=True)
    shutil.copy(NPLB / "state.py", scripts)
    (scripts / "sr_state.sh").write_text(FAKE_STATE)
    (scripts / "sr_set.sh").write_text(FAKE_SET % ("sr", "sr", "$1 $ar"))
    (scripts / "ar_set.sh").write_text(FAKE_SET % ("ar", "ar", "$sr $1"))
    commands = tmp_path / "bin"
    commands.mkdir()
    (commands / "ssh").write_text(FAKE_SSH)
    (commands / "squeue").write_text('#!/bin/sh\ncat "$WORLD/queue" 2>/dev/null\nexit 0\n')
    for command in commands.iterdir():
        command.chmod(0o755)
    (tmp_path / "nic").write_text("1 0\n")
    for end in (77, 78, 75, 176, 204, 205):
        (tmp_path / f"80.3.149.{end}").write_text(RAIL)
    return tmp_path


def run(
    world: Path, *words: str, password: str = PASSWORD, **more: str
) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "WORLD": str(world), "NODES": "n1 n2", "SWITCH_WAIT": "10", **more}
    env["PATH"] = f"{world / 'bin'}:{env['PATH']}"
    return subprocess.run(
        [sys.executable, str(world / "examples" / "nplb" / "state.py"), *words],
        input=password + "\n",
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        start_new_session=True,  # no terminal: getpass reads the password from stdin
    )


def config(world: Path, end: int) -> list[str]:
    return sorted((world / f"80.3.149.{end}").read_text().splitlines())


def test_it_shows_the_state_and_the_run_that_fits(world: Path) -> None:
    done = run(world)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "NICs    SR on       AR off      (3 ports)" in done.stdout
    assert "Leaf4   NPLB off     AR off      rail-group on  (general)" in done.stdout
    assert "crab run -p nplb_h100_gpu examples/nplb/final/sr-on_ar-off_nplb-off.json" in done.stdout
    typed = (world / "typed").read_text()
    assert "system-view" not in typed and "commit" not in typed


def test_it_sets_everything_and_back(world: Path) -> None:
    done = run(world, "sr-off_ar-off_nplb-on")
    assert done.returncode == 0, done.stdout + done.stderr
    for end in (77, 78, 75, 176, 204, 205):
        assert config(world, end) == sorted(NPLB_ON)
    assert (world / "nic").read_text().split() == ["0", "0"]
    assert "final/sr-off_ar-off_nplb-on.json" in done.stdout.splitlines()[-1]
    done = run(world, "sr-on_ar-on_nplb-off")
    assert done.returncode == 0, done.stdout + done.stderr
    assert config(world, 205) == sorted([RAIL, ADAPTIVE])
    assert (world / "nic").read_text().split() == ["1", "0"]


def test_only_what_differs_is_changed(world: Path) -> None:
    run(world, "sr-off_ar-off_nplb-off")
    assert "system-view" not in (world / "typed").read_text()
    assert [line for line in (world / "nics").read_text().splitlines() if "=" in line] == [
        "sr=0 n1 n2"
    ]


def test_the_other_switches_wait_for_the_first(world: Path) -> None:
    done = run(world, "sr-on_ar-off_nplb-on", STUCK="80.3.149.77")
    assert done.returncode == 1
    assert "Leaf1   NPLB partial" in done.stdout and "VERDICT: FAIL" in done.stdout
    assert config(world, 78) == [RAIL]


def test_a_question_is_never_answered(world: Path) -> None:
    (world / "asks").touch()
    done = run(world, "sr-on_ar-off_nplb-on")
    assert done.returncode == 1
    assert "the switch asks: Warning: this may break things. Continue? [Y/N]:" in done.stdout
    assert config(world, 77) == [RAIL]


def test_one_switch_alone_leaves_the_rest_and_shows_the_session(world: Path) -> None:
    done = run(world, "--only", "Leaf1", "sr-off_ar-off_nplb-on")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "mode2 enable" in done.stdout and "VERDICT: OK" in done.stdout
    assert config(world, 78) == [RAIL]
    assert not (world / "nics").exists()


def test_nothing_changes_while_a_job_runs_or_with_a_wrong_password(world: Path) -> None:
    done = run(world, "sr-off_ar-off_nplb-on", password="wrong")
    assert done.returncode == 1 and "Permission denied" in done.stdout
    (world / "queue").write_text("  42 part crab_job root R 1:00 4 n[1-4]\n")
    done = run(world, "sr-off_ar-off_nplb-on")
    assert done.returncode == 1 and "a job is running, nothing was changed: 42 part" in done.stdout
    assert (world / "nic").read_text() == "1 0\n"


def test_the_password_is_asked_once_and_kept_private(world: Path) -> None:
    kept = world / "local" / "nplb-work" / "switch_password"
    run(world, password="wrong")
    assert not kept.exists()
    run(world)
    assert kept.stat().st_mode & 0o777 == 0o600
    done = run(world, password="wrong")  # not read: the kept one is used
    assert done.returncode == 0 and "switch password" not in done.stdout + done.stderr


def test_nplb_per_port_goes_off_and_comes_back_on_the_same_ports(world: Path) -> None:
    ports = [f"400GE{n}/nplb-er mode2 enable" for n in range(1, 9)]
    for end in (77, 78, 75, 176, 204, 205):
        (world / f"80.3.149.{end}").write_text("\n".join([*ports, NPLB_ON[2]]))
    done = run(world)
    assert "Leaf1   NPLB on      AR off      rail-group off (8 ports)" in done.stdout
    done = run(world, "sr-on_ar-off_nplb-off")
    assert done.returncode == 0, done.stdout + done.stderr
    assert config(world, 205) == []
    assert "rail-group" not in (world / "typed").read_text()
    done = run(world, "sr-on_ar-off_nplb-on")
    assert done.returncode == 0, done.stdout + done.stderr
    assert config(world, 78) == sorted([*ports, NPLB_ON[2]])


@pytest.mark.parametrize("short_undo", [False, True])
def test_ar_on_removes_what_it_excludes_and_ar_off_brings_it_back(
    world: Path, short_undo: bool
) -> None:
    ports = [f"400GE{n}/nplb-er mode2 enable" for n in range(1, 9)]
    member = "rail-group {}|group-member interface 400GE1/0/{} index {}"
    server = ["rail-group ToServer", member.format("ToServer", 1, 0)]
    groups = ["rail-group a", member.format("a", 3, 0), member.format("a", 4, 1), *server]
    found = [*ports, *groups, "nplb-er mode mode2"]
    for end in (77, 78, 75, 176, 204, 205):
        (world / f"80.3.149.{end}").write_text("\n".join(found))
    more = {"SHORT_UNDO": "1"} if short_undo else {}
    done = run(world, "--only", "Leaf1", "sr-on_ar-on_nplb-off", **more)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "   1 rail-group a" in done.stdout and "   8  nplb-er mode2 enable" in done.stdout
    done = run(world, "sr-on_ar-on_nplb-off", **more)
    assert done.returncode == 0, done.stdout + done.stderr
    for end in (77, 205):
        assert config(world, end) == sorted(["load-balance adaptive-orchestrator enable", *server])
    done = run(world, "--only", "Leaf1", "sr-on_ar-off_nplb-off")
    assert done.returncode == 0, done.stdout + done.stderr
    assert config(world, 77) == sorted([*groups, "nplb-er mode mode2"])
    done = run(world, "sr-on_ar-off_nplb-on")
    assert done.returncode == 0, done.stdout + done.stderr
    for end in (77, 205):
        assert config(world, end) == sorted(found)


def test_the_ar_bit_of_the_nics_goes_off_before_sr_goes_on(world: Path) -> None:
    (world / "nic").write_text("0 1\n")
    done = run(world, "sr-on_ar-off_nplb-off")
    assert done.returncode == 0, done.stdout + done.stderr
    assert (world / "nic").read_text().split() == ["1", "0"]


def test_ar_and_nplb_together_are_refused_before_any_login(world: Path) -> None:
    done = run(world, "sr-on_ar-on_nplb-on")
    assert done.returncode == 1 and "refuse AR and NPLB together" in done.stdout
    assert not (world / "typed").exists()


def test_the_password_is_not_in_the_output_or_the_logs(world: Path) -> None:
    done = run(world, "sr-on_ar-off_nplb-on")
    logs = list((world / "local" / "nplb-work" / "switch_log").iterdir())
    assert logs and all(PASSWORD not in log.read_text() for log in logs)
    assert PASSWORD not in done.stdout + done.stderr


@pytest.mark.parametrize("words", [["nplb-on"], ["--only", "Spine1"], ["--only"], ["a", "b"]])
def test_bad_words_say_the_usage(world: Path, words: list[str]) -> None:
    done = run(world, *words)
    assert done.returncode == 2 and "usage: state.py" in done.stderr
