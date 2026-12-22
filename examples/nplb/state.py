#!/usr/bin/env python3
"""Show or set SR, AR and NPLB for the final tests: the NICs of the nodes and the switches Leaf1 to Leaf6.

    examples/nplb/state.py                          show the state now; changes nothing
    examples/nplb/state.py sr-on_ar-off_nplb-on     set that state, read it back, print the crab run line
    examples/nplb/state.py --only Leaf1 STATE       set only that switch and show the whole session

It asks for the switch password the first time and keeps it in <checkout>/local/nplb-work/switch_password
(git-ignored, readable by its owner only); delete that file to be asked again. Only what differs is
changed. AR is the switches' only: the NIC's AR bit stays off in every state, because the NICs refuse it
together with SR and those of node110 and node111 (firmware 40.45) refuse it always. SR and that bit are
set with sr_set.sh and ar_set.sh, NPLB and the switch's AR with the
commands of the lab sheet. Leaf1 goes first; the other switches follow only when Leaf1 reads back right.
It refuses to change anything while a Slurm job runs. A switch that asks a question gets no answer: the
session is closed, which drops what was not committed. NPLB is either general (`mode2 enable`, as in the
lab sheet) or set on every port to a node (`nplb-er mode2 enable`): the ports seen with it are kept in
<checkout>/local/nplb-work/nplb_ports.json, so that it can be turned on again on the same ones. The switch
takes AR with one rail-group only: AR on leaves only the one with the ports to the nodes, AR off
puts back the groups found the first time (kept in the same file). AR and the line `nplb-er mode mode2`
exclude each other on the switch, so AR on removes that line, AR off puts it back, and AR on with NPLB on
is refused here. Every session is saved in
<checkout>/local/nplb-work/switch_log. Exit 0 when the state is the one asked for (or the same
everywhere), 1 otherwise, 2 for bad usage.
Env: NODES and SBATCH_PARTITION (set by lab_setup.sh), SWITCH_USER (default huawei), SWITCH_SSH
(default ssh), SWITCH_WAIT (seconds to wait for a prompt, default 30).
"""

from __future__ import annotations

import getpass
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
WORK = HERE.parents[1] / "local" / "nplb-work"
LOGS = WORK / "switch_log"
PASSWORD = WORK / "switch_password"
PORTS = WORK / "nplb_ports.json"
SWITCHES = {
    "Leaf1": "80.3.149.77",
    "Leaf2": "80.3.149.78",
    "Leaf3": "80.3.149.75",
    "Leaf4": "80.3.149.176",
    "Leaf5": "80.3.149.204",
    "Leaf6": "80.3.149.205",
}
ABOUT = re.compile(r"rail|adaptive|nplb-er|load-balance", re.IGNORECASE)
LOGIN = re.compile(r"<([^<>\n]+)>\s*$")
QUESTION = re.compile(r"\[Y[^\]\n]*N[^\]\n]*\]\s*:?\s*$", re.IGNORECASE)
MATCH_ID = "id 1001 match nplb-er mode2 qos-local-id 13"
SET = {
    ("nplb", "on"): (
        "system-view",
        "undo load-balance ecmp rail-group enable",
        "commit",
        "nplb-er mode mode2",
        "mode2 enable",
        "commit",
        "quit",
        "packet event monitor",
        "packet-loss self-heal",
        MATCH_ID,
        "commit",
        "return",
    ),
    ("nplb", "off"): (
        "system-view",
        "packet event monitor",
        "packet-loss self-heal",
        f"undo {MATCH_ID}",
        "commit",
        "quit",
        "quit",
        "nplb-er mode mode2",
        "undo mode2 enable",
        "commit",
        "quit",
        "undo nplb-er mode mode2",
        "load-balance ecmp rail-group enable",
        "commit",
        "return",
    ),
    ("ar", "on"): (
        "system-view",
        "load-balance adaptive-orchestrator enable",
        "commit",
        "return",
    ),
    ("ar", "off"): (
        "system-view",
        "undo load-balance adaptive-orchestrator enable",
        "commit",
        "return",
    ),
}
RAIL = "load-balance ecmp rail-group enable"
PER_PORT = "nplb-er mode2 enable"
AR = "load-balance adaptive-orchestrator enable"
GROUP = "rail-group "
MODE = "nplb-er mode mode2"
UNDO_MODE = "undo nplb-er mode"
Groups = dict[str, list[str]]


