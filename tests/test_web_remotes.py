"""Tests for profile store, connection manager, remote crab command, API.

No real SSH — a fake transport/connector stands in. The real asyncssh + agent
path against Leonardo is user-verified.
"""

from __future__ import annotations

import asyncio
import json
import shlex
from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from conftest import auth_client  # noqa: E402
from crab.cli.contract import CONTRACT_SCHEMA  # noqa: E402
from crab.web.connections.manager import ConnectionManager  # noqa: E402
from crab.web.connections.transport import CmdResult, LocalTransport, Transport  # noqa: E402
from crab.web.errors import (  # noqa: E402
    ConflictError,
    ContractError,
    CrabOutdatedError,
    InputError,
    NotFoundError,
    RemoteCommandError,
)
from crab.web.remoteops.crab_cli import (  # noqa: E402
    RemotePath,
    build_crab_command,
    run_crab_json,
)
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402
from crab.web.store.profiles import PROFILES_VERSION, Profile, ProfileStore  # noqa: E402

_INFO_JSON = '{"schema":2,"crab_version":"0.1.0","crab_root":"/home/u/CRAB","presets":[{"name":"leonardo","description":"Leonardo @ CINECA"}]}'


def _settings(tmp_path: Path) -> Settings:
    return Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data")


class FakeTransport(Transport):
    def __init__(self, stdout: str = _INFO_JSON, rc: int = 0, stderr: str = ""):
        self._stdout, self._rc, self._stderr = stdout, rc, stderr
        self._alive = True
        self.calls: list[str] = []
        self.written_files: dict[str, str] = {}

    @property
    def alive(self) -> bool:
        return self._alive

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        self.calls.append(command)
        return CmdResult(self._rc, self._stdout, self._stderr)

    async def write_file(self, path: str, content: str, timeout: float | None = 30.0) -> None:
        self.written_files[path] = content

    async def close(self) -> None:
        self._alive = False


_DUPLICATE_MESSAGE = "A remote named {name!r} already exists. Choose another name or edit that one."


def _leonardo() -> Profile:
    return Profile(
        name="leonardo",
        host="login.cluster.example.org",
        user="researcher",
        auth="agent",
        hostkey_policy="insecure",
        remote_crab="~/CRAB",
        preset="leonardo",
    )


# --------------------------------------------------------------------------- #
# Profile store
# --------------------------------------------------------------------------- #
def test_profile_store_crud_and_persistence(tmp_path: Path):
    store = ProfileStore(_settings(tmp_path))
    assert store.list() == []

    store.add(_leonardo())
    assert [p.name for p in store.list()] == ["leonardo"]
    assert store.get("leonardo").host == "login.cluster.example.org"

    with pytest.raises(ConflictError):
        store.add(_leonardo())
    with pytest.raises(NotFoundError):
        store.get("ghost")

    # New store over the same dir sees the persisted profile.
    assert ProfileStore(_settings(tmp_path)).get("leonardo").preset == "leonardo"

    updated = _leonardo()
    updated.user = "other"
    store.update("leonardo", updated)
    assert store.get("leonardo").user == "other"

    store.remove("leonardo")
    assert store.list() == []
    with pytest.raises(NotFoundError):
        store.remove("leonardo")


# --------------------------------------------------------------------------- #
# Connection manager (fake connector)
# --------------------------------------------------------------------------- #
async def test_manager_reuses_and_evicts():
    made: list[FakeTransport] = []

    async def connector(profile, password):
        t = FakeTransport()
        made.append(t)
        return t

    mgr = ConnectionManager(connector=connector)
    p = _leonardo()

    t1 = await mgr.connect(p)
    t2 = await mgr.connect(p)
    assert t1 is t2 and len(made) == 1  # reused
    assert mgr.is_connected("leonardo")

    # Simulate a drop → get() evicts, next connect() builds fresh.
    t1._alive = False
    assert mgr.get("leonardo") is None
    assert not mgr.is_connected("leonardo")
    t3 = await mgr.connect(p)
    assert t3 is not t1 and len(made) == 2

    await mgr.disconnect("leonardo")
    assert mgr.get("leonardo") is None


async def test_manager_local_profile_needs_no_connector():
    async def connector(profile, password):  # must NOT be called for local
        raise AssertionError("connector used for local transport")

    mgr = ConnectionManager(connector=connector)
    local = Profile(name="local", transport="local", preset="local")
    t = await mgr.connect(local)
    assert isinstance(t, LocalTransport)


