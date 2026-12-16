"""`PUT /api/wrappers/local/source`: save an edit to a wrapper in `local/wrappers`, safely.

Only the first search folder (the untracked `local/wrappers`) is ever written. The search path is
two tmp folders, never the repo's. `GET .../source` also returns the `sha256` of the text it
returned, which the editor sends back so a stale edit is refused."""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import NamedTuple

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from conftest import auth_client  # noqa: E402
from crab.cli.contract import CONTRACT_SCHEMA  # noqa: E402
from crab.cli.wrappers_show import SOURCE_CAP  # noqa: E402
from crab.web.connections.transport import CmdResult, Transport  # noqa: E402
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402

_OLD = "def parse(text):\n    return {}\n"
_NEW = "def parse(text):\n    return {'rows': 1}\n"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class Env(NamedTuple):
    client: object
    local: Path
    shipped: Path
    wrapper: Path  # local/wrappers/foo/foo.py, holding _OLD


class FileFake(Transport):
    """The `local` target's `crab wrappers show --source`, answered from the file on disk."""

    def __init__(self, wrapper: Path) -> None:
        self._wrapper = wrapper

    @property
    def alive(self) -> bool:
        return True

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        text = self._wrapper.read_text(encoding="utf-8")
        answer = {
            "schema": CONTRACT_SCHEMA,
            "relpath": "foo/foo.py",
            "code": {"text": text, "truncated": False},
        }
        return CmdResult(0, json.dumps(answer), "")

    async def close(self) -> None:
        pass


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Env]:
    local = tmp_path / "local" / "wrappers"
    shipped = tmp_path / "wrappers"
    (local / "foo").mkdir(parents=True)
    (shipped / "bar").mkdir(parents=True)
    wrapper = local / "foo" / "foo.py"
    wrapper.write_text(_OLD, encoding="utf-8")
    (shipped / "bar" / "bar.py").write_text(_OLD, encoding="utf-8")
    monkeypatch.setattr(
        "crab.web.api.wrappers.wrapper_search_path", lambda: [str(local), str(shipped)]
    )
    monkeypatch.setattr("crab.web.api.wrappers._local_transport", lambda: FileFake(wrapper))
    app = create_app(Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data"))
    with auth_client(app) as client:
        yield Env(client, local, shipped, wrapper)


def _put(env: Env, relpath: str = "foo/foo.py", text: str = _NEW, sha: str | None = None):
    body = {"relpath": relpath, "text": text, "sha": _sha(_OLD) if sha is None else sha}
    return env.client.put("/api/wrappers/local/source", json=body)  # type: ignore[attr-defined]


def _files(folder: Path) -> list[str]:
    return sorted(str(p.relative_to(folder)) for p in folder.rglob("*") if p.is_file())


def test_get_source_of_the_local_target_carries_the_sha256_of_its_text(env: Env) -> None:
    resp = env.client.get(  # type: ignore[attr-defined]
        "/api/wrappers/local/source", params={"relpath": "foo/foo.py"}
    )
    assert resp.status_code == 200
    assert resp.json()["code"]["text"] == _OLD
    assert resp.json()["sha256"] == _sha(_OLD)


def test_saving_with_the_loaded_sha_replaces_the_file_and_returns_the_new_sha(env: Env) -> None:
    resp = _put(env)
    assert resp.status_code == 200
    assert resp.json() == {"relpath": "foo/foo.py", "sha256": _sha(_NEW)}
    assert env.wrapper.read_bytes() == _NEW.encode()


def test_saving_keeps_the_file_mode_and_line_endings(env: Env) -> None:
    env.wrapper.chmod(0o750)
    text = "x = 1\r\ny = 2\r\n"
    assert _put(env, text=text).status_code == 200
    assert env.wrapper.read_bytes() == text.encode()
    assert env.wrapper.stat().st_mode & 0o777 == 0o750


def test_a_stale_sha_is_a_conflict_and_the_file_is_unchanged(env: Env) -> None:
    resp = _put(env, sha=_sha("something else\n"))
    assert resp.status_code == 409
    assert resp.json()["code"] == "conflict"
    assert env.wrapper.read_text() == _OLD


def test_a_syntax_error_is_refused_with_its_line_number(env: Env) -> None:
    resp = _put(env, text="x = 1\ndef (\n")
    assert resp.status_code == 422
    assert resp.json()["code"] == "input_error"
    assert "line 2" in resp.json()["message"]
    assert env.wrapper.read_text() == _OLD


def test_a_shipped_wrapper_is_refused_and_not_written(env: Env) -> None:
    shipped_file = env.shipped / "bar" / "bar.py"
    resp = _put(env, relpath="bar/bar.py")
    assert resp.status_code == 422
    assert "local/wrappers" in resp.json()["message"]
    assert shipped_file.read_text() == _OLD
    assert not (env.local / "bar").exists()


def test_a_cluster_target_has_no_save_route(env: Env) -> None:
    resp = env.client.put(  # type: ignore[attr-defined]
        "/api/wrappers/somecluster/source",
        json={"relpath": "foo/foo.py", "text": _NEW, "sha": _sha(_OLD)},
    )
    assert resp.status_code == 405
    assert env.wrapper.read_text() == _OLD


@pytest.mark.parametrize("relpath", ["../x.py", "/etc/x.py", "foo/../../x.py", "", "-x.py"])
def test_a_path_that_leaves_the_folder_is_refused(env: Env, relpath: str) -> None:
    before = _files(env.local.parent.parent)
    resp = _put(env, relpath=relpath)
    assert resp.status_code == 422
    assert resp.json()["code"] == "input_error"
    assert _files(env.local.parent.parent) == before


def test_a_file_that_is_not_python_is_refused(env: Env) -> None:
    readme = env.local / "foo" / "README.md"
    readme.write_text("notes\n")
    resp = _put(env, relpath="foo/README.md", text="changed\n", sha=_sha("notes\n"))
    assert resp.status_code == 422
    assert ".py" in resp.json()["message"]
    assert readme.read_text() == "notes\n"


def test_a_text_above_the_source_cap_is_refused(env: Env) -> None:
    big = "x = 1\n" * (SOURCE_CAP // 6 + 1)
    assert len(big.encode()) > SOURCE_CAP
    resp = _put(env, text=big)
    assert resp.status_code == 422
    assert "too big" in resp.json()["message"]
    assert env.wrapper.read_text() == _OLD


def test_a_missing_file_is_not_found_and_never_created(env: Env) -> None:
    resp = _put(env, relpath="foo/new.py")
    assert resp.status_code == 404
    assert resp.json()["code"] == "not_found"
    assert not (env.local / "foo" / "new.py").exists()
    assert _files(env.local) == ["foo/foo.py"]


def test_a_failed_replace_leaves_the_original_and_no_temp_file(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(*_args: object, **_kwargs: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", boom)
    resp = _put(env)
    assert resp.status_code >= 400
    assert env.wrapper.read_text() == _OLD
    assert _files(env.local) == ["foo/foo.py"]


def test_a_symlink_to_a_file_outside_local_wrappers_is_refused(env: Env, tmp_path: Path) -> None:
    outside = tmp_path / "elsewhere.py"
    outside.write_text(_OLD)
    link = env.local / "foo" / "link.py"
    link.symlink_to(outside)
    resp = _put(env, relpath="foo/link.py")
    assert resp.status_code == 422
    assert "outside" in resp.json()["message"]
    assert outside.read_text() == _OLD
    assert link.is_symlink()


def test_a_symlinked_folder_to_the_outside_is_refused(env: Env, tmp_path: Path) -> None:
    outside = tmp_path / "other"
    outside.mkdir()
    (outside / "o.py").write_text(_OLD)
    (env.local / "ext").symlink_to(outside, target_is_directory=True)
    resp = _put(env, relpath="ext/o.py")
    assert resp.status_code == 422
    assert (outside / "o.py").read_text() == _OLD


def test_a_file_that_is_not_utf8_text_is_refused(env: Env) -> None:
    env.wrapper.write_bytes(b"x = '\xff'\n")
    resp = _put(env, sha=hashlib.sha256(b"x = '\xff'\n").hexdigest())
    assert resp.status_code == 422
    assert env.wrapper.read_bytes() == b"x = '\xff'\n"