def undo(line: str) -> str:
    """A member is removed without its index."""
    return "undo " + re.sub(r" index \d+$", "", line)


def one_group(groups: Groups) -> list[str]:
    """The lines that leave one rail-group: ToServer, the ports to the nodes, else the largest."""
    keep = max(groups, key=lambda name: (name == f"{GROUP}ToServer", len(groups[name])))
    lines = []
    for name in groups:
        if name != keep:  # the switch deletes only a group without ports
            members = [undo(line) for line in groups[name] if line.startswith("group-member")]
            lines += [name, *members, "quit", "commit"] if members else []
            lines.append(f"undo {name}")
    return ["system-view", *lines, "commit", "return"] if lines else []


def split_groups(groups: Groups, now: Groups) -> list[str]:
    """The lines that bring back `groups`."""
    lines = ["system-view"]
    for name, members in now.items():
        extra = [undo(line) for line in members if line not in groups.get(name, [])]
        lines += [name, *extra, "quit"] if extra else []
    lines.append("commit")
    for name, members in groups.items():
        missing = [line for line in members if line not in now.get(name, [])]
        lines += [name, *missing, "quit"] if missing or name not in now else []
    return [*lines, "commit", "return"]


def commands_for(key: str, value: str, ports: list[str], has_id: bool) -> list[str]:
    """The lines to type; with `ports`, NPLB is set on those only and rail-group is left as it is
    (the general `nplb-er mode mode2` stays, and the switch refuses rail-group next to it)."""
    if key != "nplb" or not ports:
        return list(SET[key, value])
    undo = "" if value == "on" else "undo "
    each = [line for port in ports for line in (f"interface {port}", undo + PER_PORT, "quit")]
    heal = [
        "packet event monitor",
        "packet-loss self-heal",
        undo + MATCH_ID,
        "commit",
        "quit",
        "quit",
    ]
    heal = heal if has_id else []
    if value == "on":
        return ["system-view", *each, "commit", *heal, "return"]
    return ["system-view", *heal, *each, "commit", "return"]


class SwitchError(Exception):
    pass


def session(name: str, commands: list[str], password: str, askpass: str) -> list[str]:
    """Type the commands on the switch one by one; what each one printed. SwitchError when it stops."""
    user = os.environ.get("SWITCH_USER", "huawei")
    argv = [*os.environ.get("SWITCH_SSH", "ssh").split(), "-tt"]
    for option in (
        "StrictHostKeyChecking=no",
        "UserKnownHostsFile=/dev/null",
        "LogLevel=ERROR",
        "ConnectTimeout=10",
        "NumberOfPasswordPrompts=1",
        "PreferredAuthentications=password,keyboard-interactive",
    ):
        argv += ["-o", option]
    env = {**os.environ, "SSH_ASKPASS": askpass, "SSH_ASKPASS_REQUIRE": "force"}
    env |= {"SWITCH_PASSWORD": password, "DISPLAY": os.environ.get("DISPLAY") or ":0"}
    limit = float(os.environ.get("SWITCH_WAIT", "30"))
    LOGS.mkdir(parents=True, exist_ok=True)
    log = LOGS / f"{time.strftime('%Y-%m-%d_%H-%M-%S')}_{name}_{time.monotonic_ns() % 10**6}.txt"
    with log.open("wb") as out:
        # A session of its own has no terminal, so ssh asks SSH_ASKPASS for the password.
        process = subprocess.Popen(
            [*argv, f"{user}@{SWITCHES[name]}"],
            stdin=subprocess.PIPE,
            stdout=out,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,
        )
        assert process.stdin is not None

        def text() -> str:
            return log.read_bytes().decode(errors="replace").replace("\r", "")

        def wait(start: int, what: str, prompt: re.Pattern[str]) -> str:
            """The output from `start` on, once it ends with a prompt."""
            confirm = what.startswith((f"undo {GROUP}", UNDO_MODE))  # only these get a yes
            end = time.monotonic() + limit
            while time.monotonic() < end:
                new = text()[start:]
                if confirm and QUESTION.search(new):
                    confirm = False
                    process.stdin.write(b"y\n")  # type: ignore[union-attr]
                    process.stdin.flush()  # type: ignore[union-attr]
                    time.sleep(2)
                    continue
                if QUESTION.search(new):
                    raise SwitchError(f"{what}: the switch asks: {new.strip().splitlines()[-1]}")
                if prompt.search(new):
                    return new
                if process.poll() is not None:
                    last = (new.strip().splitlines() or ["no output"])[-1]
                    raise SwitchError(f"{what}: ssh ended: {last}")
                time.sleep(0.1)
            raise SwitchError(f"{what}: no prompt after {limit:.0f} s")

        try:
            name = re.escape(LOGIN.search(wait(0, "login", LOGIN))[1])  # type: ignore[index]
            prompt = re.compile(rf"(?:<{name}>|\[[*~]?{name}[^\[\]\n]*\])\s*$")
            answers = []
            for command in ("screen-length 0 temporary", *commands):
                start = len(text())
                process.stdin.write(f"{command}\n".encode())
                process.stdin.flush()
                answers.append(wait(start, command, prompt))
            process.stdin.write(b"quit\n")
            process.stdin.flush()
        except BrokenPipeError as error:
            raise SwitchError("ssh ended") from error
        finally:
            try:
                process.stdin.close()
            except BrokenPipeError:
                pass
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
    return answers[1:]