# --------------------------------------------------------------------------- #
# Remote crab command builder
# --------------------------------------------------------------------------- #
def test_build_crab_command_remote_activates_venv():
    cmd = build_crab_command(_leonardo(), ["info", "--json"])
    assert cmd.startswith("bash -lc ")
    # ~ is rewritten to $HOME (tilde quoting would break expansion).
    assert '"$HOME"/CRAB' in cmd
    assert ".venv/bin/activate" in cmd
    assert "crab info --json" in cmd


def test_build_crab_command_local_uses_interpreter():
    local = Profile(name="local", transport="local")
    cmd = build_crab_command(local, ["nodes", "--json"])
    assert "-m crab nodes --json" in cmd
    assert "bash -lc" not in cmd


def test_build_crab_command_preserves_tilde_in_args():
    # A staged config path (transfer.stage_config) is a RemotePath and may start with `~`;
    # shlex.quote on such an arg would break expansion the same way it would
    # for crab_dir/venv (see remote_path_expr's docstring).
    cmd = build_crab_command(
        _leonardo(), ["run", RemotePath("~/CRAB/.web_staging/demo.json"), "--json"]
    )
    assert '"$HOME"/CRAB/.web_staging/demo.json' in cmd
    assert "'~/CRAB/.web_staging/demo.json'" not in cmd


# A remote profile may name its own crab command (a pipx install): no cd, no activate.
def test_build_crab_command_unset_is_byte_identical_to_the_checkout_form():
    p = _leonardo()
    p.remote_crab = "~/base"
    p.remote_setup = ["module load python"]
    assert p.crab_command is None
    # Literal captured from the builder before the crab_command field existed.
    assert build_crab_command(p, ["info", "--json"]) == (
        'bash -lc \'module load python && cd "$HOME"/base/CRAB && '
        '. "$HOME"/base/CRAB/.venv/bin/activate && crab info --json\''
    )


def test_build_crab_command_with_crab_command_skips_cd_and_activate():
    p = _leonardo()
    p.crab_command = "~/.local/bin/crab"
    p.remote_setup = ["module load python", "export X=1"]
    p.venv_activate = "/ignored/activate"
    cmd = build_crab_command(p, ["run", RemotePath("~/stage/a b.json"), "--name", "it's", "--json"])
    inner = (
        "module load python && export X=1 && "
        "\"$HOME\"/.local/bin/crab run \"$HOME\"/'stage/a b.json' --name 'it'\"'\"'s' --json"
    )
    assert cmd == "bash -lc " + shlex.quote(inner)
    assert "cd " not in cmd
    assert "activate" not in cmd
    assert "/ignored" not in cmd


def test_build_crab_command_with_absolute_crab_command_and_no_setup():
    p = _leonardo()
    p.crab_command = "/opt/pipx/bin/crab"
    assert build_crab_command(p, ["info", "--json"]) == "bash -lc '/opt/pipx/bin/crab info --json'"


@pytest.mark.parametrize("bad", ["", "   ", "crab --flag", "pipx run crab", " crab", "crab\t"])
def test_profile_store_rejects_a_crab_command_that_is_not_one_executable(tmp_path: Path, bad: str):
    store = ProfileStore(_settings(tmp_path))
    p = _leonardo()
    p.crab_command = bad
    with pytest.raises(InputError, match="Crab command"):
        store.add(p)
    assert store.list() == []

    store.add(_leonardo())
    with pytest.raises(InputError, match="Crab command"):
        store.update("leonardo", p)
    assert store.get("leonardo").crab_command is None


def test_profile_store_accepts_and_persists_a_crab_command(tmp_path: Path):
    store = ProfileStore(_settings(tmp_path))
    p = _leonardo()
    p.crab_command = "~/.local/bin/crab"
    store.add(p)
    assert ProfileStore(_settings(tmp_path)).get("leonardo").crab_command == "~/.local/bin/crab"

    p.crab_command = None
    store.update("leonardo", p)
    assert store.get("leonardo").crab_command is None


def test_profiles_file_saved_before_the_field_existed_loads_with_none(tmp_path: Path):
    settings = _settings(tmp_path)
    settings.ensure_dirs()
    settings.clusters_file.write_text(
        '{"version": 1, "clusters": [{"name": "old", "host": "h.example.org", '
        '"remote_crab": "~/x", "remote_setup": ["module load python"]}]}'
    )
    old = ProfileStore(settings).get("old")
    assert old.crab_command is None
    assert old.remote_crab == "~/x"
    assert PROFILES_VERSION == 1


