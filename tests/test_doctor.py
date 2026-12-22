"""`crab doctor`: one line per check of an installation, with the fix for what is wrong.

Every test runs on a temporary CRAB root with a fixture wrapper, preset and receipt; the package
metadata, PATH lookups and web packages are replaced, so nothing of the developer's installation
is read.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from importlib import metadata
from pathlib import Path
from typing import Any

import pytest

import crab
from crab import paths
from crab.cli import contract, main
from crab.core import wrapper_paths
from crab.setup import memory

pytestmark = pytest.mark.usefixtures("real_preset_dirs")

SRC = Path(crab.__file__).resolve().parents[1]
IDS = [
    "python",
    "packages",
    "install",
    "paths",
    "wrappers",
    "presets",
    "receipts",
    "scheduler",
    "web",
]
WRAPPER = """from crab.wrappers.base import base


class app(base):
    executable = "true"
"""


@dataclass
class Setup:
    """A healthy temporary installation; a test breaks the part it is about."""

    root: Path
    installed: dict[str, str] = field(default_factory=dict)
    requires: list[str] = field(default_factory=list)
    on_path: set[str] = field(default_factory=set)
    missing_web: list[str] = field(default_factory=list)

    def write(self, relpath: str, text: str | dict[str, Any]) -> Path:
        path = self.root / relpath
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text if isinstance(text, str) else json.dumps(text))
        return path

    def receipt(self, name: str, binary_path: str, **extra: Any) -> Path:
        return self.write(
            f"local/receipts/{name}.json", {"id": name, "binary_path": binary_path, **extra}
        )


@pytest.fixture
def setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Setup:
    root = tmp_path / "root"
    root.mkdir()
    made = Setup(
        root=root,
        installed={"crab-hpc": crab.__version__, "numpy": "2.1.0", "rich": "14.1"},
        requires=["numpy>=2.0.2", "rich>=14.1.0", 'pytest>=8.0.0; extra == "dev"'],
        on_path={"sbatch", "sinfo"},
    )
    made.write("wrappers/suite/ok_app.py", WRAPPER)
    made.write("wrappers/presets/fix.json", {"here": {"scheduler": "local"}})
    binary = made.write("bin/tool", "")
    made.receipt("tool", str(binary))

    for name in [n for n in os.environ if n.startswith("CRAB_")]:
        monkeypatch.delenv(name)
    monkeypatch.setattr(wrapper_paths, "_CRAB_ROOT", str(root))
    monkeypatch.setattr(contract, "_CRAB_ROOT", root)
    monkeypatch.setattr(memory, "ENV_DIR", str(root / "local" / "receipts"))
    monkeypatch.setattr(memory, "LEGACY_ENV_DIR", str(root / "config" / "environments"))
    monkeypatch.setattr(sys, "base_prefix", sys.prefix + "-base")
    monkeypatch.setattr(sys, "dont_write_bytecode", False)

    def version(name: str) -> str:
        if name not in made.installed:
            raise metadata.PackageNotFoundError(name)
        return made.installed[name]

    def requires(name: str) -> list[str]:
        version(name)
        return made.requires

    monkeypatch.setattr(metadata, "version", version)
    monkeypatch.setattr(metadata, "requires", requires)
    monkeypatch.setattr(shutil, "which", lambda n: f"/usr/bin/{n}" if n in made.on_path else None)
    monkeypatch.setattr(main, "_missing_web_packages", lambda: made.missing_web)
    return made


def _run(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], *flags: str
) -> tuple[int, str]:
    """(exit code, stdout) of `crab doctor <flags>` through the real router."""
    monkeypatch.setattr(sys, "argv", ["crab", "doctor", *flags])
    code = 0
    try:
        main.cli_router()
    except SystemExit as exc:
        code = int(exc.code or 0)
    return code, capsys.readouterr().out


def _doctor(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> tuple[int, dict[str, dict[str, Any]]]:
    code, out = _run(monkeypatch, capsys, "--json")
    data = json.loads(out)
    assert [c["id"] for c in data["checks"]] == IDS
    return code, {c["id"]: c for c in data["checks"]}


# --- healthy -----------------------------------------------------------------------------------


def test_a_healthy_setup_passes_every_check(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    code, out = _run(monkeypatch, capsys)
    lines = out.splitlines()
    assert code == 0
    assert [line.split()[:2] for line in lines[:-1]] == [["OK", f"{name}:"] for name in IDS]
    assert lines[-1] == "crab doctor: all checks passed"
    assert f"1 wrapper in {setup.root / 'wrappers'}" in out
    assert "OK    wrappers: " in out
    assert "fix:" not in out


# --- wrappers ----------------------------------------------------------------------------------


@pytest.mark.parametrize(("checkout", "command"), [(True, "crab update"), (False, "wrappers pull")])
def test_no_wrappers_folder_fails_with_the_command_to_clone_them(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    checkout: bool,
    command: str,
) -> None:
    shutil.rmtree(setup.root / "wrappers")
    hint = wrapper_paths.missing_wrappers_hint()
    if not checkout:
        monkeypatch.setattr(wrapper_paths.paths, "is_checkout", lambda: False)
        monkeypatch.setattr(wrapper_paths.paths, "config_dir", lambda: setup.root / "local")
        hint = wrapper_paths.missing_wrappers_hint()
    assert command in hint
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["wrappers"]["status"] == "fail"
    assert "no wrappers" in checks["wrappers"]["summary"]
    assert checks["wrappers"]["fix"] == hint


def test_an_empty_crab_path_wrappers_folder_names_the_variable(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("CRAB_PATH_WRAPPERS", str(setup.root / "nowhere"))
    _, checks = _doctor(monkeypatch, capsys)
    assert checks["wrappers"]["status"] == "fail"
    assert "CRAB_PATH_WRAPPERS" in checks["wrappers"]["fix"]
    assert "CRAB_PATH_WRAPPERS" in checks["presets"]["fix"]


def test_a_wrapper_that_does_not_load_is_named(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    for letter in "abcde":
        setup.write(f"wrappers/suite/bad_{letter}.py", "raise RuntimeError('broken')\n")
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    wrappers = checks["wrappers"]
    assert wrappers["status"] == "warn"
    assert "5 of 6 wrappers cannot be loaded" in wrappers["summary"]
    assert "suite/bad_a.py, suite/bad_b.py, suite/bad_c.py and 2 more" in wrappers["summary"]
    assert "bad_d" not in wrappers["summary"]
    assert "crab wrappers list" in wrappers["fix"]


# --- presets -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("relpath", "body", "message"),
    [
        ("wrappers/presets/two.json", {"here": {"scheduler": "local"}}, "defined twice"),
        ("local/presets.json", {"old": {}}, "removed in CRAB 1.2"),
    ],
)
def test_presets_that_cannot_load_fail_with_the_loader_message(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    relpath: str,
    body: dict[str, Any],
    message: str,
) -> None:
    setup.write(relpath, body)
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["presets"]["status"] == "fail"
    assert message in checks["presets"]["summary"]
    assert checks["presets"]["fix"]


def test_no_presets_at_all_fails(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    shutil.rmtree(setup.root / "wrappers" / "presets")
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["presets"]["status"] == "fail"
    assert "no presets" in checks["presets"]["summary"]
    assert "crab update" in checks["presets"]["fix"]


def test_a_preset_with_an_error_is_named(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.write("wrappers/presets/bad.json", {"wrong": {"scheduler": "nope"}})
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["presets"]["status"] == "warn"
    assert "wrong" in checks["presets"]["summary"]
    assert "crab info --json" in checks["presets"]["fix"]


def test_a_preset_that_needs_your_values_is_not_a_warning(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.write(
        "wrappers/presets/lab.json",
        {"lab": {"scheduler": "slurm", "sbatch": ["--account=<YOUR_ACCOUNT>"]}},
    )
    _, checks = _doctor(monkeypatch, capsys)
    assert checks["presets"]["status"] == "ok"
    assert "2 presets" in checks["presets"]["summary"]
    assert "1 needs your values" in checks["presets"]["summary"]
    assert checks["presets"]["fix"] is None


# --- receipts ----------------------------------------------------------------------------------


def test_a_receipt_that_is_not_json_fails_naming_the_file(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = setup.write("local/receipts/broken.json", "{not json")
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["receipts"]["status"] == "fail"
    assert str(broken) in checks["receipts"]["summary"]
    assert "crab setup" in checks["receipts"]["fix"]


def test_a_missing_binary_warns_with_the_id_and_the_path(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.receipt("gone", "/nowhere/gone")
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["receipts"]["status"] == "warn"
    assert "gone (/nowhere/gone)" in checks["receipts"]["summary"]
    assert "crab setup" in checks["receipts"]["fix"]


def test_no_receipts_warns_to_run_setup(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    shutil.rmtree(setup.root / "local")
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["receipts"]["status"] == "warn"
    assert "no benchmark is set up" in checks["receipts"]["summary"]
    assert "crab setup" in checks["receipts"]["fix"]


def test_folders_commands_and_empty_binary_paths_are_not_called_missing(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    spaced = setup.write("my apps/x", "")
    setup.on_path |= {"numactl", "ws-tool"}
    setup.receipt("folder", str(setup.root / "bin"))
    setup.receipt("spaced", str(spaced))
    setup.receipt("empty", "")
    setup.receipt("command", "ws-tool")
    setup.receipt("prefixed", f"numactl {setup.root / 'bin' / 'tool'}")
    setup.receipt("modules", "gmx_mpi", hooks={"pre_run": ["module load gromacs"]})
    setup.receipt("found", "ws-tool", hooks={"pre_run": ["module load ws"]})
    _, checks = _doctor(monkeypatch, capsys)
    assert checks["receipts"]["status"] == "ok", checks["receipts"]["summary"]
    assert "8 receipts" in checks["receipts"]["summary"]
    assert "1 comes from a module" in checks["receipts"]["summary"]


@pytest.mark.parametrize("value", ["not-there", "bin/x", "numactl /nowhere/x"])
def test_a_command_that_is_not_found_is_missing(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    value: str,
) -> None:
    setup.on_path.add("numactl")
    setup.receipt("odd", value)
    _, checks = _doctor(monkeypatch, capsys)
    assert checks["receipts"]["status"] == "warn"
    assert f"odd ({value})" in checks["receipts"]["summary"]


# --- paths -------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["CRAB_HOME", "CRAB_PATH_WRAPPERS"])
def test_a_relative_folder_variable_fails_paths_and_the_other_checks_still_report(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    name: str,
) -> None:
    monkeypatch.setenv(name, "rel/folder")
    with pytest.raises(ValueError) as refused:
        wrapper_paths.paths.validate_env_paths()
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["paths"]["status"] == "fail"
    assert checks["paths"]["summary"] == str(refused.value)
    assert "absolute" in checks["paths"]["fix"]
    assert checks["web"]["status"] == "ok"
    assert checks["scheduler"]["status"] == "ok"
    for check in checks.values():
        if check["status"] == "fail":
            assert name in check["summary"]
            assert check["fix"]


def test_every_other_command_still_refuses_a_relative_folder_variable(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("CRAB_HOME", "rel/folder")
    monkeypatch.setattr(sys, "argv", ["crab", "info"])
    with pytest.raises(SystemExit) as excinfo:
        main.cli_router()
    assert excinfo.value.code == 2
    assert "CRAB_HOME" in capsys.readouterr().err


def _subprocess_doctor(
    tmp_path: Path, prelude: str, **env: str
) -> subprocess.CompletedProcess[str]:
    """`crab doctor --json` in a fresh interpreter with an empty home, after `prelude`."""
    script = (
        f"import sys\n{prelude}\nsys.argv = ['crab', 'doctor', '--json']\n"
        "from crab.cli.main import cli_router\ncli_router()\n"
    )
    clean = {name: value for name, value in os.environ.items() if not name.startswith("CRAB_")}
    clean.update(
        HOME=str(tmp_path / "home"),
        XDG_CONFIG_HOME=str(tmp_path / "config"),
        XDG_DATA_HOME=str(tmp_path / "data"),
        PYTHONPATH=str(SRC),
        PYTHONDONTWRITEBYTECODE="1",
        **env,
    )
    return subprocess.run(
        [sys.executable, "-c", script], cwd=tmp_path, env=clean, capture_output=True, text=True
    )


def test_an_installed_crab_with_a_relative_crab_home_still_answers(tmp_path: Path) -> None:
    done = _subprocess_doctor(
        tmp_path,
        "from crab import paths\npaths._checkout_root_of = lambda file: None",
        CRAB_HOME="rel/home",
    )
    assert "Traceback" not in done.stderr
    assert done.returncode == 1
    checks = {c["id"]: c for c in json.loads(done.stdout)["checks"]}
    assert list(checks) == IDS
    assert checks["paths"]["status"] == "fail"
    assert "CRAB_HOME='rel/home' is a relative path" in checks["paths"]["summary"]
    for name in ("wrappers", "presets", "receipts"):
        assert checks[name]["status"] == "fail"
        assert checks[name]["summary"].startswith("could not run: ")
        assert "CRAB_HOME" in checks[name]["summary"]


def test_a_missing_package_is_a_line_not_an_import_error(tmp_path: Path) -> None:
    done = _subprocess_doctor(tmp_path, "sys.modules['platformdirs'] = None")
    assert "Traceback" not in done.stderr
    assert done.returncode == 1
    checks = {c["id"]: c for c in json.loads(done.stdout)["checks"]}
    assert list(checks) == IDS
    assert checks["paths"]["status"] == "fail"
    assert "platformdirs" in checks["paths"]["summary"]


# --- packages and install ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("installed", "found"), [(None, "not installed"), ("1.26.4", "found 1.26.4")]
)
def test_a_missing_or_old_package_fails_with_both_versions(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    installed: str | None,
    found: str,
) -> None:
    del setup.installed["numpy"]
    if installed is not None:
        setup.installed["numpy"] = installed
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 1
    assert checks["packages"]["status"] == "fail"
    summary = checks["packages"]["summary"]
    assert "numpy (needs 2.0.2 or newer, " + found + ")" in summary
    assert "rich" not in summary
    assert "pytest" not in summary
    assert "pip install" in checks["packages"]["fix"]


PYPROJECT = """[project]
name = "crab-hpc"
dependencies = [
    "numpy>=2.0.2",
    "rich>=14.1.0"{more}
]