def parse(config: str, known: dict[str, Any]) -> dict[str, Any]:
    """NPLB, AR and rail-group of one switch; `known` holds its ports with NPLB and is added to."""
    lines, ports, port = set(), [], ""
    blocks: Groups = {}
    block = ""
    for raw in config.splitlines():
        line = raw.strip()
        lines.add(line)
        if not raw.startswith(" "):
            block = line if raw.startswith((GROUP, MODE)) else ""
            if block:
                blocks[block] = []
        elif block:
            blocks[block].append(line)
        if raw.startswith("interface "):
            port = line.split(maxsplit=1)[1]
        elif not raw.startswith(" "):
            port = ""
        elif line == PER_PORT:
            ports.append(port)
    if ports:
        known["ports"] = list(dict.fromkeys([*known.get("ports", []), *ports]))
        known["id"] = known.get("id", False) or MATCH_ID in lines
    mode = blocks.pop(MODE, None)
    groups = blocks
    if known.get("ports") and mode is not None:
        known.setdefault("mode", mode)
    if len(groups) > 1 and AR not in lines:
        known.setdefault("groups", groups)
    changed = ("groups" in known and groups != known["groups"]) or (
        "mode" in known and mode is None
    )
    parts = ["mode2 enable" in lines, MATCH_ID in lines]
    if known.get("ports"):
        parts = [name in ports for name in known["ports"]]
    return {
        "nplb": "on" if all(parts) else "partial" if any(parts) else "off",
        "ar": "on" if AR in lines else "partial" if changed else "off",
        "rail-group": "on" if RAIL in lines else "off",
        "ports": f"{len(ports)} ports" if known.get("ports") else "general",
        "groups": groups,
        "mode": mode,
        "about": Counter(x for x in config.splitlines() if ABOUT.search(x)),
    }


