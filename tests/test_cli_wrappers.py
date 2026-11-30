"""`crab wrappers list|test|new`: see which wrappers exist and whether their binary is found,
run every sample case through the real parser, and scaffold a new wrapper that passes its own
sample test out of the box."""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest

import crab.core.wrapper_paths as wp
import crab.setup.memory as mem
from crab.cli.contract import CONTRACT_SCHEMA

GOOD = """from crab.wrappers.base import base


class app(base):
    executable = "{exe}"
    metadata = [{{"name": "t", "unit": "s", "conv": True}}]

    def read_data(self):
        return [{{"t": float(x)}} for x in self.stdout.split()]
"""


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(wp, "_CRAB_ROOT", str(tmp_path))
    monkeypatch.delenv("CRAB_PATH_WRAPPERS", raising=False)
    monkeypatch.setattr(mem, "ENV_DIR", str(tmp_path / "local" / "receipts"))
    monkeypatch.setattr(mem, "LEGACY_ENV_DIR", str(tmp_path / "legacy"))
    bindir = tmp_path / "bin"
    bindir.mkdir()
    exe = bindir / "onpath"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}/usr/bin:/bin")
    return tmp_path


def _wrapper(root: Path, rel: str, exe: str = "onpath", folder: str = "wrappers") -> Path:
    path = root / folder / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(GOOD.format(exe=exe))
    return path


def _sample(app_dir: Path, case: str, wrapper: str, stdout: str, expected: list) -> None:
    d = app_dir / "samples" / case
    d.mkdir(parents=True)
    (d / "case.json").write_text(json.dumps({"wrapper": wrapper}))
    (d / "stdout.txt").write_text(stdout)
    (d / "expected.json").write_text(json.dumps(expected))


def _crab(monkeypatch, capsys, *args: str) -> tuple[int, str, str]:
    from crab.cli.main import cli_router

    monkeypatch.setattr(sys, "argv", ["crab", *args])
    try:
        cli_router()
        code = 0
    except SystemExit as exc:
        code = int(exc.code or 0)
    out = capsys.readouterr()
    return code, out.out, out.err


# ---- list ----------------------------------------------------------------------------------


def test_list_reports_where_each_binary_comes_from(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/found.py", exe="onpath")
    _wrapper(root, "app/nothing.py", exe="not_installed")
    _wrapper(root, "mine/draft.py", folder="local/wrappers")
    broken = root / "wrappers" / "app" / "broken.py"
    broken.write_text("raise ImportError('boom')\n")

    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "list", "--json")
    assert code == 0
    data = json.loads(out)
    by_rel = {w["relpath"]: w for w in data["wrappers"]}
    assert by_rel["app/found.py"]["binary"]["status"] == "path"
    assert by_rel["app/found.py"]["binary"]["path"] == str(root / "bin" / "onpath")
    assert by_rel["app/nothing.py"]["binary"]["status"] == "missing"
    assert by_rel["mine/draft.py"]["folder"] == str(root / "local" / "wrappers")
    assert by_rel["app/broken.py"]["loadable"] is False
    assert "boom" in by_rel["app/broken.py"]["error"]
    assert data["search_path"][0] == str(root / "local" / "wrappers")


def test_list_sees_a_receipt(root, monkeypatch, capsys) -> None:
    path = _wrapper(root, "app/r.py", exe="not_installed")
    path.write_text(
        path.read_text().replace(
            'executable = "not_installed"', 'executable = "not_installed"\n    benchmark_id = "rb"'
        )
    )
    binary = root / "opt" / "rb"
    binary.parent.mkdir()
    binary.write_text("#!/bin/sh\n")
    _crab(monkeypatch, capsys, "receipts", "set", "rb", "--binary", str(binary), "--allow-missing")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "list", "--json")
    entry = {w["relpath"]: w for w in json.loads(out)["wrappers"]}["app/r.py"]
    assert entry["binary"] == {"status": "receipt", "path": str(binary)}


