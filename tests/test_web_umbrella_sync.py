"""`sbatchman sync` from the dashboard: the status reader, the command builder, the verdict
parser, the bounded runner and the two routes (``web/umbrella_sync.py``, ``/api/umbrella/sync``).

The runner is the seam: no test starts ssh, rsync or sbatchman. The process-level tests use a
fake child with a fabricated pid and a mocked ``os.killpg``, so no real signal is ever sent.
"""

from __future__ import annotations

import asyncio
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from conftest import auth_client  # noqa: E402
from crab import paths  # noqa: E402
from crab.web import umbrella_sync as us  # noqa: E402
from crab.web.errors import ConflictError  # noqa: E402
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402
from test_web_umbrella import make_umbrella  # noqa: E402


def write_config(path: Path, *blocks: tuple[str, str, str]) -> Path:
    """A remotes-config.toml with one `[[clusters]]` block per (cluster, local, remote)."""
    text = '[global]\ntransfer_backend = "rsync"\n'
    for cluster, local, remote in blocks:
        text += (
            f'\n[[clusters]]\nname = "{cluster}"\nhost = "login.example.org"\nuser = "alice"\n'
            f'\n[[clusters.sync_dirs]]\nalias = "umbrella"\nlocal = "{local}"\nremote = "{remote}"\n'
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


# --- 1. status ---------------------------------------------------------------------------


def test_status_without_a_config_file_names_the_file_and_the_install_flag(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = tmp_path / "cfg" / "remotes-config.toml"
    status = us.sync_status(root, config)
    assert not status.ready
    assert str(config) in status.reason
    assert "./install.sh --role laptop --sync-cluster" in status.reason
    assert status.blocks == []


def test_status_lists_the_blocks_that_point_at_this_root(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = write_config(
        tmp_path / "cfg" / "remotes-config.toml",
        ("leonardo", str(root), "~/crab-sbatchman"),
        ("naxos", str(tmp_path / "old-clone"), "~/old"),
    )
    status = us.sync_status(root, config)
    assert status.ready and status.reason == ""
    assert status.blocks == [
        us.SyncBlock(cluster="leonardo", alias="umbrella", remote="~/crab-sbatchman")
    ]


def test_status_compares_resolved_paths_so_a_symlinked_root_matches(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    link = tmp_path / "link"
    link.symlink_to(root)
    config = write_config(tmp_path / "remotes-config.toml", ("leonardo", str(link), "~/x"))
    assert us.sync_status(root, config).ready


def test_status_expands_a_tilde_in_the_local_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("HOME", str(tmp_path))
    root = tmp_path / "umb"
    root.mkdir()
    config = write_config(tmp_path / "remotes-config.toml", ("leonardo", "~/umb", "~/x"))
    assert us.sync_status(root, config).ready


def test_status_with_blocks_only_for_other_folders_names_them_and_the_replace_flag(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    other = tmp_path / "other-clone"
    config = write_config(tmp_path / "remotes-config.toml", ("leonardo", str(other), "~/x"))
    status = us.sync_status(root, config)
    assert not status.ready
    assert str(other) in status.reason
    assert "--replace-sync" in status.reason
    assert status.blocks == []


def test_status_with_a_config_that_has_no_sync_block_says_to_install_one(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = tmp_path / "remotes-config.toml"
    config.write_text('[[clusters]]\nname = "leonardo"\nhost = "h"\nuser = "u"\n')
    status = us.sync_status(root, config)
    assert not status.ready
    assert "--sync-cluster" in status.reason


def test_status_with_a_config_that_is_not_toml_says_so(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = tmp_path / "remotes-config.toml"
    config.write_text("[[clusters\nnope")
    status = us.sync_status(root, config)
    assert not status.ready
    assert str(config) in status.reason and "TOML" in status.reason


def test_status_skips_a_block_without_local_or_remote(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = tmp_path / "remotes-config.toml"
    config.write_text(
        '[[clusters]]\nname = "leonardo"\nhost = "h"\nuser = "u"\n'
        '[[clusters.sync_dirs]]\nalias = "umbrella"\nlocal = ""\nremote = "~/x"\n'
    )
    assert not us.sync_status(root, config).ready


def test_config_file_follows_xdg_config_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    if sys.platform in ("darwin", "win32"):
        pytest.skip("the XDG rule is the Linux one")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert us.config_file() == tmp_path / "xdg" / "sbatchman" / "remotes-config.toml"


# --- 2. the command ----------------------------------------------------------------------


def test_the_binary_is_the_one_next_to_the_running_python(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    bin_dir = tmp_path / "venv" / "bin"
    bin_dir.mkdir(parents=True)
    (bin_dir / "sbatchman").write_text("#!/bin/sh\n")
    monkeypatch.setattr(sys, "executable", str(bin_dir / "python"))
    monkeypatch.setattr(us.shutil, "which", lambda name: "/elsewhere/sbatchman")
    assert us.sbatchman_binary() == bin_dir / "sbatchman"


def test_the_binary_falls_back_to_the_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    bin_dir = tmp_path / "venv" / "bin"
    bin_dir.mkdir(parents=True)
    monkeypatch.setattr(sys, "executable", str(bin_dir / "python"))
    monkeypatch.setattr(us.shutil, "which", lambda name: "/usr/local/bin/sbatchman")
    assert us.sbatchman_binary() == Path("/usr/local/bin/sbatchman")


def test_a_missing_binary_is_a_clear_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    bin_dir = tmp_path / "venv" / "bin"
    bin_dir.mkdir(parents=True)
    monkeypatch.setattr(sys, "executable", str(bin_dir / "python"))
    monkeypatch.setattr(us.shutil, "which", lambda name: None)
    assert us.sbatchman_binary() is None
    with pytest.raises(us.SbatchmanMissingError) as caught:
        us.build_command(tmp_path, [], environ={})
    message = caught.value.message.lower()
    assert "sbatchman" in message and "install" in message


def test_the_command_is_one_cluster_and_one_alias_in_the_root_with_rsync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    block = us.SyncBlock(cluster="leonardo", alias="umbrella", remote="~/a")
    spec = us.build_command(tmp_path, block, environ={"PATH": "/bin"})
    assert spec.argv == [
        "/venv/bin/sbatchman",
        "sync",
        "--backend",
        "rsync",
        "--clusters",
        "leonardo",
        "--aliases",
        "umbrella",
    ]
    assert spec.cwd == tmp_path


def test_the_environment_has_no_gui_askpass_and_keeps_the_agent():
    env = us.build_env(
        {
            "PATH": "/bin",
            "SSH_AUTH_SOCK": "/run/agent.sock",
            "DISPLAY": ":0",
            "WAYLAND_DISPLAY": "wayland-1",
            "SSH_ASKPASS": "/usr/bin/ssh-askpass",
            "SSH_ASKPASS_REQUIRE": "prefer",
        }
    )
    assert env["SSH_ASKPASS_REQUIRE"] == "never"
    for gone in ("DISPLAY", "WAYLAND_DISPLAY", "SSH_ASKPASS"):
        assert gone not in env
    assert env["SSH_AUTH_SOCK"] == "/run/agent.sock" and env["PATH"] == "/bin"
    # SbatchMan prints ✓ and ✗ through Python's stdout, which a pipe would otherwise encode
    # with the locale.
    assert env["PYTHONIOENCODING"] == "utf-8"
    # Rich would wrap a result line at 80 columns on a pipe.
    assert env["COLUMNS"] == "500"


class FakeProc:
    """A child with a fabricated pid. ``die`` is what the mocked killpg calls. With
    ``close_pipe=False`` the child exits but its output pipe stays open, as when a background
    ssh holds it."""

    def __init__(
        self, output: bytes = b"", exit_code: int | None = 0, *, close_pipe: bool = True
    ) -> None:
        self.pid = 424242
        self.returncode: int | None = None
        self.stdout = asyncio.StreamReader()
        if output:
            self.stdout.feed_data(output)
        if exit_code is not None:
            self.die(exit_code, close_pipe=close_pipe)

    def die(self, code: int, *, close_pipe: bool = True) -> None:
        self.returncode = code
        if close_pipe:
            self.stdout.feed_eof()


def _spec(tmp_path: Path) -> us.CommandSpec:
    return us.CommandSpec(argv=["/venv/bin/sbatchman", "sync"], cwd=tmp_path, env={"A": "b"})


def test_the_child_gets_no_stdin_a_pipe_for_output_and_its_own_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    seen: dict[str, Any] = {}

    async def go() -> us.RunOutput:
        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            seen["argv"], seen["kwargs"] = argv, kwargs
            return FakeProc("✓ umbrella done\n".encode(), exit_code=0)

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        return await us.run_process(_spec(tmp_path), 5.0)

    out = asyncio.run(go())
    assert seen["argv"] == ("/venv/bin/sbatchman", "sync")
    kwargs = seen["kwargs"]
    assert kwargs["stdin"] == subprocess.DEVNULL
    assert kwargs["stdout"] == subprocess.PIPE and kwargs["stderr"] == subprocess.STDOUT
    assert kwargs["start_new_session"] is True
    assert kwargs["cwd"] == str(tmp_path) and kwargs["env"] == {"A": "b"}
    assert out.exit_code == 0 and not out.timed_out and "✓ umbrella done" in out.output


# --- 3. the verdict ----------------------------------------------------------------------

_BLOCKS = [
    us.SyncBlock(cluster="leonardo", alias="umbrella", remote="~/a"),
    us.SyncBlock(cluster="naxos", alias="umbrella", remote="~/b"),
]


def test_a_done_line_is_ok():
    verdict = us.parse_verdict("  ↑ umbrella ...\n  ✓ umbrella done\n", 0, _BLOCKS[0])
    assert verdict == us.BlockVerdict(alias="umbrella", cluster="leonardo", ok=True, detail="")


def test_a_failed_line_fails_even_when_the_exit_code_is_zero():
    verdict = us.parse_verdict("  ✗ umbrella failed (rsync exit 255)\n", 0, _BLOCKS[0])
    assert not verdict.ok and "255" in verdict.detail


def test_no_result_line_is_a_failure():
    verdict = us.parse_verdict("rsync: some noise\n", 0, _BLOCKS[0])
    assert not verdict.ok and verdict.detail == "no result line"


def test_a_nonzero_exit_fails_even_with_a_done_line():
    verdict = us.parse_verdict("  ✓ umbrella done\n", 2, _BLOCKS[0])
    assert not verdict.ok and "code 2" in verdict.detail


def test_an_other_error_line_is_a_failure_with_its_text():
    verdict = us.parse_verdict(
        "  ✗ umbrella: [Errno 2] No such file or directory: 'rsync'\n", 0, _BLOCKS[0]
    )
    assert not verdict.ok and "rsync" in verdict.detail


def test_every_block_of_a_pair_must_print_its_done_line():
    pair = us.SyncBlock(cluster="leonardo", alias="umbrella", remote="~/a", count=2)
    assert not us.parse_verdict("  ✓ umbrella done\n", 0, pair).ok
    assert us.parse_verdict("  ✓ umbrella done\n  ✓ umbrella done\n", 0, pair).ok


def test_the_alias_is_matched_exactly_not_as_a_pattern():
    dotted = us.SyncBlock(cluster="leonardo", alias="a.b", remote="~/a")
    assert not us.parse_verdict("  ✓ aXb done\n", 0, dotted).ok
    assert us.parse_verdict("  ✓ a.b done\n", 0, dotted).ok
    # Another alias's line says nothing about this one.
    assert not us.parse_verdict("  ✓ other done\n", 0, _BLOCKS[0]).ok


# --- 4. the runner: timeout ---------------------------------------------------------------


def test_a_timeout_kills_the_process_group_of_the_child_it_started(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    kills: list[tuple[int, int]] = []

    async def go() -> us.RunOutput:
        proc = FakeProc("  ↑ umbrella ...\n".encode(), exit_code=None)

        def killpg(pid: int, sig: int) -> None:
            kills.append((pid, sig))
            if sig == signal.SIGTERM:
                proc.die(-signal.SIGTERM)

        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            return proc

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(us.os, "killpg", killpg)
        return await us.run_process(_spec(tmp_path), 0.05, grace=0.05)

    out = asyncio.run(go())
    assert out.timed_out
    assert "↑ umbrella" in out.output
    assert kills == [(424242, signal.SIGTERM)]


def test_a_child_that_ignores_sigterm_gets_sigkill_after_the_grace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    kills: list[tuple[int, int]] = []

    async def go() -> us.RunOutput:
        proc = FakeProc(exit_code=None)

        def killpg(pid: int, sig: int) -> None:
            kills.append((pid, sig))
            if sig == signal.SIGKILL:
                proc.die(-signal.SIGKILL)

        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            return proc

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(us.os, "killpg", killpg)
        return await us.run_process(_spec(tmp_path), 0.05, grace=0.05)

    out = asyncio.run(go())
    assert out.timed_out
    assert kills == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_a_timeout_is_a_failed_verdict_that_says_timed_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        return us.RunOutput(exit_code=None, output="  ↑ umbrella ...\n", timed_out=True)

    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS[:1], runner=runner, timeout=7))
    assert not result.ok
    assert "timed out" in result.message and "7" in result.message
    assert result.exit_code is None
    assert result.output_tail == ["  ↑ umbrella ..."]


# --- 5. one at a time ---------------------------------------------------------------------


def test_a_second_sync_while_one_runs_is_a_conflict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))

    async def go() -> None:
        release = asyncio.Event()
        started = asyncio.Event()

        async def slow(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
            started.set()
            await release.wait()
            return us.RunOutput(exit_code=0, output="✓ umbrella done\n", timed_out=False)

        first = asyncio.create_task(us.run_sync(tmp_path, _BLOCKS[:1], runner=slow))
        await started.wait()
        with pytest.raises(ConflictError):
            await us.run_sync(tmp_path, _BLOCKS[:1], runner=slow)
        release.set()
        assert (await first).ok
        # The lock is free again afterwards.
        assert (await us.run_sync(tmp_path, _BLOCKS[:1], runner=slow)).ok

    asyncio.run(go())


def test_the_lock_is_released_when_the_runner_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))

    async def boom(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        raise OSError("no exec")

    async def go() -> None:
        with pytest.raises(OSError):
            await us.run_sync(tmp_path, _BLOCKS[:1], runner=boom)
        assert not us.is_running()

    asyncio.run(go())


# --- 6. the output tail -------------------------------------------------------------------


def test_the_output_tail_is_the_last_200_lines(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    text = "".join(f"line {i}\n" for i in range(500)) + "  ✓ umbrella done\n"

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        return us.RunOutput(exit_code=0, output=text, timed_out=False)

    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS[:1], runner=runner))
    assert result.ok
    assert len(result.output_tail) == 200
    assert result.output_tail[0] == "line 301" and result.output_tail[-1] == "  ✓ umbrella done"


def test_the_home_folder_at_the_start_of_a_path_is_masked():
    assert us._mask_home("/home/alice/work/x", "/home/alice") == "~/work/x"


def test_a_folder_whose_name_only_starts_with_home_is_not_masked():
    assert us._mask_home("/home/alice2/work/x", "/home/alice") == "/home/alice2/work/x"


def test_every_home_folder_on_a_line_is_masked():
    line = "rsync /home/alice/a -> /home/alice/b"
    assert us._mask_home(line, "/home/alice") == "rsync ~/a -> ~/b"


def test_the_output_tail_masks_the_home_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    monkeypatch.setattr(us.Path, "home", classmethod(lambda cls: Path("/home/alice")))

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        return us.RunOutput(
            exit_code=0,
            output="  ↑ /home/alice/work/crab-sbatchman\n  ✓ umbrella done\n",
            timed_out=False,
        )

    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS[:1], runner=runner))
    assert result.ok
    assert result.output_tail == ["  ↑ ~/work/crab-sbatchman", "  ✓ umbrella done"]


# --- routes -------------------------------------------------------------------------------


@pytest.fixture
def umbrella(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.delenv("CRAB_PATH_WRAPPERS", raising=False)
    home = tmp_path / "nowhere" / "CRAB"
    home.mkdir(parents=True)
    monkeypatch.setattr(paths, "crab_home", lambda: home)
    root = make_umbrella(tmp_path / "umb")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    monkeypatch.setattr(us, "config_file", lambda: tmp_path / "cfg" / "remotes-config.toml")
    monkeypatch.setattr(us, "missing_tool", lambda: "")
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    return root


def _client(tmp_path: Path):
    app = create_app(Settings(config_dir=tmp_path / "app-cfg", data_dir=tmp_path / "data"))
    return auth_client(app)


def test_get_without_a_sync_block_is_not_ready_with_the_reason(tmp_path: Path, umbrella: Path):
    with _client(tmp_path) as client:
        body = client.get("/api/umbrella/sync").json()
    assert body["ready"] is False
    assert "--sync-cluster" in body["reason"] and body["blocks"] == []


def test_get_with_a_sync_block_lists_it(tmp_path: Path, umbrella: Path):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))
    with _client(tmp_path) as client:
        body = client.get("/api/umbrella/sync").json()
    assert body["ready"] is True
    assert body["blocks"] == [{"cluster": "leonardo", "alias": "umbrella", "remote": "~/crab"}]


def test_get_when_rsync_or_sbatchman_is_missing_is_not_ready(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))
    monkeypatch.setattr(us, "missing_tool", lambda: "rsync is not installed on this machine.")
    with _client(tmp_path) as client:
        body = client.get("/api/umbrella/sync").json()
    assert body["ready"] is False and "rsync" in body["reason"]
    assert body["blocks"] == [{"cluster": "leonardo", "alias": "umbrella", "remote": "~/crab"}]


def test_post_runs_the_sync_and_returns_a_verdict_per_block(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))
    seen: list[us.CommandSpec] = []

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        seen.append(spec)
        return us.RunOutput(
            exit_code=0, output="  ↑ umbrella\n  ✓ umbrella done\n", timed_out=False
        )

    monkeypatch.setattr(us, "RUNNER", runner)
    with _client(tmp_path) as client:
        resp = client.post("/api/umbrella/sync")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True and body["exit_code"] == 0
    assert body["blocks"] == [
        {"alias": "umbrella", "cluster": "leonardo", "ok": True, "detail": ""}
    ]
    assert body["output_tail"] == ["  ↑ umbrella", "  ✓ umbrella done"]
    assert isinstance(body["seconds"], float)
    assert seen[0].cwd == umbrella


