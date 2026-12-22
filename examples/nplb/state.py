#!/usr/bin/env python3
"""Show or set SR, AR and NPLB for the final tests: the NICs of the nodes and the switches Leaf1 to Leaf6.

    examples/nplb/state.py                          show the state now, also of the spines; changes nothing
    examples/nplb/state.py sr-on_ar-off_nplb-on     set that state, read it back, print the crab run line
    examples/nplb/state.py --only Leaf1 STATE       set only that switch and show the whole session

It asks for the switch password the first time and keeps it in <checkout>/local/nplb-work/switch_password
(git-ignored, readable by its owner only); delete that file to be asked again. Only what differs is
changed: SR and the NIC's AR bit with sr_set.sh and ar_set.sh, NPLB and the switch's AR with the
commands of the lab sheet. Leaf1 goes first; the other switches follow only when Leaf1 reads back right.
It refuses to change anything while a Slurm job runs. A switch that asks a question gets no answer: the
session is closed, which drops what was not committed. NPLB set per port without the general `mode2
enable` shows as `ports`, and is not changed: these commands are for the general setting. Every session is saved in
<checkout>/local/nplb-work/switch_log. Exit 0 when the state is the one asked for (or the same
everywhere), 1 otherwise, 2 for bad usage.
Env: NODES and SBATCH_PARTITION (set by lab_setup.sh), SWITCH_USER (default huawei), SWITCH_SSH
(default ssh), SWITCH_WAIT (seconds to wait for a prompt, default 30).
"""

from __future__ import annotations

import getpass
import os
import re
import subprocess
import sys
import tempfile
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORK = HERE.parents[1] / "local" / "nplb-work"
LOGS = WORK / "switch_log"
PASSWORD = WORK / "switch_password"
SWITCHES = {
    "Leaf1": "80.3.149.77",
    "Leaf2": "80.3.149.78",
    "Leaf3": "80.3.149.75",
    "Leaf4": "80.3.149.176",
    "Leaf5": "80.3.149.204",
    "Leaf6": "80.3.149.205",
    "Spine1": "80.3.149.79",
    "Spine2": "80.3.149.80",
}
LEAVES = [name for name in SWITCHES if name.startswith("Leaf")]
PROMPT = re.compile(r"(?:<[^<>\n]+>|\[[*~]?[^\[\]\n]+\])\s*$")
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
READ = ("mode2", "adaptive-orchestrator", "rail-group")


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

        def wait(start: int, what: str) -> str:
            """The output from `start` on, once it ends with a prompt."""
            end = time.monotonic() + limit
            while time.monotonic() < end:
                new = text()[start:]
                if QUESTION.search(new):
                    raise SwitchError(f"{what}: the switch asks: {new.strip().splitlines()[-1]}")
                if PROMPT.search(new):
                    return new
                if process.poll() is not None:
                    last = (new.strip().splitlines() or ["no output"])[-1]
                    raise SwitchError(f"{what}: ssh ended: {last}")
                time.sleep(0.1)
            raise SwitchError(f"{what}: no prompt after {limit:.0f} s")

        try:
            wait(0, "login")
            answers = []
            for command in ("screen-length 0 temporary", *commands):
                start = len(text())
                process.stdin.write(f"{command}\n".encode())
                process.stdin.flush()
                answers.append(wait(start, command))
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


