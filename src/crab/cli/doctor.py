"""`crab doctor`: check this installation, one line per check, with the fix for what is wrong.

Read-only: it writes nothing, starts no job and needs no network. Each check imports the CRAB
modules it needs itself, so a missing package or a bad CRAB_* value fails that check's line
instead of the whole command.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import sys
from collections.abc import Callable
from dataclasses import asdict, dataclass
from importlib import metadata
from pathlib import Path
from typing import Any

import crab
from crab.release_line import display_version

# The `schema` of the --json answer: contract.CONTRACT_SCHEMA. Not imported from there, because
# contract resolves CRAB's folder on import, which a relative CRAB_HOME stops. A test keeps the
# two equal.
SCHEMA = 2
DIST = "crab-hpc"
MIN_PYTHON = (3, 10)
NAMED = 3  # how many wrappers, presets or receipts a line names before "and N more"


@dataclass(frozen=True)
class Check:
    id: str
    status: str  # "ok", "warn" or "fail"
    summary: str
    fix: str | None = None


def _named(names: list[str]) -> str:
    more = len(names) - NAMED
    return ", ".join(names[:NAMED]) + (f" and {more} more" if more > 0 else "")


def _count(number: int, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _pip_install() -> str:
    """The command that installs CRAB and the packages it needs into the Python running it."""
    python = shlex.quote(sys.executable)
    try:
        from crab import paths
    except ImportError:  # the missing package is what is being reported
        return (
            f"run `make core` in your CRAB checkout, or `{python} -m pip install --upgrade {DIST}`"
        )
    root = paths.checkout_root()
    if root is None:
        return f"run `{python} -m pip install --upgrade {DIST}`"
    return f"run `{python} -m pip install -e {shlex.quote(str(root))}`"


def _update_command() -> str:
    """The command that fetches the wrappers and the shared presets."""
    from crab import paths

    return "crab update" if paths.is_checkout() else "crab wrappers pull"


# ---- python, packages, install, paths ----------------------------------------------------------


def check_python() -> Check:
    found = ".".join(str(part) for part in sys.version_info[:3])
    if sys.version_info < MIN_PYTHON:
        return Check(
            "python",
            "fail",
            f"Python {found} is too old, CRAB needs 3.10 or newer",
            "install Python 3.10 or newer (on a cluster, often `module load python`), "
            "then install CRAB with it",
        )
    if sys.prefix != sys.base_prefix:
        return Check("python", "ok", f"Python {found} in a virtual environment ({sys.prefix})")
    from crab import paths

    if paths.is_checkout():
        return Check(
            "python",
            "warn",
            f"Python {found} is not running in a virtual environment",
            "run `make` in your CRAB checkout, then `source .venv/bin/activate`",
        )
    return Check("python", "ok", f"Python {found}")


def _release(version: str) -> list[int]:
    """The numeric release of a version: "2.1.0rc1" gives [2, 1, 0]."""
    match = re.match(r"\s*v?(\d+(?:\.\d+)*)", version)
    return [int(part) for part in match.group(1).split(".")] if match else [0]


def _older(found: str, minimum: str) -> bool:
    have, need = _release(found), _release(minimum)
    width = max(len(have), len(need))
    return have + [0] * (width - len(have)) < need + [0] * (width - len(need))


def _requirements() -> list[tuple[str, str | None]]:
    """(name, minimum version or None) for each package CRAB always needs.

    Only `>=` minimums exist in pyproject.toml; optional extras are skipped.

    Raises:
        metadata.PackageNotFoundError: CRAB has no package metadata.
    """
    needed = []
    for line in metadata.requires(DIST) or []:
        spec, _, marker = line.partition(";")
        name = re.match(r"\s*([A-Za-z0-9._-]+)", spec)
        if "extra ==" in marker or name is None:
            continue
        minimum = re.search(r">=\s*(\d+(?:\.\d+)*)", spec)
        needed.append((name.group(1), minimum.group(1) if minimum else None))
    return needed


def check_packages() -> Check:
    try:
        needed = _requirements()
    except metadata.PackageNotFoundError:
        return Check(
            "packages",
            "warn",
            "cannot tell which packages CRAB needs, because it has no package information",
            _pip_install(),
        )
    problems = []
    for name, minimum in needed:
        want = f"needs {minimum} or newer" if minimum else "is needed"
        try:
            found = metadata.version(name)
        except metadata.PackageNotFoundError:
            problems.append(f"{name} ({want}, not installed)")
            continue
        if minimum and _older(found, minimum):
            problems.append(f"{name} ({want}, found {found})")
    if problems:
        return Check(
            "packages", "fail", f"missing or too old: {', '.join(problems)}", _pip_install()
        )
    return Check("packages", "ok", f"{len(needed)} required packages are installed")


def _declared_packages(root: Path) -> set[str]:
    """The `dependencies` of the checkout's pyproject.toml (no tomllib before Python 3.11)."""
    text = (root / "pyproject.toml").read_text()
    block = re.search(r"^dependencies = \[(.*?)^\]", text, re.MULTILINE | re.DOTALL)
    return {re.sub(r"\s", "", line) for line in re.findall(r'"([^"]+)"', block[1] if block else "")}