def _leftovers(settings: Settings) -> list[str]:
    """Names in the config dir other than clusters.json (stray temp files)."""
    return sorted(p.name for p in settings.config_dir.iterdir() if p.name != "clusters.json")


def _mode(path: Path) -> int:
    return path.stat().st_mode & 0o777


def test_profiles_file_is_private_after_add_update_and_remove(tmp_path: Path):
    settings = _settings(tmp_path)
    store = ProfileStore(settings)
    store.add(_leonardo())
    assert _mode(settings.clusters_file) == 0o600
    assert _leftovers(settings) == []

    changed = _leonardo()
    changed.user = "other"
    store.update("leonardo", changed)
    assert _mode(settings.clusters_file) == 0o600

    store.add(Profile(name="second", host="h.example.org"))
    store.remove("second")
    assert _mode(settings.clusters_file) == 0o600
    assert _leftovers(settings) == []


def test_profiles_file_stays_intact_and_leaves_no_temp_when_the_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    settings = _settings(tmp_path)
    store = ProfileStore(settings)
    store.add(_leonardo())
    before = settings.clusters_file.read_text()

    def boom(src: object, dst: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr("crab.web.store.profiles.os.replace", boom)
    with pytest.raises(OSError, match="disk full"):
        store.add(Profile(name="second", host="h.example.org"))
    monkeypatch.undo()

    assert settings.clusters_file.read_text() == before
    assert _leftovers(settings) == []


def test_concurrent_adds_do_not_lose_an_update(tmp_path: Path):
    import threading

    settings = _settings(tmp_path)
    store = ProfileStore(settings)
    n = 8
    barrier = threading.Barrier(n)
    errors: list[BaseException] = []

    def worker(i: int) -> None:
        try:
            barrier.wait()
            store.add(Profile(name=f"c{i}", host=f"h{i}.example.org"))
        except BaseException as exc:  # noqa: BLE001 - collected and asserted below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    assert sorted(p.name for p in store.list()) == sorted(f"c{i}" for i in range(n))
    assert _leftovers(settings) == []


_BAD_PROFILE_FIELDS = [
    ({"port": 0}, "Port must be a number from 1 to 65535"),
    ({"port": 70000}, "Port must be a number from 1 to 65535"),
    ({"host": "a b"}, "Host must not contain spaces"),
    ({"host": "-oProxyCommand=x"}, "Host must not contain spaces or start with '-'"),
    ({"host": "a\nb"}, "Host must not contain spaces"),
    ({"user": "bad user"}, "User must not contain spaces"),
    ({"user": "-x"}, "User must not contain spaces or start with '-'"),
    ({"remote_setup": ["module load python", ""]}, "Setup command 2 must be one line"),
    ({"remote_setup": ["   "]}, "Setup command 1 must be one line"),
    ({"remote_setup": ["a\nb"]}, "Setup command 1 must be one line without '#'"),
    ({"remote_setup": ["module load x # comment"]}, "Setup command 1 must be one line"),
]


@pytest.mark.parametrize("fields,message", _BAD_PROFILE_FIELDS)
def test_profile_store_refuses_bad_connection_and_setup_values(
    tmp_path: Path, fields: dict, message: str
):
    settings = _settings(tmp_path)
    store = ProfileStore(settings)
    bad = _leonardo().model_copy(update=fields)

    with pytest.raises(InputError, match=message) as excinfo:
        store.add(bad)
    assert "—" not in str(excinfo.value) and "–" not in str(excinfo.value)
    assert not settings.clusters_file.exists()

    store.add(_leonardo())
    before = settings.clusters_file.read_text()
    with pytest.raises(InputError, match=message):
        store.update("leonardo", bad)
    assert settings.clusters_file.read_text() == before


@pytest.mark.parametrize(
    "fields",
    [
        {"port": 22},
        {"port": 65535},
        {"host": "login01.example.org"},
        {"user": "alice"},
        {"remote_setup": ["module load python/3.11"]},
        {"host": None, "user": None, "remote_setup": []},
    ],
)
def test_profile_store_accepts_normal_connection_and_setup_values(tmp_path: Path, fields: dict):
    store = ProfileStore(_settings(tmp_path))
    good = _leonardo().model_copy(update=fields)
    store.add(good)
    assert store.get(good.name) == good
    store.update(good.name, good)


def test_profile_already_on_disk_with_bad_values_still_loads_and_lists(tmp_path: Path):
    settings = _settings(tmp_path)
    settings.ensure_dirs()
    settings.clusters_file.write_text(
        '{"version": 1, "clusters": [{"name": "legacy", "host": "a b", "port": 0, '
        '"user": "-x", "remote_setup": ["a # b", ""]}]}'
    )
    store = ProfileStore(settings)
    assert [p.name for p in store.list()] == ["legacy"]
    assert store.get("legacy").port == 0
    store.remove("legacy")
    assert store.list() == []


def test_remotes_api_rejects_a_blank_crab_command(tmp_path: Path):
    with _client(tmp_path) as client:
        payload = {**_leonardo().model_dump(), "crab_command": "   "}
        resp = client.post("/api/remotes", json=payload)
        assert resp.status_code == 422
        assert resp.json()["code"] == "input_error"
        ok = client.post("/api/remotes", json={**payload, "crab_command": "~/.local/bin/crab"})
        assert ok.status_code == 201
        assert ok.json()["crab_command"] == "~/.local/bin/crab"
        bad = client.put("/api/remotes/leonardo", json={**payload, "crab_command": ""})
        assert bad.status_code == 422


async def test_run_crab_json_parses_and_maps_errors():
    p = _leonardo()
    ok = await run_crab_json(FakeTransport(), p, ["info", "--json"])
    assert ok["presets"][0]["name"] == "leonardo"

    with pytest.raises(RemoteCommandError):
        await run_crab_json(FakeTransport(rc=1, stderr="boom"), p, ["info", "--json"])

    with pytest.raises(ContractError):
        await run_crab_json(FakeTransport(stdout="not json"), p, ["info", "--json"])


@pytest.mark.parametrize(
    "stdout",
    [
        'Welcome to the cluster\n{\n  "job_id": "7",\n  "nested": {\n    "a": 1\n  }\n}\n',
        '{\n  "job_id": "7",\n  "nested": {\n    "a": 1\n  }\n}\nmodule unloaded\n',
        '{"noise": true}\n{broken\n{\n  "job_id": "7",\n  "nested": {"a": 1}\n}\n{also broken\n',
        'motd\n{"job_id": "7", "nested": {"a": 1}}\n',
        'motd\n  {"job_id": "7", "nested": {"a": 1}}  \r\n',
        '[node01] motd\n  {\n    "job_id": "7",\n    "nested": {"a": 1}\n  }\nbye\n',
        '{"job_id": "7", "nested": {"a": 1}}\n{"ok": 1}corrupt\n',
        '[2026-12-25 10:00] motd\n{ motd }\n{"job_id": "7", "nested": {"a": 1}}\n[INFO] bye\n',
    ],
    ids=[
        "text-before",
        "text-after",
        "last-object-wins",
        "one-line",
        "leading-spaces",
        "indented-block",
        "glued-text-is-no-result",
        "messages-in-brackets",
    ],
)
async def test_run_crab_json_finds_indented_json_among_login_noise(stdout: str):
    result = await run_crab_json(FakeTransport(stdout=stdout), _leonardo(), ["run", "--json"])
    assert result == {"job_id": "7", "nested": {"a": 1}}


@pytest.mark.parametrize(
    "stdout",
    [
        'motd\n{\n  "nested": {\n    "a": 1\n  },\n',
        'motd\n[\n  {\n    "a": 1\n  }\n]\n',
        'motd\n[\n  {"a": 1}\n',
        'motd\n{\n  "list": [\n    {"a": 1}\n  ],\n  "text": "cut of',
        'hello\n{"ok": 1}corrupt\n',
        'hello\n{\n  "list": [\n    {"a": 1}\n  ]\n}corrupt\n',
        '{\n  "jobs": [\n    {"id": 42}\n  ],\n  "ready": tru',
        '{\n  "jobs": [\n    {"id": 1},\nmotd\n    {"id": 2}\n  ]\n}\n',
        '{\nmotd\n  "jobs": [\n    {"id": 2}\n  ]\n}\n',
        '[\n  {"id": 1},\nmotd\n  {"id": 2}\n]\n',
        '{"jobs": [{"id": 1},\nmotd\n{"id": 2}\n]}\n',
        'motd{\n  "jobs": [\n    {"id": 2}\n  ]\n}\n',
        '{"noise": true}\n{\n  "jobs": [\n    {"id": 42}\n  ],\n  "ready": tru',
    ],
    ids=[
        "cut-off",
        "list",
        "cut-off-list",
        "cut-off-text",
        "glued-text",
        "glued-text-block",
        "cut-off-word",
        "text-between-items",
        "text-after-the-first-bracket",
        "text-inside-a-list",
        "text-inside-one-line",
        "text-glued-before",
        "cut-off-after-another-object",
    ],
)
async def test_run_crab_json_never_returns_an_inner_object(stdout: str):
    with pytest.raises(ContractError):
        await run_crab_json(FakeTransport(stdout=stdout), _leonardo(), ["run", "--json"])


def _schema_json(schema: int) -> str:
    return json.dumps({"schema": schema, "crab_version": "9.9.9", "presets": []})


async def test_run_crab_json_returns_a_result_with_the_current_schema():
    result = await run_crab_json(
        FakeTransport(_schema_json(CONTRACT_SCHEMA)), _leonardo(), ["info", "--json"]
    )
    assert result["schema"] == CONTRACT_SCHEMA


async def test_run_crab_json_older_cluster_schema_says_to_update_the_cluster():
    transport = FakeTransport(_schema_json(CONTRACT_SCHEMA - 1))
    with pytest.raises(CrabOutdatedError) as exc:
        await run_crab_json(transport, _leonardo(), ["status", "--json"])
    assert exc.value.http_status == 409
    assert exc.value.message == (
        "This cluster's CRAB is older than the dashboard. "
        "Run crab update on the cluster, then reconnect."
    )


async def test_run_crab_json_newer_cluster_schema_says_to_update_the_laptop():
    transport = FakeTransport(_schema_json(99))
    with pytest.raises(CrabOutdatedError) as exc:
        await run_crab_json(transport, _leonardo(), ["status", "--json"])
    assert exc.value.message == (
        "This cluster's CRAB is newer than the dashboard. "
        "Run crab update on this laptop, then restart crab web."
    )


@pytest.mark.parametrize("stdout", ['[{"id": "a"}]', "[]"])
async def test_run_crab_json_passes_a_list_through_unchanged(stdout: str):
    result = await run_crab_json(FakeTransport(stdout), _leonardo(), ["history", "--json"])
    assert result == json.loads(stdout)


async def test_run_crab_json_passes_a_dict_without_schema_through():
    # `crab run --json` prints the engine's {job_id, data_dir, system}: it has no schema key.
    stdout = '{"job_id": "1", "data_dir": "/d", "system": "s"}'
    result = await run_crab_json(FakeTransport(stdout), _leonardo(), ["run", "x", "--json"])
    assert result["job_id"] == "1"


_ARGPARSE_LINE = "crab wrappers: error: argument wrappers_command: invalid choice: 'show'"


async def test_a_failed_command_keeps_the_end_of_stderr():
    noise = "".join(f"login shell noise {i:02d} " + "x" * 60 + "\n" for i in range(40))
    stderr = noise + _ARGPARSE_LINE + "\n"
    with pytest.raises(RemoteCommandError) as exc:
        await run_crab_json(FakeTransport(rc=2, stderr=stderr), _leonardo(), ["wrappers", "--json"])
    detail = exc.value.detail
    assert detail.endswith(_ARGPARSE_LINE)
    assert len(detail) <= 2000


async def test_a_short_stderr_is_kept_whole():
    with pytest.raises(RemoteCommandError) as exc:
        await run_crab_json(
            FakeTransport(rc=1, stderr="  boom\nsecond line\n"), _leonardo(), ["info", "--json"]
        )
    assert exc.value.detail == "boom\nsecond line"


async def test_empty_stderr_falls_back_to_the_end_of_stdout():
    stdout = "".join(f"line {i:03d} " + "y" * 70 + "\n" for i in range(60)) + "last stdout line\n"
    with pytest.raises(RemoteCommandError) as exc:
        await run_crab_json(
            FakeTransport(stdout=stdout, rc=1, stderr=""), _leonardo(), ["info", "--json"]
        )
    detail = exc.value.detail
    assert detail.endswith("last stdout line")
    assert len(detail) <= 2000


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
def _client(tmp_path: Path):
    async def connector(profile, password):
        return FakeTransport()

    mgr = ConnectionManager(connector=connector)
    app = create_app(_settings(tmp_path), manager=mgr)
    return auth_client(app)


def test_remotes_api_full_flow(tmp_path: Path):
    with _client(tmp_path) as client:
        assert client.get("/api/remotes").json() == []

        payload = _leonardo().model_dump()
        assert client.post("/api/remotes", json=payload).status_code == 201

        listed = client.get("/api/remotes").json()
        assert listed[0]["name"] == "leonardo"
        assert listed[0]["connected"] is False

        # Duplicate → conflict envelope.
        dup = client.post("/api/remotes", json=payload)
        assert dup.status_code == 409
        assert dup.json()["code"] == "conflict"
        assert dup.json()["message"] == _DUPLICATE_MESSAGE.format(name="leonardo")

        # Connect runs `crab info --json` (fake) and returns it.
        conn = client.post("/api/remotes/leonardo/connect")
        assert conn.status_code == 200
        body = conn.json()
        assert body["connected"] is True
        assert body["info"]["presets"][0]["name"] == "leonardo"

        assert client.get("/api/remotes").json()[0]["connected"] is True

        assert client.post("/api/remotes/leonardo/disconnect").status_code == 204
        assert client.get("/api/remotes").json()[0]["connected"] is False

        assert client.delete("/api/remotes/leonardo").status_code == 204
        assert client.get("/api/remotes").json() == []


def test_connect_unknown_profile_returns_404(tmp_path: Path):
    with _client(tmp_path) as client:
        resp = client.post("/api/remotes/ghost/connect")
        assert resp.status_code == 404
        assert resp.json()["code"] == "not_found"


def test_rename_to_an_existing_name_conflicts(tmp_path: Path):
    with _client(tmp_path) as client:
        a = _leonardo().model_dump()
        b = {**a, "name": "other"}
        assert client.post("/api/remotes", json=a).status_code == 201
        assert client.post("/api/remotes", json=b).status_code == 201

        clash = client.put("/api/remotes/leonardo", json={**a, "name": "other"})
        assert clash.status_code == 409
        assert clash.json()["code"] == "conflict"
        assert clash.json()["message"] == _DUPLICATE_MESSAGE.format(name="other")


def test_rename_closes_the_stale_connection(tmp_path: Path):
    with _client(tmp_path) as client:
        app = client.app
        payload = _leonardo().model_dump()
        assert client.post("/api/remotes", json=payload).status_code == 201
        assert client.post("/api/remotes/leonardo/connect").status_code == 200
        assert app.state.manager.get("leonardo") is not None

        renamed = client.put("/api/remotes/leonardo", json={**payload, "name": "leo2"})
        assert renamed.status_code == 200
        # The live connection was keyed by the old name; it must not linger.
        assert app.state.manager.get("leonardo") is None
        assert client.get("/api/remotes").json()[0]["name"] == "leo2"


@pytest.mark.parametrize(
    "change",
    [
        {"host": "other.cluster.example.org"},
        {"port": 2222},
        {"user": "someone"},
        {"auth": "key", "key_path": "/keys/k"},
        {"hostkey_policy": "strict"},
        {"transport": "local"},
    ],
    ids=lambda change: next(iter(change)),
)
def test_changing_a_connection_field_closes_the_live_connection(tmp_path: Path, change: dict):
    # `connect` reuses a live transport by name, so it would keep talking to the old host.
    transport = _CountingTransport()
    with _counting_client(tmp_path, transport) as client:
        payload = _leonardo().model_dump()
        assert client.post("/api/remotes", json=payload).status_code == 201
        assert client.post("/api/remotes/leonardo/connect").status_code == 200

        assert client.put("/api/remotes/leonardo", json={**payload, **change}).status_code == 200

        assert transport.close_calls == 1
        assert client.get("/api/remotes").json()[0]["connected"] is False


def test_changing_another_field_or_a_refused_update_keeps_the_connection(tmp_path: Path):
    transport = _CountingTransport()
    with _counting_client(tmp_path, transport) as client:
        payload = _leonardo().model_dump()
        assert client.post("/api/remotes", json=payload).status_code == 201
        assert client.post("/api/remotes/leonardo/connect").status_code == 200

        kept = {**payload, "preset": "other", "remote_setup": ["module load python"]}
        assert client.put("/api/remotes/leonardo", json=kept).status_code == 200
        refused = client.put("/api/remotes/leonardo", json={**payload, "host": "bad host"})
        assert refused.status_code == 422

        assert transport.close_calls == 0
        assert client.get("/api/remotes").json()[0]["connected"] is True


# --------------------------------------------------------------------------- #
# Connect: a failed CRAB check must not leave the cluster shown as connected
# --------------------------------------------------------------------------- #
class _CountingTransport(FakeTransport):
    def __init__(self) -> None:
        super().__init__()
        self.close_calls = 0

    async def close(self) -> None:
        self.close_calls += 1
        await super().close()


def _counting_client(tmp_path: Path, transport: FakeTransport):
    async def connector(profile, password):
        return transport

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    return auth_client(app)


def test_connect_disconnects_the_transport_when_detect_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from crab.web.errors import RemoteConnectionError

    async def failing_detect(transport, profile):
        raise RemoteConnectionError("Timed out waiting for crab info.")

    monkeypatch.setattr("crab.web.api.remotes.detect", failing_detect)
    transport = _CountingTransport()
    with _counting_client(tmp_path, transport) as client:
        assert client.post("/api/remotes", json=_leonardo().model_dump()).status_code == 201

        resp = client.post("/api/remotes/leonardo/connect")

        assert resp.status_code == 502
        assert resp.json()["code"] == "connection_error"
        assert "Timed out" in resp.json()["message"]
        assert client.app.state.manager.get("leonardo") is None
        assert transport.close_calls == 1
        assert client.get("/api/remotes").json()[0]["connected"] is False


async def test_a_late_failed_check_keeps_the_connection_that_replaced_it(
    monkeypatch: pytest.MonkeyPatch,
):
    """The remote is edited and connected again while the first connect still checks CRAB."""
    from crab.web.api.remotes import _check_crab
    from crab.web.errors import RemoteConnectionError

    transports = [_CountingTransport(), _CountingTransport()]
    opened = iter(transports)

    async def connector(profile, password):
        return next(opened)

    manager = ConnectionManager(connector=connector)
    profile = _leonardo()
    first = await manager.connect(profile)

    async def overtaken_detect(transport, profile):
        await manager.disconnect(profile.name)
        await manager.connect(profile)
        raise RemoteConnectionError("The connection closed.")

    monkeypatch.setattr("crab.web.api.remotes.detect", overtaken_detect)
    with pytest.raises(RemoteConnectionError, match="connection closed"):
        await _check_crab(manager, profile.name, first, profile)

    assert manager.get(profile.name) is transports[1]
    assert [t.close_calls for t in transports] == [1, 0]


async def test_a_late_failed_check_does_not_cancel_a_connect_still_opening(
    monkeypatch: pytest.MonkeyPatch,
):
    from crab.web.api.remotes import _check_crab
    from crab.web.errors import RemoteConnectionError

    transports = [_CountingTransport(), _CountingTransport()]
    opened = iter(transports)
    opening, may_open = asyncio.Event(), asyncio.Event()
    may_open.set()

    async def connector(profile, password):
        opening.set()
        await may_open.wait()
        return next(opened)

    manager = ConnectionManager(connector=connector)
    profile = _leonardo()
    first = await manager.connect(profile)
    await manager.disconnect(profile.name)
    may_open.clear()
    opening.clear()
    second = asyncio.create_task(manager.connect(profile))
    await opening.wait()

    async def failing_detect(transport, profile):
        raise RemoteConnectionError("The connection closed.")

    monkeypatch.setattr("crab.web.api.remotes.detect", failing_detect)
    with pytest.raises(RemoteConnectionError, match="connection closed"):
        await _check_crab(manager, profile.name, first, profile)
    may_open.set()

    assert await second is transports[1]
    assert manager.get(profile.name) is transports[1]


def test_connect_failure_still_reports_the_original_error_when_close_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from crab.web.errors import RemoteConnectionError

    async def failing_detect(transport, profile):
        raise RemoteConnectionError("Timed out waiting for crab info.")

    class BrokenClose(_CountingTransport):
        async def close(self) -> None:
            self.close_calls += 1
            raise OSError("socket already gone")

    monkeypatch.setattr("crab.web.api.remotes.detect", failing_detect)
    transport = BrokenClose()
    with _counting_client(tmp_path, transport) as client:
        assert client.post("/api/remotes", json=_leonardo().model_dump()).status_code == 201

        resp = client.post("/api/remotes/leonardo/connect")

        assert resp.status_code == 502
        assert "Timed out" in resp.json()["message"]
        assert transport.close_calls == 1
        assert client.app.state.manager.get("leonardo") is None


def test_connect_keeps_the_transport_when_detect_succeeds(tmp_path: Path):
    transport = _CountingTransport()
    with _counting_client(tmp_path, transport) as client:
        assert client.post("/api/remotes", json=_leonardo().model_dump()).status_code == 201

        resp = client.post("/api/remotes/leonardo/connect")

        assert resp.status_code == 200
        assert resp.json()["connected"] is True
        assert client.app.state.manager.get("leonardo") is transport
        assert transport.close_calls == 0
        assert client.get("/api/remotes").json()[0]["connected"] is True


# --------------------------------------------------------------------------- #
# Progress: connect reports its stages
# --------------------------------------------------------------------------- #
def _progress_app(tmp_path: Path, connector):
    from conftest import RecordingBoard

    app = create_app(_settings(tmp_path), manager=ConnectionManager(connector=connector))
    app.state.progress = RecordingBoard()
    return app


def _add_and_connect(client, password: str | None = None):
    assert client.post("/api/remotes", json=_leonardo().model_dump()).status_code == 201
    body = {"password": password} if password else None
    return client.post("/api/remotes/leonardo/connect", json=body)


def test_connect_reports_the_connection_then_the_crab_check(tmp_path: Path):
    async def connector(profile, password):
        return FakeTransport()

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        assert _add_and_connect(client).status_code == 200
    board = app.state.progress
    assert board.events == [
        ("leonardo", "begin", "ssh-connect"),
        ("leonardo", "end", "ssh-connect", True),
        ("leonardo", "begin", "crab-check"),
        ("leonardo", "end", "crab-check", True),
    ]
    connect, check = board.begun
    assert connect.timeout_s == 30 and check.timeout_s == 30
    assert "login.cluster.example.org" in connect.waiting_for
    assert "crab info --json" in check.waiting_for
    assert board.snapshot("leonardo") == []


def test_the_connect_stage_is_visible_on_the_route_while_the_connection_opens(tmp_path: Path):
    seen: list[list[str]] = []

    async def connector(profile, password):
        seen.append([s.stage for s in app.state.progress.snapshot("leonardo")])
        return FakeTransport()

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        assert _add_and_connect(client).status_code == 200
    assert seen == [["ssh-connect"]]


def test_a_failed_connection_ends_its_stage_not_ok_and_skips_the_check(tmp_path: Path):
    from crab.web.errors import RemoteConnectionError

    async def connector(profile, password):
        raise RemoteConnectionError("Timed out connecting to the login node.")

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        assert _add_and_connect(client).status_code == 502
    board = app.state.progress
    assert board.events == [
        ("leonardo", "begin", "ssh-connect"),
        ("leonardo", "end", "ssh-connect", False),
    ]
    assert board.snapshot("leonardo") == []


def test_a_failed_crab_check_ends_its_stage_not_ok_and_leaves_nothing_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from crab.web.errors import RemoteConnectionError

    async def failing_detect(transport, profile):
        raise RemoteConnectionError("Timed out waiting for crab info.")

    monkeypatch.setattr("crab.web.api.remotes.detect", failing_detect)

    async def connector(profile, password):
        return FakeTransport()

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        assert _add_and_connect(client).status_code == 502
    board = app.state.progress
    assert board.events[-2:] == [
        ("leonardo", "begin", "crab-check"),
        ("leonardo", "end", "crab-check", False),
    ]
    assert board.snapshot("leonardo") == []


def test_a_password_never_appears_in_a_stage_text(tmp_path: Path):
    async def connector(profile, password):
        assert password == "hunter2-secret"
        return FakeTransport()

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        assert _add_and_connect(client, password="hunter2-secret").status_code == 200
    assert "hunter2" not in repr(app.state.progress.begun)


def test_a_local_remote_has_no_connection_stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from crab.web.remoteops.bootstrap import DetectResult

    async def fake_detect(transport, profile):
        return DetectResult(installed=True, info={"presets": []})

    monkeypatch.setattr("crab.web.api.remotes.detect", fake_detect)

    async def connector(profile, password):
        raise AssertionError("connector used for local transport")

    app = _progress_app(tmp_path, connector)
    local = Profile(name="laptop", transport="local", preset="local")
    with auth_client(app) as client:
        assert client.post("/api/remotes", json=local.model_dump()).status_code == 201
        assert client.post("/api/remotes/laptop/connect").status_code == 200
    assert [e[2] for e in app.state.progress.events if e[1] == "begin"] == ["crab-check"]


def test_remote_benchmarks_report_their_stage(tmp_path: Path):
    async def connector(profile, password):
        return FakeTransport(stdout=json.dumps({"schema": CONTRACT_SCHEMA, "wrappers": []}))

    app = _progress_app(tmp_path, connector)
    with auth_client(app) as client:
        _add_and_connect(client)
        app.state.progress.events.clear()
        app.state.progress.begun.clear()
        assert client.get("/api/remotes/leonardo/benchmarks").status_code == 200
    board = app.state.progress
    assert board.events == [
        ("leonardo", "begin", "benchmarks"),
        ("leonardo", "end", "benchmarks", True),
    ]
    assert board.begun[0].timeout_s == 90
    assert board.snapshot("leonardo") == []