def test_post_reports_a_failed_block_even_though_the_exit_code_is_zero(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        return us.RunOutput(
            exit_code=0, output="  ✗ umbrella failed (rsync exit 255)\n", timed_out=False
        )

    monkeypatch.setattr(us, "RUNNER", runner)
    with _client(tmp_path) as client:
        body = client.post("/api/umbrella/sync").json()
    assert body["ok"] is False and body["exit_code"] == 0
    assert body["blocks"][0]["ok"] is False and "255" in body["blocks"][0]["detail"]


def test_post_without_a_sync_block_is_refused_with_the_reason(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        raise AssertionError("nothing may run without a sync block")

    monkeypatch.setattr(us, "RUNNER", runner)
    with _client(tmp_path) as client:
        resp = client.post("/api/umbrella/sync")
    assert resp.status_code == 422
    assert "--sync-cluster" in resp.json()["message"]


def test_post_while_a_sync_runs_answers_409(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))
    lock = asyncio.Lock()
    asyncio.run(lock.acquire())
    monkeypatch.setattr(us, "_LOCK", lock)
    with _client(tmp_path) as client:
        resp = client.post("/api/umbrella/sync")
        status = client.get("/api/umbrella/sync").json()
    assert resp.status_code == 409 and resp.json()["code"] == "conflict"
    assert status["running"] is True


# --- 7. no umbrella -----------------------------------------------------------------------


def test_no_umbrella_gives_the_same_error_as_the_other_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.delenv("CRAB_UMBRELLA_ROOT", raising=False)
    monkeypatch.delenv("CRAB_PATH_WRAPPERS", raising=False)
    home = tmp_path / "nowhere" / "CRAB"
    home.mkdir(parents=True)
    monkeypatch.setattr(paths, "crab_home", lambda: home)
    with _client(tmp_path) as client:
        listed = client.get("/api/umbrella/jobs-files")
        got = client.get("/api/umbrella/sync")
        posted = client.post("/api/umbrella/sync")
    assert listed.status_code == got.status_code == posted.status_code == 422
    assert got.json() == listed.json() == posted.json()


# --- review fixes: one run per pair, statuses, process handling ---------------------------


def write_toml(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def _pair(alias: str, local: Path | str, remote: str = "~/x") -> str:
    return f'\n[[clusters.sync_dirs]]\nalias = "{alias}"\nlocal = "{local}"\nremote = "{remote}"\n'


def _cluster(name: str | None) -> str:
    named = f'name = "{name}"\n' if name else ""
    return f'\n[[clusters]]\n{named}host = "login.example.org"\nuser = "alice"\n'


def test_the_cross_product_config_runs_two_single_pairs_and_never_the_other_folder(
    tmp_path: Path,
):
    root, other = tmp_path / "umb", tmp_path / "CRAB"
    root.mkdir()
    other.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo")
        + _pair("umbrella", root, "~/a")
        + _pair("crab", other, "~/CRAB")
        + _cluster("naxos")
        + _pair("crab", root, "~/b"),
    )
    status = us.sync_status(root, config)
    assert status.ready, status.reason
    assert status.blocks == [
        us.SyncBlock(cluster="leonardo", alias="umbrella", remote="~/a"),
        us.SyncBlock(cluster="naxos", alias="crab", remote="~/b"),
    ]


def test_two_clusters_entries_sharing_a_name_refuse_when_the_other_one_pushes_elsewhere(
    tmp_path: Path,
):
    root, other = tmp_path / "umb", tmp_path / "old"
    root.mkdir()
    other.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo")
        + _pair("umbrella", root)
        + _cluster("leonardo")
        + _pair("umbrella", other, "~/old"),
    )
    status = us.sync_status(root, config)
    assert not status.ready
    assert str(other) in status.reason and "--replace-sync" in status.reason