def check_install() -> Check:
    from crab import paths

    try:
        installed = metadata.version(DIST)
    except metadata.PackageNotFoundError:
        return Check(
            "install",
            "warn",
            f"CRAB {crab.__version__} runs from its source files and is not installed",
            _pip_install(),
        )
    root = paths.checkout_root()
    if installed != crab.__version__ and root is not None:
        # `crab update` moves a checkout without a new install when only the version changed. The
        # packages check above then still reads the right list, unless pyproject.toml changed too.
        listed = {
            re.sub(r"\s", "", line)
            for line in metadata.requires(DIST) or []
            if "extra ==" not in line
        }
        if _declared_packages(root) == listed:
            return Check("install", "ok", f"CRAB {display_version()}")
        return Check(
            "install",
            "warn",
            f"the packages CRAB needs changed since it was installed (as version {installed})",
            _pip_install(),
        )
    if installed != crab.__version__:
        return Check(
            "install",
            "warn",
            f"installed as version {installed}, but the code is version {crab.__version__}",
            _pip_install(),
        )
    return Check("install", "ok", f"CRAB {display_version()}")


def check_paths() -> Check:
    from crab import paths

    try:
        paths.validate_env_paths()
    except ValueError as exc:
        return Check("paths", "fail", str(exc), "set the variable to an absolute path, or unset it")
    return Check(
        "paths", "ok", f"folder settings are valid, CRAB keeps its files in {paths.crab_home()}"
    )


# ---- wrappers, presets, receipts ---------------------------------------------------------------


def check_wrappers() -> Check:
    from crab.cli.wrappers_catalog import gather_wrappers
    from crab.core import wrapper_paths

    data = gather_wrappers()
    wrappers = data["wrappers"]
    if not wrappers:
        searched = ", ".join(data["search_path"])
        fix = wrapper_paths.missing_wrappers_hint()
        if not fix and os.environ.get("CRAB_PATH_WRAPPERS"):
            fix = "set CRAB_PATH_WRAPPERS to a folder that holds wrappers, or unset it"
        elif not fix:
            fix = f"move {data['search_path'][-1]} away, then run `{_update_command()}`"
        return Check("wrappers", "fail", f"no wrappers found (searched {searched})", fix)
    broken = [w["relpath"] for w in wrappers if not w["loadable"]]
    if broken:
        return Check(
            "wrappers",
            "warn",
            f"{len(broken)} of {len(wrappers)} wrappers cannot be loaded: {_named(broken)}",
            "run `crab wrappers list` to see why each one fails",
        )
    folders = ", ".join(dict.fromkeys(w["folder"] for w in wrappers))
    return Check("wrappers", "ok", f"{_count(len(wrappers), 'wrapper')} in {folders}")


def check_presets() -> Check:
    from crab.cli import contract

    info = contract.gather_info()
    if "presets_error" in info:
        return Check(
            "presets",
            "fail",
            info["presets_error"],
            "correct or move what this line names (a preset file or a CRAB_* variable)",
        )
    presets = info["presets"]
    if not presets:
        folders = ", ".join(source["path"] for source in info["presets_sources"])
        if os.environ.get("CRAB_PATH_WRAPPERS"):
            fetch = "set CRAB_PATH_WRAPPERS to a folder that holds presets/, or unset it"
        else:
            fetch = f"run `{_update_command()}` to fetch the shared presets"
        return Check(
            "presets",
            "fail",
            f"no presets found (searched {folders} and {info['presets_overrides']})",
            f"{fetch}, or write your own in {info['presets_overrides']}",
        )
    broken = [p["name"] for p in presets if "error" in p]
    if broken:
        return Check(
            "presets",
            "warn",
            f"{len(broken)} of {len(presets)} presets have an error: {_named(broken)}",
            "run `crab info --json` to read each error, then correct the preset file",
        )
    summary = f"{_count(len(presets), 'preset')} can be read"
    needy = sum(1 for p in presets if p["needs"])
    if needy:
        verb = "needs" if needy == 1 else "need"
        summary += f", {needy} {verb} your values before you can run with them"
    return Check("presets", "ok", summary)


def _from_modules(receipt: dict[str, Any]) -> bool:
    """A bare command whose receipt runs commands first (such as `module load`) before it."""
    hooks = receipt.get("hooks")
    value = str(receipt.get("binary_path") or "")
    return bool(isinstance(hooks, dict) and hooks.get("pre_run")) and os.sep not in value


def _binary_missing(value: str) -> bool:
    """Whether a receipt's `binary_path` names something that is not on this machine.

    It may be a file, a folder, a command name on PATH, or a prefix command plus the binary. An
    empty value is not missing: the wrapper then looks its program up on PATH.
    """
    if not value.strip() or (os.path.isabs(value) and os.path.exists(value)):
        return False
    try:
        words = shlex.split(value)
    except ValueError:
        words = value.split()
    if os.sep not in words[0] and shutil.which(words[0]) is None:
        return True
    # As in a run: a relative path, or one with a `~` left in it, is never usable.
    return any(os.sep in w and not (os.path.isabs(w) and os.path.exists(w)) for w in words)