CHATTY = """from crab.wrappers.base import base

print("HELLO FROM IMPORT")


class app(base):
    executable = "onpath"
    metadata = [{"name": "t", "unit": "s", "conv": True}]

    def __init__(self, id_num, collect_flag, args):
        super().__init__(id_num, collect_flag, args)
        print("HELLO FROM INIT")

    def read_data(self):
        return []
"""


def _chatty(root: Path, rel: str) -> Path:
    path = root / "wrappers" / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(CHATTY)
    return path


def test_list_json_stays_clean_when_a_wrapper_prints(root, monkeypatch, capsys) -> None:
    _chatty(root, "app/chatty.py")
    _wrapper(root, "app/quiet.py")

    code, out, err = _crab(monkeypatch, capsys, "wrappers", "list", "--json")
    assert code == 0
    by_rel = {w["relpath"]: w for w in json.loads(out)["wrappers"]}
    assert by_rel["app/chatty.py"]["loadable"] is True
    assert by_rel["app/quiet.py"]["loadable"] is True
    assert "HELLO FROM IMPORT" in err and "HELLO FROM INIT" in err


def test_show_json_stays_clean_when_a_wrapper_prints(root, monkeypatch, capsys) -> None:
    _chatty(root, "app/chatty.py")

    code, out, err = _crab(monkeypatch, capsys, "wrappers", "show", "app/chatty.py", "--json")
    assert code == 0
    assert json.loads(out)["loadable"] is True
    assert "HELLO FROM IMPORT" in err and "HELLO FROM INIT" in err


def test_list_json_stays_clean_when_a_wrapper_prints_then_fails(root, monkeypatch, capsys) -> None:
    broken = root / "wrappers" / "app" / "broken.py"
    broken.parent.mkdir(parents=True)
    broken.write_text('print("HELLO BEFORE FAILING")\nraise ImportError("boom")\n')

    code, out, err = _crab(monkeypatch, capsys, "wrappers", "list", "--json")
    assert code == 0
    entry = {w["relpath"]: w for w in json.loads(out)["wrappers"]}["app/broken.py"]
    assert entry["loadable"] is False
    assert "HELLO BEFORE FAILING" in err


# ---- test ----------------------------------------------------------------------------------


