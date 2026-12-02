"""The local umbrella clone: discovery (``web/umbrella_local.py``) and the ``/api/umbrella``
routes that list, read and write jobs files. Every umbrella is a ``tmp_path`` folder; nothing
touches a real clone."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from conftest import auth_client  # noqa: E402
from crab import paths  # noqa: E402
from crab.web import umbrella_local  # noqa: E402
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402

_JOBS = 'configs: ../../configs/clusters.yaml\njobs:\n  - tag: "demo"\n    config: crab_run_1\n'

_CLUSTERS = """\
# the template
include_variables: ../.local/site.yaml
variables:
  nodes: [1, 2]

leonardo:
  scheduler: slurm
  default_conf:
    account: "{account}"
  configs:
    - name: "crab_run_{nodes}"
      nodes: "{nodes}"
    - name: "crab_qe_{nodes}"
      nodes: "{nodes}"

naxos:
  scheduler: slurm
  configs:
    - name: "crab_run_{nodes}"
    - name: "naxos_big"
"""


def make_umbrella(root: Path, *, template: str = "clusters.yaml", text: str = _CLUSTERS) -> Path:
    (root / "benchmarks" / "blink").mkdir(parents=True)
    (root / "configs").mkdir()
    (root / "configs" / template).write_text(text)
    return root


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """No umbrella variable leaks in, and the CRAB home is a folder that is not an umbrella."""
    monkeypatch.delenv("CRAB_UMBRELLA_ROOT", raising=False)
    monkeypatch.delenv("CRAB_PATH_WRAPPERS", raising=False)
    home = tmp_path / "nowhere" / "CRAB"
    home.mkdir(parents=True)
    monkeypatch.setattr(paths, "crab_home", lambda: home)


def _client(tmp_path: Path):
    app = create_app(Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data"))
    return auth_client(app)


# --- discovery ---------------------------------------------------------------------------


def test_the_explicit_root_wins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    explicit = make_umbrella(tmp_path / "explicit")
    other = make_umbrella(tmp_path / "other")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(explicit))
    monkeypatch.setenv("CRAB_PATH_WRAPPERS", str(other / "crab-wrappers"))
    found = umbrella_local.find_umbrella()
    assert found.ok and found.root == explicit


def test_the_wrappers_folder_parent_is_next(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    via_wrappers = make_umbrella(tmp_path / "via-wrappers")
    home = make_umbrella(tmp_path / "via-home")
    monkeypatch.setattr(paths, "crab_home", lambda: home / "CRAB")
    monkeypatch.setenv(
        "CRAB_PATH_WRAPPERS",
        os.pathsep.join([str(via_wrappers / "crab-wrappers"), str(tmp_path / "second")]),
    )
    assert umbrella_local.find_umbrella().root == via_wrappers


def test_the_crab_home_parent_is_the_last_resort(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    home = make_umbrella(tmp_path / "via-home")
    monkeypatch.setattr(paths, "crab_home", lambda: home / "CRAB")
    monkeypatch.setenv("CRAB_PATH_WRAPPERS", str(tmp_path / "elsewhere" / "wrappers"))
    assert umbrella_local.find_umbrella().root == home


def test_an_explicit_root_that_is_not_an_umbrella_does_not_fall_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    fallback = make_umbrella(tmp_path / "fallback")
    monkeypatch.setattr(paths, "crab_home", lambda: fallback / "CRAB")
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(empty))
    found = umbrella_local.find_umbrella()
    assert not found.ok
    assert "CRAB_UMBRELLA_ROOT" in found.reason and str(empty) in found.reason


def test_not_an_umbrella_says_where_to_start_crab_web():
    found = umbrella_local.find_umbrella()
    assert not found.ok and found.root is None
    assert "source env.sh" in found.reason


def test_a_relative_explicit_root_is_reported_not_raised(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", "relative/umbrella")
    found = umbrella_local.find_umbrella()
    assert not found.ok and "relative path" in found.reason


def test_benchmarks_without_a_template_is_not_an_umbrella(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u")
    (root / "configs" / "clusters.yaml").unlink()
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    assert not umbrella_local.find_umbrella().ok


def test_clusters_yaml_gets_the_template_configs_ref(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    found = umbrella_local.find_umbrella()
    assert found.template == root / "configs" / "clusters.yaml"
    assert found.configs_ref == "../../configs/clusters.yaml"


def test_an_old_umbrella_with_leonardo_yaml_keeps_its_own_ref(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u", template="leonardo.yaml")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    found = umbrella_local.find_umbrella()
    assert found.template == root / "configs" / "leonardo.yaml"
    assert found.configs_ref == "../../configs/leonardo.yaml"


def test_the_one_other_template_is_used_and_two_others_are_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u", template="naxos.yaml")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    assert umbrella_local.find_umbrella().configs_ref == "../../configs/naxos.yaml"
    (root / "configs" / "other.yaml").write_text(_CLUSTERS)
    assert not umbrella_local.find_umbrella().ok


# --- the info route ----------------------------------------------------------------------


def test_info_lists_folders_and_config_names_per_cluster(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u")
    (root / "benchmarks" / "qe").mkdir()
    (root / "benchmarks" / ".hidden").mkdir()
    (root / "benchmarks" / "parser.py").write_text("")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    body = _client(tmp_path).get("/api/umbrella").json()
    assert body["ok"] is True
    assert body["root"] == str(root)
    assert body["template"] == "configs/clusters.yaml"
    assert body["configs_ref"] == "../../configs/clusters.yaml"
    assert body["benchmarks"] == ["blink", "qe"]
    assert body["clusters"] == [
        {"name": "leonardo", "configs": ["crab_run_{nodes}", "crab_qe_{nodes}"]},
        {"name": "naxos", "configs": ["crab_run_{nodes}", "naxos_big"]},
    ]
    assert body["configs_names"] == ["crab_run_{nodes}", "crab_qe_{nodes}", "naxos_big"]


def test_info_for_a_template_that_is_not_yaml_has_no_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    root = make_umbrella(tmp_path / "u", text="leonardo: [unclosed\n")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    body = _client(tmp_path).get("/api/umbrella").json()
    assert body["ok"] is True and body["clusters"] == [] and body["configs_names"] == []


def test_info_outside_an_umbrella_is_ok_false_with_the_reason(tmp_path: Path):
    response = _client(tmp_path).get("/api/umbrella")
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False and "source env.sh" in body["reason"]
    assert body["benchmarks"] == [] and body["configs_names"] == []


def test_the_jobs_file_routes_refuse_outside_an_umbrella(tmp_path: Path):
    client = _client(tmp_path)
    assert client.get("/api/umbrella/jobs-files").status_code == 422
    posted = client.post("/api/umbrella/jobs-files", json={"folder": "blink", "yaml": _JOBS})
    assert posted.status_code == 422
    assert "source env.sh" in posted.json()["message"]


# --- list, read, write -------------------------------------------------------------------


@pytest.fixture
def umbrella(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_umbrella(tmp_path / "umb")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    return root


def test_write_then_list_then_read(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    posted = client.post(
        "/api/umbrella/jobs-files",
        json={"folder": "blink", "name": "My First Run", "yaml": _JOBS},
    )
    assert posted.status_code == 200, posted.text
    body = posted.json()
    assert body["file"] == "my-first-run.yaml"
    assert body["relative_path"] == "benchmarks/blink/my-first-run.yaml"
    assert body["path"] == str(umbrella / "benchmarks" / "blink" / "my-first-run.yaml")
    assert body["new_folder"] is False
    assert (umbrella / "benchmarks" / "blink" / "my-first-run.yaml").read_text() == _JOBS

    listed = client.get("/api/umbrella/jobs-files").json()
    assert listed == [{"folder": "blink", "file": "my-first-run.yaml", "size": len(_JOBS)}]
    read = client.get("/api/umbrella/jobs-files/blink/my-first-run.yaml").json()
    assert read == {"folder": "blink", "file": "my-first-run.yaml", "text": _JOBS}


def test_a_new_folder_is_created(tmp_path: Path, umbrella: Path):
    posted = _client(tmp_path).post(
        "/api/umbrella/jobs-files", json={"folder": "newbench", "name": "x", "yaml": _JOBS}
    )
    assert posted.status_code == 200 and posted.json()["new_folder"] is True
    assert (umbrella / "benchmarks" / "newbench" / "x.yaml").is_file()


def test_an_existing_file_is_409_and_stays_until_overwrite(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    target = umbrella / "benchmarks" / "blink" / "run.yaml"
    target.write_text("jobs: []\n")
    body = {"folder": "blink", "name": "run", "yaml": _JOBS}
    refused = client.post("/api/umbrella/jobs-files", json=body)
    assert refused.status_code == 409 and refused.json()["code"] == "conflict"
    assert target.read_text() == "jobs: []\n"
    replaced = client.post("/api/umbrella/jobs-files", json={**body, "overwrite": True})
    assert replaced.status_code == 200
    assert target.read_text() == _JOBS


def test_a_write_leaves_no_temp_file(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    body = {"folder": "blink", "name": "run", "yaml": _JOBS}
    client.post("/api/umbrella/jobs-files", json=body)
    client.post("/api/umbrella/jobs-files", json=body)  # the 409 path
    assert sorted(p.name for p in (umbrella / "benchmarks" / "blink").iterdir()) == ["run.yaml"]


@pytest.mark.parametrize("folder", ["../etc", "a/b", ".hidden", "", "..", "x" * 61, "a b"])
def test_a_bad_folder_is_refused_and_nothing_is_written(
    tmp_path: Path, umbrella: Path, folder: str
):
    posted = _client(tmp_path).post(
        "/api/umbrella/jobs-files", json={"folder": folder, "name": "x", "yaml": _JOBS}
    )
    assert posted.status_code in (404, 405, 422), posted.status_code
    assert not (umbrella / "etc").exists()
    assert sorted(p.name for p in (umbrella / "benchmarks").iterdir()) == ["blink"]


def test_a_folder_that_is_a_symlink_out_of_the_clone_is_refused(tmp_path: Path, umbrella: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (umbrella / "benchmarks" / "escape").symlink_to(outside, target_is_directory=True)
    client = _client(tmp_path)
    posted = client.post(
        "/api/umbrella/jobs-files", json={"folder": "escape", "name": "x", "yaml": _JOBS}
    )
    assert posted.status_code == 422
    assert list(outside.iterdir()) == []
    (outside / "x.yaml").write_text(_JOBS)
    assert client.get("/api/umbrella/jobs-files/escape/x.yaml").status_code == 422
    assert all(f["folder"] != "escape" for f in client.get("/api/umbrella/jobs-files").json())
    assert "escape" not in client.get("/api/umbrella").json()["benchmarks"]


def test_a_file_that_is_a_symlink_out_of_the_clone_is_refused(tmp_path: Path, umbrella: Path):
    outside = tmp_path / "outside.yaml"
    outside.write_text("secret: 1\n")
    link = umbrella / "benchmarks" / "blink" / "link.yaml"
    link.symlink_to(outside)
    client = _client(tmp_path)
    assert client.get("/api/umbrella/jobs-files/blink/link.yaml").status_code == 422
    assert client.get("/api/umbrella/jobs-files").json() == []
    posted = client.post(
        "/api/umbrella/jobs-files",
        json={"folder": "blink", "name": "link", "yaml": _JOBS, "overwrite": True},
    )
    assert posted.status_code == 422
    assert outside.read_text() == "secret: 1\n"


def test_a_bad_file_name_on_read_is_refused(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    for name in ("x.txt", ".x.yaml", "a%2Fb.yaml", "..%2Fx.yaml"):
        assert client.get(f"/api/umbrella/jobs-files/blink/{name}").status_code in (404, 422), name


def test_reading_a_missing_file_is_404(tmp_path: Path, umbrella: Path):
    response = _client(tmp_path).get("/api/umbrella/jobs-files/blink/none.yaml")
    assert response.status_code == 404 and response.json()["code"] == "not_found"


def test_a_hand_written_file_with_underscores_is_listed_and_readable(
    tmp_path: Path, umbrella: Path
):
    (umbrella / "benchmarks" / "blink" / "r1_baseline.yaml").write_text(_JOBS)
    (umbrella / "benchmarks" / "blink" / "notes.md").write_text("x")
    (umbrella / "benchmarks" / "blink" / "sub").mkdir()
    client = _client(tmp_path)
    assert [f["file"] for f in client.get("/api/umbrella/jobs-files").json()] == [
        "r1_baseline.yaml"
    ]
    assert client.get("/api/umbrella/jobs-files/blink/r1_baseline.yaml").json()["text"] == _JOBS


def test_bad_yaml_and_a_missing_jobs_section_are_refused(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    for text in ("jobs: [unclosed\n", "configs: x\n", "- a\n"):
        posted = client.post(
            "/api/umbrella/jobs-files", json={"folder": "blink", "name": "x", "yaml": text}
        )
        assert posted.status_code == 422, text
        assert "jobs file" in posted.json()["message"]
    assert list((umbrella / "benchmarks" / "blink").iterdir()) == []


def test_the_file_name_is_the_slug_of_the_name(tmp_path: Path, umbrella: Path):
    client = _client(tmp_path)
    for name, expected in (
        ("Blink: noise #2!", "blink-noise-2.yaml"),
        ("../../evil", "evil.yaml"),
        ("  ", "jobs.yaml"),
        ("x" * 200, "x" * 60 + ".yaml"),
    ):
        posted = client.post(
            "/api/umbrella/jobs-files", json={"folder": "blink", "name": name, "yaml": _JOBS}
        )
        assert posted.status_code == 200, name
        assert posted.json()["file"] == expected
        assert (umbrella / "benchmarks" / "blink" / expected).is_file()


def test_an_oversized_jobs_file_is_refused(tmp_path: Path, umbrella: Path):
    big = "jobs:\n" + "  - a\n" * 300_000
    posted = _client(tmp_path).post(
        "/api/umbrella/jobs-files", json={"folder": "blink", "name": "big", "yaml": big}
    )
    assert posted.status_code == 422
    assert not (umbrella / "benchmarks" / "blink" / "big.yaml").exists()