[project.optional-dependencies]
dev = [
    "pytest>=8.0.0"
]
"""


@pytest.mark.parametrize(("more", "status"), [("", "ok"), (',\n    "scipy>=1.13.1"', "warn")])
def test_a_checkout_updated_without_a_new_install_warns_only_when_the_package_list_changed(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    more: str,
    status: str,
) -> None:
    """`crab update` installs again only when pyproject.toml changed, so an older installed version
    alone is the normal state of an updated checkout."""
    setup.installed["crab-hpc"] = "1.0.0"
    setup.write("pyproject.toml", PYPROJECT.format(more=more))
    monkeypatch.setattr(paths, "checkout_root", lambda: setup.root)
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["install"]["status"] == status
    if status == "warn":
        assert "version 1.0.0" in checks["install"]["summary"]
        assert "pip install -e" in checks["install"]["fix"]


def test_a_pip_install_of_another_version_than_the_code_warns(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.installed["crab-hpc"] = "1.0.0"
    monkeypatch.setattr(paths, "checkout_root", lambda: None)
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["install"]["status"] == "warn"
    assert "1.0.0" in checks["install"]["summary"]
    assert crab.__version__ in checks["install"]["summary"]
    assert "pip install --upgrade crab-hpc" in checks["install"]["fix"]


def test_no_package_metadata_warns_on_install(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    del setup.installed["crab-hpc"]
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["install"]["status"] == "warn"
    assert "pip install -e" in checks["install"]["fix"]
    assert checks["packages"]["status"] == "warn"


# --- python, scheduler, web --------------------------------------------------------------------


def test_a_checkout_outside_a_virtual_environment_warns(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(sys, "base_prefix", sys.prefix)
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["python"]["status"] == "warn"
    assert "virtual environment" in checks["python"]["summary"]
    assert "make" in checks["python"]["fix"]


def test_no_slurm_commands_warns_that_local_presets_still_work(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.on_path.clear()
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["scheduler"]["status"] == "warn"
    assert "sbatch and sinfo not found" in checks["scheduler"]["summary"]
    assert "local presets still work" in checks["scheduler"]["summary"]
    assert checks["scheduler"]["fix"]


def test_missing_web_packages_warn_with_the_fix_crab_web_prints(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.missing_web = ["asyncssh"]
    code, checks = _doctor(monkeypatch, capsys)
    assert code == 0
    assert checks["web"]["status"] == "warn"
    assert "asyncssh" in checks["web"]["summary"]
    assert "crab web" in checks["web"]["fix"]
    assert "pip install -e .[web]" in checks["web"]["fix"]


# --- robustness and output ---------------------------------------------------------------------


def test_a_check_that_raises_is_a_fail_line_and_the_others_still_print(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom() -> list[str]:
        raise RuntimeError("boom")

    monkeypatch.setattr(main, "_missing_web_packages", boom)
    setup.on_path.clear()
    code, out = _run(monkeypatch, capsys)
    assert code == 1
    assert "FAIL  web: could not run: RuntimeError: boom" in out
    assert "WARN  scheduler: " in out
    assert "\n      fix: " in out
    assert out.splitlines()[-1] == "crab doctor: 1 check failed, 1 warning"


def test_the_last_line_counts_failures_and_warnings(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.on_path.clear()
    setup.missing_web = ["uvicorn"]
    assert _run(monkeypatch, capsys)[1].splitlines()[-1] == "crab doctor: 2 warnings"
    setup.installed.pop("numpy")
    shutil.rmtree(setup.root / "wrappers" / "suite")
    assert (
        _run(monkeypatch, capsys)[1].splitlines()[-1] == "crab doctor: 2 checks failed, 2 warnings"
    )


@pytest.mark.parametrize("broken", [False, True])
def test_json_has_the_schema_the_verdict_and_one_entry_per_check(
    setup: Setup,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    broken: bool,
) -> None:
    if broken:
        setup.installed.pop("numpy")
    code, out = _run(monkeypatch, capsys, "--json")
    data = json.loads(out)
    assert code == (1 if broken else 0)
    assert set(data) == {"schema", "ok", "checks"}
    assert data["schema"] == contract.CONTRACT_SCHEMA
    assert data["ok"] is (not broken)
    for check in data["checks"]:
        assert set(check) == {"id", "status", "summary", "fix"}
        assert check["status"] in ("ok", "warn", "fail")
        assert (check["fix"] is None) == (check["status"] == "ok")


def _snapshot(root: Path) -> dict[str, int]:
    return {str(p.relative_to(root)): p.stat().st_mtime_ns for p in [root, *root.rglob("*")]}


def test_doctor_writes_nothing(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    setup.write("wrappers/suite/_helper.py", "VALUE = 1\n")
    setup.write(
        "wrappers/suite/helped_app.py",
        "import os\nimport sys\nsys.path.append(os.path.dirname(__file__))\n"
        "from _helper import VALUE\n" + WRAPPER,
    )
    before = _snapshot(setup.root)
    code, _ = _run(monkeypatch, capsys)
    assert code == 0
    assert _snapshot(setup.root) == before
    assert sys.dont_write_bytecode is False