def test_samples_pass_and_fail(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _sample(root / "wrappers" / "app", "good", "w.py", "1.5 2.5", [{"t": 1.5}, {"t": 2.5}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 0 and "PASS  app/good" in out

    _sample(root / "wrappers" / "app", "bad", "w.py", "1.5", [{"t": 9.0}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "app")
    assert code == 1
    assert "FAIL  app/bad" in out and "9.0" in out


def test_strict_needs_a_sample_per_wrapper_unless_listed_unverified(
    root, monkeypatch, capsys
) -> None:
    _wrapper(root, "app/w.py")
    _wrapper(root, "app/old.py")
    _sample(root / "wrappers" / "app", "good", "w.py", "1.0", [{"t": 1.0}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--strict")
    assert code == 1 and "NO SAMPLE  app/old.py" in out

    (root / "wrappers" / "unverified.txt").write_text("# no real output yet\napp/old.py\n")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--strict")
    assert code == 0 and "UNVERIFIED  app/old.py" in out


def _error_sample(app_dir: Path, case: str, wrapper: str, stdout: str, expected: str) -> Path:
    d = app_dir / "samples" / case
    d.mkdir(parents=True)
    (d / "case.json").write_text(json.dumps({"wrapper": wrapper}))
    (d / "stdout.txt").write_text(stdout)
    (d / "expected_error.txt").write_text(expected)
    return d


def test_a_sample_can_expect_a_parse_error(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _error_sample(root / "wrappers" / "app", "trunc", "w.py", "oops", "could not convert\n")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--strict")
    assert code == 0 and "PASS  app/trunc" in out


def test_an_expected_error_that_is_not_raised_fails(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _error_sample(root / "wrappers" / "app", "trunc", "w.py", "1.5", "could not convert")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 1
    assert "FAIL  app/trunc" in out and "no parse error" in out and "1.5" in out


def test_an_expected_error_with_another_message_fails(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _error_sample(root / "wrappers" / "app", "trunc", "w.py", "oops", "no rows")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 1
    assert "FAIL  app/trunc" in out and "'no rows'" in out and "could not convert" in out


def test_an_expected_error_needs_a_parse_error_not_another_exception(
    root, monkeypatch, capsys
) -> None:
    path = _wrapper(root, "app/w.py")
    path.write_text(GOOD.format(exe="onpath") + "\nraise RuntimeError('cannot load')\n")
    _error_sample(root / "wrappers" / "app", "trunc", "w.py", "oops", "cannot load")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 1
    assert "app/trunc" in out and "PASS" not in out and "RuntimeError" in out


@pytest.mark.parametrize("both", [True, False])
def test_a_case_needs_exactly_one_expectation(root, monkeypatch, capsys, both) -> None:
    _wrapper(root, "app/w.py")
    d = _error_sample(root / "wrappers" / "app", "odd", "w.py", "oops", "could not convert")
    if both:
        (d / "expected.json").write_text("[]")
    else:
        (d / "expected_error.txt").unlink()
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 1
    assert "ERROR  app/odd" in out and "expected.json" in out and "expected_error.txt" in out


def _snapshot(folder: Path) -> dict[str, bytes]:
    return {str(p.relative_to(folder)): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def test_a_case_folder_is_unchanged_by_a_wrapper_that_writes_into_run_dir(
    root, monkeypatch, capsys
) -> None:
    """Wrappers may keep a copy of their output in run_dir (QE writes pw.out); a test run must
    not leave it in the sample folder."""
    path = _wrapper(root, "app/w.py")
    path.write_text(
        GOOD.format(exe="onpath").replace(
            "    def read_data(self):\n",
            "    def read_data(self):\n"
            "        import os\n"
            "        with open(os.path.join(self.run_dir, 'app.out'), 'w') as f:\n"
            "            f.write(self.stdout)\n",
        )
    )
    _sample(root / "wrappers" / "app", "good", "w.py", "1.5", [{"t": 1.5}])
    case_dir = root / "wrappers" / "app" / "samples" / "good"
    before = _snapshot(case_dir)
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 0 and "PASS  app/good" in out
    assert _snapshot(case_dir) == before


def test_a_wrapper_reads_the_cases_extra_files_from_run_dir(root, monkeypatch, capsys) -> None:
    path = _wrapper(root, "app/w.py")
    path.write_text(
        GOOD.format(exe="onpath").replace(
            "for x in self.stdout.split()",
            "for x in open(self.run_dir + '/sub/result.txt').read().split()",
        )
    )
    _sample(root / "wrappers" / "app", "good", "w.py", "", [{"t": 4.0}])
    sub = root / "wrappers" / "app" / "samples" / "good" / "sub"
    sub.mkdir()
    (sub / "result.txt").write_text("4.0\n")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 0 and "PASS  app/good" in out


def test_test_json_lists_rows_and_exits_zero_with_a_failed_count(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _sample(root / "wrappers" / "app", "good", "w.py", "1.5", [{"t": 1.5}])
    _sample(root / "wrappers" / "app", "bad", "w.py", "1.5", [{"t": 9.0}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--json")
    assert code == 0
    data = json.loads(out)
    assert data["schema"] == CONTRACT_SCHEMA
    assert data["failed"] == 1
    rows = {r["label"]: r for r in data["results"]}
    assert rows["app/good"] == {
        "status": "PASS",
        "label": "app/good",
        "detail": "",
        "wrapper": "app/w.py",
    }
    assert rows["app/bad"]["status"] == "FAIL" and "9.0" in rows["app/bad"]["detail"]
    assert rows["app/bad"]["wrapper"] == "app/w.py"


def test_test_json_stays_clean_when_a_wrapper_prints(root, monkeypatch, capsys) -> None:
    _chatty(root, "app/chatty.py")
    _sample(root / "wrappers" / "app", "good", "chatty.py", "1.5", [])

    code, out, err = _crab(monkeypatch, capsys, "wrappers", "test", "--json")
    assert code == 0
    assert json.loads(out)["schema"] == CONTRACT_SCHEMA
    assert "HELLO FROM IMPORT" in err


def test_test_json_names_the_wrapper_of_a_strict_row_and_of_an_unreadable_case(
    root, monkeypatch, capsys
) -> None:
    _wrapper(root, "app/w.py")
    _wrapper(root, "app/old.py")
    _sample(root / "wrappers" / "app", "good", "w.py", "1.0", [{"t": 1.0}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--strict", "--json")
    assert code == 0
    rows = {r["label"]: r for r in json.loads(out)["results"]}
    assert rows["app/old.py"]["status"] == "NO SAMPLE"
    assert rows["app/old.py"]["wrapper"] == "app/old.py"

    (root / "wrappers" / "app" / "samples" / "good" / "case.json").write_text("{")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "--json")
    data = json.loads(out)
    assert code == 0 and data["failed"] == 1
    assert data["results"][0]["status"] == "ERROR" and data["results"][0]["wrapper"] == ""


def test_test_json_with_an_unknown_app_still_fails_with_exit_two(root, monkeypatch, capsys) -> None:
    code, _, err = _crab(monkeypatch, capsys, "wrappers", "test", "nope", "--json")
    assert code == 2 and "no app folder named nope" in err


def test_test_without_json_keeps_its_exit_one_and_text(root, monkeypatch, capsys) -> None:
    _wrapper(root, "app/w.py")
    _sample(root / "wrappers" / "app", "bad", "w.py", "1.5", [{"t": 9.0}])
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test")
    assert code == 1 and out.splitlines()[-1] == "0 ok, 1 failed"


# ---- new -----------------------------------------------------------------------------------


def test_a_scaffolded_wrapper_passes_its_own_sample(root, monkeypatch, capsys) -> None:
    code, out, err = _crab(monkeypatch, capsys, "wrappers", "new", "myapp")
    assert code == 0, err
    made = root / "wrappers" / "myapp"
    assert (made / "myapp.py").exists() and (made / "README.md").exists()
    assert (made / "samples" / "example" / "case.json").exists()

    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "test", "myapp", "--strict")
    assert code == 0 and "PASS  myapp/example" in out


def test_new_can_target_the_local_folder_and_refuses_to_overwrite(
    root, monkeypatch, capsys
) -> None:
    code, _, _ = _crab(monkeypatch, capsys, "wrappers", "new", "draft", "--local")
    assert code == 0
    assert (root / "local" / "wrappers" / "draft" / "draft.py").exists()
    code, _, err = _crab(monkeypatch, capsys, "wrappers", "new", "draft", "--local")
    assert code == 2 and "already exists" in err


def test_list_sees_crab_root_like_a_run_does(root, monkeypatch, capsys) -> None:
    """Runs always have CRAB_ROOT (the engine sets it), so wrappers that
    build paths from it must not show up as broken in the listing."""
    monkeypatch.delenv("CRAB_ROOT", raising=False)
    path = root / "wrappers" / "old" / "envpath.py"
    path.parent.mkdir(parents=True)
    path.write_text(
        "import os\n"
        "from crab.wrappers.base import base\n\n"
        "class app(base):\n"
        "    def get_binary_path(self):\n"
        "        return os.environ['CRAB_ROOT'] + '/bin/x'\n"
    )
    (root / "bin" / "x").write_text("#!/bin/sh\n")
    code, out, _ = _crab(monkeypatch, capsys, "wrappers", "list", "--json")
    entry = {w["relpath"]: w for w in json.loads(out)["wrappers"]}["old/envpath.py"]
    assert entry["binary"] == {"status": "receipt", "path": f"{root}/bin/x"}