def check_receipts() -> Check:
    from crab.cli import contract
    from crab.setup.memory import ReceiptError

    try:
        # os.devnull is no folder, so this reads the receipts and loads no wrapper.
        receipts = contract.gather_benchmarks(wrappers_dir=Path(os.devnull))["benchmarks"]
    except ReceiptError as exc:
        return Check(
            "receipts",
            "fail",
            str(exc),
            "correct or delete that file, then register the binary with `crab setup`",
        )
    if not receipts:
        return Check(
            "receipts",
            "warn",
            "no benchmark is set up yet",
            "run `crab setup`, or `crab receipts set <id> --binary <path>`",
        )
    absent = [r for r in receipts if _binary_missing(str(r["binary_path"] or ""))]
    # A command that only a module puts on PATH cannot be looked for from here.
    unchecked = [r for r in absent if _from_modules(r)]
    missing = [f"{r['id']} ({r['binary_path']})" for r in absent if r not in unchecked]
    if missing:
        return Check(
            "receipts",
            "warn",
            f"{len(missing)} of {len(receipts)} receipts point to a program that is not there: "
            f"{_named(missing)}",
            "register it again with `crab setup`, or `crab receipts set <id> --binary <path>`",
        )
    summary = f"{_count(len(receipts), 'receipt')}, no program is missing"
    if unchecked:
        verb = "comes" if len(unchecked) == 1 else "come"
        summary += f" ({len(unchecked)} {verb} from a module and can only be checked in a job)"
    return Check("receipts", "ok", summary)


# ---- scheduler, web ----------------------------------------------------------------------------


def check_scheduler() -> Check:
    missing = [name for name in ("sbatch", "sinfo") if shutil.which(name) is None]
    if missing:
        return Check(
            "scheduler",
            "warn",
            f"{' and '.join(missing)} not found, so Slurm presets cannot run here; "
            "local presets still work",
            "on a Slurm cluster, run this on a login node; without Slurm there is nothing to fix",
        )
    return Check("scheduler", "ok", "the Slurm commands sbatch and sinfo are available")


def check_web() -> Check:
    from crab import paths
    from crab.cli import main

    missing = main._missing_web_packages()
    if missing:
        install = (
            "`pip install -e .[web]` from your CRAB checkout"
            if paths.is_checkout()
            else '`pipx install --force "crab-hpc[web]"`'
        )
        return Check(
            "web",
            "warn",
            f"the web dashboard (`crab web`) cannot start here, not installed: {', '.join(missing)}",
            f"run `crab web` and answer y, or run {install}",
        )
    return Check("web", "ok", "the web dashboard's packages are installed")


# ---- running and printing ----------------------------------------------------------------------

_CHECKS: tuple[tuple[str, Callable[[], Check]], ...] = (
    ("python", check_python),
    ("packages", check_packages),
    ("install", check_install),
    ("paths", check_paths),
    ("wrappers", check_wrappers),
    ("presets", check_presets),
    ("receipts", check_receipts),
    ("scheduler", check_scheduler),
    ("web", check_web),
)


def run_checks() -> list[Check]:
    """Every check, in order. One that raises becomes a `fail` line of its own."""
    checks = []
    # The checks import CRAB modules and the user's wrappers: no __pycache__ may come of that.
    write_bytecode = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        for name, check in _CHECKS:
            try:
                checks.append(check())
            except (Exception, SystemExit) as exc:  # wrapper code may raise anything
                checks.append(
                    Check(
                        name,
                        "fail",
                        f"could not run: {type(exc).__name__}: {exc}",
                        "fix the other FAIL lines first; if there is none, report this line at "
                        "https://github.com/HLC-Lab/CRAB/issues",
                    )
                )
    finally:
        sys.dont_write_bytecode = write_bytecode
    return checks


def _verdict(checks: list[Check]) -> str:
    failed = sum(1 for c in checks if c.status == "fail")
    warned = sum(1 for c in checks if c.status == "warn")
    parts = []
    if failed:
        parts.append(f"{_count(failed, 'check')} failed")
    if warned:
        parts.append(_count(warned, "warning"))
    return ", ".join(parts) or "all checks passed"


def handle_doctor(args: argparse.Namespace) -> None:
    checks = run_checks()
    ok = not any(c.status == "fail" for c in checks)
    if args.json:
        payload = {"schema": SCHEMA, "ok": ok, "checks": [asdict(c) for c in checks]}
        print(json.dumps(payload, indent=2))
    else:
        for c in checks:
            print(f"{c.status.upper():<6}{c.id}: {' '.join(c.summary.splitlines())}")
            if c.fix:
                print(f"      fix: {c.fix}")
        print(f"crab doctor: {_verdict(checks)}")
    if not ok:
        sys.exit(1)


def register(subparsers: Any) -> None:
    parser = subparsers.add_parser(
        "doctor", help="Check this CRAB installation and say how to fix it"
    )
    parser.add_argument(
        "--json", action="store_true", help="Emit machine-readable JSON instead of text."
    )
    parser.set_defaults(func=handle_doctor)