def parse(answers: list[str]) -> dict[str, str]:
    """NPLB, AR and rail-group of one switch from the answers to the three `include` commands."""
    lines = [
        [line.strip() for line in answer.splitlines()[1:] if not PROMPT.fullmatch(line.strip())]
        for answer in answers
    ]
    parts = ("mode2 enable" in lines[0], any(line.startswith("id 1001 ") for line in lines[0]))
    found = Counter(
        line
        for answer in lines
        for line in answer
        if any(word in line for word in READ) and "include" not in line
    )
    per_port = "nplb-er mode2 enable" in lines[0]
    general = "on" if all(parts) else "partial" if any(parts) else "off"
    adaptive = "load-balance adaptive-orchestrator enable" in lines[1]
    return {
        "nplb": "ports" if per_port and not parts[0] else general,
        "ar": "on" if adaptive else "off",
        "rail-group": "on" if "load-balance ecmp rail-group enable" in lines[2] else "off",
        "lines": "; ".join(f"{count}x {line}" for line, count in sorted(found.items())),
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

    def switch(self, name: str, commands: list[str]) -> list[str]:
        """The answers; an empty list, and the reason in `errors`, when the session stopped."""
        try:
            return session(name, commands, *self.login)
        except SwitchError as error:
            self.errors[name] = str(error)
            return []

    def read_switches(self, names: list[str]) -> dict[str, dict[str, str]]:
        commands = [f"display current-configuration | include {word}" for word in READ]
        with ThreadPoolExecutor(max(1, len(names))) as pool:
            answers = list(pool.map(lambda name: self.switch(name, commands), names))
        unknown = dict.fromkeys(("nplb", "ar", "rail-group", "lines"), "?")
        return {
            name: parse(answer) if answer else unknown
            for name, answer in zip(names, answers, strict=True)
        }

    def set_switch(self, name: str, now: dict[str, str], want: dict[str, str]) -> str:
        """Type the blocks that are needed; the whole session as text."""
        blocks = [key for key in ("nplb", "ar") if now[key] != want[key]]
        commands = [line for key in blocks for line in SET[key, want[key]]]
        answers = self.switch(name, commands)
        for command, answer in zip(commands, answers, strict=False):
            for line in answer.splitlines():
                if line.strip().startswith("Error"):
                    print(f"{name} {command}: {line.strip()}")
        return "".join(answers)


def show(
    nics: dict[str, str] | None, switches: dict[str, dict[str, str]], errors: dict[str, str]
) -> None:
    if nics is not None:
        print(f"NICs    SR {nics['sr']:<8} AR {nics['ar']:<8} ({nics['ports']} ports)")
    for name, state in switches.items():
        reason = f"  {errors[name]}" if name in errors else ""
        print(
            f"{name:<7} NPLB {state['nplb']:<8}AR {state['ar']:<8} rail-group {state['rail-group']}{reason}"
        )


def label(nics: dict[str, str], switches: dict[str, dict[str, str]]) -> str | None:
    """The state name when everything agrees; AR counts as one switch for the NICs and the leaves."""
    nplb = {state["nplb"] for state in switches.values()}
    adaptive = {state["ar"] for state in switches.values()} | {nics["ar"]}
    values = (nics["sr"], *adaptive, *nplb)
    if len(values) != 3 or not set(values) <= {"on", "off"}:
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
    if want is None:  # the lines behind the summary, equal switches together
        for lines in dict.fromkeys(state["lines"] for state in switches.values()):
            names = [name for name, state in switches.items() if state["lines"] == lines]
            print(f"{' '.join(names)}: {lines or 'none of the settings'}")
        switches = {name: state for name, state in switches.items() if name in LEAVES}
    elif any(state["nplb"] == "ports" for state in switches.values()):
        show(nics, switches, lab.errors)
        print(
            "VERDICT: FAIL, NPLB is set per port, which this script cannot change; nothing was changed"
        )
        return 1
    if want is not None:
        if nics is not None:
            for key, script in (("sr", "sr_set.sh"), ("ar", "ar_set.sh")):
                if nics[key] != want[key]:
                    print(f"NICs: {key.upper()} {nics[key]} -> {want[key]}", flush=True)
                    code, text = helper(script, "1" if want[key] == "on" else "0", *lab.hosts)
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
    switches = argv[1:2] if only else LEAVES if words else list(SWITCHES)
    match = re.fullmatch(r"sr-(on|off)_ar-(on|off)_nplb-(on|off)", words[0]) if words else None
    if (
        len(words) > 1
        or (words and match is None)
        or not set(switches) <= set(LEAVES if only else SWITCHES)
        or not switches
    ):
        print("usage: state.py [--only LeafN] [sr-on|off_ar-on|off_nplb-on|off]", file=sys.stderr)
        return 2
    hosts = os.environ.get("NODES", "").split()
    if not hosts and not only:
        print("state: no nodes; run '. examples/nplb/lab_setup.sh' first", file=sys.stderr)
        return 2
    want = dict(zip(("sr", "ar", "nplb"), match.groups(), strict=True)) if match else None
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