def helper(script: str, *words: str) -> tuple[int, str]:
    done = subprocess.run(
        ["bash", str(HERE / script), *words],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    return done.returncode, done.stdout


def read_nics(hosts: list[str]) -> dict[str, str]:
    """SR and AR of the NICs: on, off, or mixed; the number of ports."""
    found = re.findall(r"SR=(\S+) AR=(\S+)", helper("sr_state.sh", *hosts)[1])
    state = {"ports": str(len(found))}
    for at, name in enumerate(("sr", "ar")):
        values = {pair[at] for pair in found}
        state[name] = {("1",): "on", ("0",): "off"}.get(tuple(values), "mixed")
    return state


class Lab:
    def __init__(self, hosts: list[str], switches: list[str], password: str, askpass: str) -> None:
        self.hosts, self.switches = hosts, switches
        self.login = (password, askpass)
        self.errors: dict[str, str] = {}
        self.known: dict[str, Any] = json.loads(PORTS.read_text()) if PORTS.is_file() else {}

    def switch(self, name: str, commands: list[str]) -> list[str]:
        """The answers; an empty list, and the reason in `errors`, when the session stopped."""
        try:
            return session(name, commands, *self.login)
        except SwitchError as error:
            self.errors[name] = str(error)
            return []

    def read_switches(self, names: list[str]) -> dict[str, dict[str, Any]]:
        commands = ["display current-configuration"]
        with ThreadPoolExecutor(max(1, len(names))) as pool:
            answers = list(pool.map(lambda name: self.switch(name, commands), names))
        unknown: dict[str, Any] = dict.fromkeys(("nplb", "ar", "rail-group", "ports"), "?")
        states = {
            name: parse(answer[0], self.known.setdefault(name, {})) if answer else unknown
            for name, answer in zip(names, answers, strict=True)
        }
        PORTS.write_text(json.dumps(self.known, indent=1))
        return states

    def set_switch(self, name: str, now: dict[str, Any], want: dict[str, str]) -> str:
        """Type the blocks that are needed; the whole session as text."""
        known = self.known.get(name, {})
        ports, has_id = known.get("ports", []), known.get("id", False)
        commands = []
        if now["ar"] == "on" and want["ar"] == "off":
            commands += SET["ar", "off"]
        if now["ar"] != want["ar"] == "off" and known.get("groups"):
            commands += split_groups(known["groups"], now["groups"])
        if now["ar"] != want["ar"] == "off" and "mode" in known and now["mode"] is None:
            commands += ["system-view", MODE, *known["mode"], "commit", "return"]
        if now["nplb"] != want["nplb"]:
            commands += commands_for("nplb", want["nplb"], ports, has_id)
        if now["ar"] != want["ar"] == "on":
            if now["mode"] is not None:  # the short form is for a switch that refuses the long one
                commands += ["system-view", f"undo {MODE}", UNDO_MODE, "commit", "return"]
            commands += one_group(now["groups"]) if now["groups"] else []
            commands += SET["ar", "on"]
        answers = self.switch(name, commands)
        for command, answer in zip(commands, answers, strict=False):
            for line in answer.splitlines():
                if line.strip().startswith("Error") and command != UNDO_MODE:
                    print(f"{name} {command}: {line.strip()}")
        return "".join(answers)


def show(
    nics: dict[str, str] | None, switches: dict[str, dict[str, Any]], errors: dict[str, str]
) -> None:
    if nics is not None:
        print(f"NICs    SR {nics['sr']:<8} AR {nics['ar']:<8} ({nics['ports']} ports)")
    for name, state in switches.items():
        reason = f"  {errors[name]}" if name in errors else ""
        print(
            f"{name:<7} NPLB {state['nplb']:<8}AR {state['ar']:<8} rail-group {state['rail-group']:<4}({state['ports']}){reason}"
        )


def label(nics: dict[str, str], switches: dict[str, dict[str, Any]]) -> str | None:
    """The state name when everything agrees and the NICs have no AR bit; AR is that of the leaves."""
    nplb = {state["nplb"] for state in switches.values()}
    adaptive = {state["ar"] for state in switches.values()}
    values = (nics["sr"], *adaptive, *nplb)
    if nics["ar"] != "off" or len(values) != 3 or not set(values) <= {"on", "off"}:
        return None
    return "sr-{}_ar-{}_nplb-{}".format(*values)


def running_jobs() -> str:
    argv = ["squeue", "-h"]
    if os.environ.get("SBATCH_PARTITION"):
        argv += ["-p", os.environ["SBATCH_PARTITION"]]
    try:
        done = subprocess.run(argv, capture_output=True, text=True, check=False)
    except OSError as error:
        return str(error)
    return done.stdout.strip() or done.stderr.strip()


def run(lab: Lab, want: dict[str, str] | None, only: bool) -> int:
    with ThreadPoolExecutor(1) as pool:  # both take some seconds
        waiting = None if only else pool.submit(read_nics, lab.hosts)
        switches = lab.read_switches(lab.switches)
        nics = None if waiting is None else waiting.result()
    if lab.errors:
        show(nics, switches, lab.errors)
        print("VERDICT: FAIL, a switch could not be read; nothing was changed")
        return 1
    if want is not None:
        if nics is not None:
            # The AR bit first: a NIC refuses SR while it has it.
            for key, script, value in (("ar", "ar_set.sh", "off"), ("sr", "sr_set.sh", want["sr"])):
                if nics[key] != value:
                    print(f"NICs: {key.upper()} {nics[key]} -> {value}", flush=True)
                    code, text = helper(script, "1" if value == "on" else "0", *lab.hosts)
                    if code:
                        print((text.strip().splitlines() or ["no output"])[-1])
        odd = [
            name
            for name in lab.switches
            if any(switches[name][k] != want[k] for k in ("nplb", "ar"))
        ]
        for group in (odd[:1], odd[1:]):  # one switch first, the others when it came out right
            if not group:
                continue
            for name in group:
                changes = [f"{k.upper()} {switches[name][k]} -> {want[k]}" for k in ("nplb", "ar")]
                changes = [text for text in changes if text.split()[1] != text.split()[3]]
                print(f"{name}: {', '.join(changes)}", flush=True)
            with ThreadPoolExecutor(len(group)) as pool:
                states = [switches[name] for name in group]
                texts = list(pool.map(lab.set_switch, group, states, [want] * len(group)))
            if only:
                print(*(f"{n:>4} {line}" for line, n in states[0]["about"].items()), sep="\n")
                print("\n".join(texts))
            failed = dict(lab.errors)
            switches |= lab.read_switches(group)
            lab.errors |= failed
            if any(switches[name][k] != want[k] for name in group for k in ("nplb", "ar")):
                break
        nics = None if nics is None else read_nics(lab.hosts)
    show(nics, switches, lab.errors)
    if nics is None:
        good = want is None or all(
            s[k] == want[k] for s in switches.values() for k in ("nplb", "ar")
        )
        print("VERDICT: " + ("OK" if good else f"FAIL, sessions in {LOGS}"))
        return 0 if good else 1
    state = label(nics, switches)
    wanted = None if want is None else "sr-{sr}_ar-{ar}_nplb-{nplb}".format(**want)
    if state is None or wanted not in (None, state):
        print(f"VERDICT: FAIL, the state is {state or 'mixed'}; sessions in {LOGS}")
        return 1
    print(f"VERDICT: OK, the state is {state}. Its run:")
    print(f"crab run -p nplb_h100_gpu examples/nplb/final/{state}.json")
    return 0


def main(argv: list[str]) -> int:
    if argv[:1] in (["-h"], ["--help"]):
        print((__doc__ or "").strip())
        return 0
    only = argv[:1] == ["--only"]
    words = argv[2:] if only else argv
    switches = argv[1:2] if only else list(SWITCHES)
    match = re.fullmatch(r"sr-(on|off)_ar-(on|off)_nplb-(on|off)", words[0]) if words else None
    if (
        len(words) > 1
        or (words and match is None)
        or not set(switches) <= set(SWITCHES)
        or not switches
    ):
        print("usage: state.py [--only LeafN] [sr-on|off_ar-on|off_nplb-on|off]", file=sys.stderr)
        return 2
    hosts = os.environ.get("NODES", "").split()
    if not hosts and not only:
        print("state: no nodes; run '. examples/nplb/lab_setup.sh' first", file=sys.stderr)
        return 2
    want = dict(zip(("sr", "ar", "nplb"), match.groups(), strict=True)) if match else None
    if want is not None and want["ar"] == want["nplb"] == "on":
        print("state: the switches refuse AR and NPLB together, nothing was changed")
        return 1
    if want is not None and (jobs := running_jobs()):
        print(f"state: a job is running, nothing was changed: {jobs.splitlines()[0].strip()}")
        return 1
    saved = PASSWORD.read_text().strip() if PASSWORD.is_file() else ""
    password = saved or getpass.getpass("switch password: ")
    with tempfile.TemporaryDirectory() as folder:
        askpass = Path(folder) / "askpass"
        askpass.write_text("#!/bin/sh\nprintf '%s\\n' \"$SWITCH_PASSWORD\"\n")
        askpass.chmod(0o700)
        lab = Lab(hosts, switches, password, str(askpass))
        code = run(lab, want, only)
    if not saved and not any("login" in error for error in lab.errors.values()):
        PASSWORD.parent.mkdir(parents=True, exist_ok=True)
        PASSWORD.touch(mode=0o600)
        PASSWORD.write_text(password + "\n")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