def test_two_blocks_with_the_same_alias_on_one_cluster_refuse_when_one_pushes_elsewhere(
    tmp_path: Path,
):
    root, other = tmp_path / "umb", tmp_path / "old"
    root.mkdir()
    other.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo") + _pair("umbrella", root) + _pair("umbrella", other, "~/old"),
    )
    status = us.sync_status(root, config)
    assert not status.ready
    assert str(other) in status.reason and "leonardo" in status.reason


def test_a_block_for_a_folder_that_does_not_exist_is_not_pushed_so_it_does_not_refuse(
    tmp_path: Path,
):
    root = tmp_path / "umb"
    root.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo") + _pair("umbrella", root) + _pair("umbrella", tmp_path / "gone"),
    )
    assert us.sync_status(root, config).ready


def test_two_blocks_of_this_umbrella_for_one_pair_count_twice(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo") + _pair("umbrella", root, "~/a") + _pair("umbrella", root, "~/b"),
    )
    status = us.sync_status(root, config)
    assert status.ready
    assert status.blocks == [us.SyncBlock("leonardo", "umbrella", "~/a", count=2)]


def test_a_cluster_without_a_name_is_not_runnable_and_there_is_no_host_fallback(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = write_toml(tmp_path / "remotes-config.toml", _cluster(None) + _pair("umbrella", root))
    status = us.sync_status(root, config)
    assert not status.ready
    assert "`name`" in status.reason and status.blocks == []


def test_a_block_without_an_alias_is_not_runnable(tmp_path: Path):
    root = tmp_path / "umb"
    root.mkdir()
    config = write_toml(
        tmp_path / "remotes-config.toml",
        _cluster("leonardo") + f'\n[[clusters.sync_dirs]]\nlocal = "{root}"\nremote = "~/x"\n',
    )
    status = us.sync_status(root, config)
    assert not status.ready and "`alias`" in status.reason and "?" not in status.reason


def test_each_pair_runs_on_its_own_and_its_verdict_comes_from_its_own_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    calls: list[tuple[list[str], float]] = []

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        calls.append((spec.argv, timeout))
        if "leonardo" in spec.argv:
            return us.RunOutput(0, "  ✓ umbrella done\n", False)
        return us.RunOutput(0, "  ✗ umbrella failed (rsync exit 255)\n", False)

    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS, runner=runner, timeout=100))
    assert [(c[0][5], c[0][7]) for c in calls] == [("leonardo", "umbrella"), ("naxos", "umbrella")]
    assert calls[1][1] < calls[0][1] <= 100  # one overall budget, shared
    assert not result.ok and "1 of 2" in result.message
    assert [(b.cluster, b.ok) for b in result.blocks] == [("leonardo", True), ("naxos", False)]
    assert "255" in result.blocks[1].detail
    assert result.exit_code == 0
    assert "--- naxos / umbrella ---" in result.output_tail


def test_after_a_timeout_the_remaining_pairs_do_not_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    calls: list[list[str]] = []

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        calls.append(spec.argv)
        return us.RunOutput(None, "", True)

    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS, runner=runner, timeout=9))
    assert len(calls) == 1
    assert "timed out" in result.message and not result.ok
    assert [b.ok for b in result.blocks] == [False, False]
    assert "time budget used up" in result.blocks[1].detail


def test_a_child_that_exits_while_its_pipe_stays_open_is_not_waited_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    kills: list[tuple[int, int]] = []

    async def go() -> tuple[us.RunOutput, float]:
        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            return FakeProc("  ✓ umbrella done\n".encode(), exit_code=0, close_pipe=False)

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(us.os, "killpg", lambda pid, sig: kills.append((pid, sig)))
        started = asyncio.get_running_loop().time()
        out = await us.run_process(_spec(tmp_path), 5.0, grace=0.05)
        return out, asyncio.get_running_loop().time() - started

    out, took = asyncio.run(go())
    assert out.exit_code == 0 and not out.timed_out and "✓ umbrella done" in out.output
    assert took < 2
    # The child had exited (and may be reaped): nothing is signalled.
    assert kills == []


def test_a_cancelled_run_kills_the_group_of_its_child(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    kills: list[tuple[int, int]] = []

    async def go() -> None:
        proc = FakeProc(exit_code=None)

        def killpg(pid: int, sig: int) -> None:
            kills.append((pid, sig))
            proc.die(-sig)

        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            return proc

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(us.os, "killpg", killpg)
        task = asyncio.create_task(us.run_process(_spec(tmp_path), 60.0, grace=0.05))
        await asyncio.sleep(0.1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert us._CHILD is None

    asyncio.run(go())
    assert kills == [(424242, signal.SIGTERM)]


def test_stop_running_stops_the_child_and_starts_no_further_pair(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    monkeypatch.setattr(us, "_ABORTED", False)
    kills: list[tuple[int, int]] = []
    started: list[tuple[str, ...]] = []

    async def go() -> us.SyncRun:
        proc = FakeProc(exit_code=None)

        def killpg(pid: int, sig: int) -> None:
            kills.append((pid, sig))
            proc.die(-sig)

        async def fake_exec(*argv: str, **kwargs: Any) -> FakeProc:
            started.append(argv)
            return proc

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        monkeypatch.setattr(us.os, "killpg", killpg)
        task = asyncio.create_task(us.run_sync(tmp_path, _BLOCKS, timeout=60))
        for _ in range(200):
            if us._CHILD is not None:
                break
            await asyncio.sleep(0.01)
        else:
            raise AssertionError("the sync never started its child")
        await us.stop_running(grace=0.05)
        return await task

    result = asyncio.run(go())
    assert kills == [(424242, signal.SIGTERM)]
    assert len(started) == 1
    assert not result.ok and "shutting down" in result.message
    assert [b.detail for b in result.blocks] == ["stopped", "stopped"]


def test_stop_running_does_nothing_when_no_sync_runs():
    asyncio.run(us.stop_running(grace=0.05))


def test_app_shutdown_calls_stop_running_for_a_sync_with_no_request_in_flight(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    stopped: list[bool] = []

    async def fake_stop() -> None:
        stopped.append(True)

    monkeypatch.setattr(us, "stop_running", fake_stop)
    with _client(tmp_path):
        assert stopped == []
    assert stopped == [True]


def test_post_with_a_missing_tool_is_409_sbatchman_missing(
    tmp_path: Path, umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    write_config(tmp_path / "cfg" / "remotes-config.toml", ("leonardo", str(umbrella), "~/crab"))
    monkeypatch.setattr(us, "missing_tool", lambda: "rsync is not installed on this machine.")
    with _client(tmp_path) as client:
        resp = client.post("/api/umbrella/sync")
    assert resp.status_code == 409
    assert resp.json()["code"] == "sbatchman_missing" and "rsync" in resp.json()["message"]


def test_more_done_lines_than_blocks_fails_the_pair():
    verdict = us.parse_verdict("  ✓ umbrella done\n  ✓ umbrella done\n", 0, _BLOCKS[0])
    assert not verdict.ok
    assert verdict.detail == "pushed more folders than expected; check remotes-config.toml"


def test_a_pair_is_not_started_when_less_than_the_kill_grace_is_left(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(us, "sbatchman_binary", lambda: Path("/venv/bin/sbatchman"))
    calls: list[float] = []

    async def runner(spec: us.CommandSpec, timeout: float) -> us.RunOutput:
        calls.append(timeout)
        return us.RunOutput(0, "  ✓ umbrella done\n", False)

    short = us.KILL_GRACE_SECONDS - 1
    result = asyncio.run(us.run_sync(tmp_path, _BLOCKS, runner=runner, timeout=short))
    assert calls == [] and not result.ok
    assert [b.detail for b in result.blocks] == ["not started: time budget used up"] * 2
