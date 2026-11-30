"""The Configs tab's backend: read, validate, edit and extend the umbrella's configs template
(``configs/clusters.yaml``). Every umbrella is a ``tmp_path`` folder holding a copy of a fixture
template in ``tests/fixtures/umbrella``; nothing touches a real clone or a real SbatchMan."""

from __future__ import annotations

import dataclasses
import shutil
import sys
import types
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")
pytest.importorskip("ruamel.yaml", reason="web extra not installed")

from conftest import auth_client  # noqa: E402
from crab import paths  # noqa: E402
from crab.web import umbrella_local  # noqa: E402
from crab.web.server import create_app  # noqa: E402
from crab.web.settings import Settings  # noqa: E402

FIXTURES = Path(__file__).parent / "fixtures" / "umbrella"

# The keys of SbatchMan 2.0.4's `SlurmConfig` that a configs file can set (`cluster_name` and
# `template_path` are filled by the loader, not by the file).
SLURM_KEYS = [
    "name",
    "scheduler",
    "env",
    "modules",
    "partition",
    "nodes",
    "ntasks",
    "tasks_per_node",
    "cpus_per_task",
    "mem",
    "account",
    "time",
    "gpus",
    "constraint",
    "nodelist",
    "exclude",
    "qos",
    "reservation",
    "exclusive",
    "custom_headers",
]


def make_umbrella(root: Path, *, template: str = "clusters.yaml") -> Path:
    (root / "benchmarks" / "blink").mkdir(parents=True)
    (root / "configs").mkdir()
    shutil.copy(FIXTURES / template, root / "configs" / template)
    return root


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("CRAB_UMBRELLA_ROOT", raising=False)
    monkeypatch.delenv("CRAB_PATH_WRAPPERS", raising=False)
    home = tmp_path / "nowhere" / "CRAB"
    home.mkdir(parents=True)
    monkeypatch.setattr(paths, "crab_home", lambda: home)


@pytest.fixture
def umbrella(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_umbrella(tmp_path / "u")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    return root


def _fake_sbatchman(monkeypatch: pytest.MonkeyPatch, keys: list[str] | None) -> None:
    """Stand in for ``sbatchman.schedulers.slurm`` (the true boundary): a dataclass with the
    given fields, or no module at all when ``keys`` is None."""
    name = "sbatchman.schedulers.slurm"
    if keys is None:
        monkeypatch.setitem(sys.modules, name, None)  # import raises ImportError
        return
    module = types.ModuleType(name)
    cls = dataclasses.make_dataclass(
        "SlurmConfig", [(k, Any, dataclasses.field(default=None)) for k in keys]
    )
    cls.__module__ = name
    module.SlurmConfig = cls  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, name, module)


@pytest.fixture
def slurm(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_sbatchman(monkeypatch, SLURM_KEYS)


def _client(tmp_path: Path):
    app = create_app(Settings(config_dir=tmp_path / "cfg", data_dir=tmp_path / "data"))
    return auth_client(app)


def _read(root: Path):
    found = umbrella_local.find_umbrella()
    assert found.ok
    return umbrella_local.read_configs(found)


# --- reading the template ----------------------------------------------------------------


def test_reads_the_template_shape(umbrella: Path, slurm: None):
    state = _read(umbrella)
    assert state.exists and not state.error
    assert state.path == "configs/clusters.yaml"
    assert state.variables_nodes == [1, 2, 4, 8, 16]
    assert [c.name for c in state.clusters] == ["alpha"]
    alpha = state.clusters[0]
    assert alpha.scheduler == "slurm"
    run, qe = alpha.configs
    assert (run.index, run.name, run.nodes) == (0, "crab_run_{nodes}", "{nodes}")
    assert run.modules == ["gcc/12.2.0", "openmpi/4.1.6"]
    assert run.gpus is None and run.exclusive is None and run.time is None
    assert qe.exclusive is True and qe.gpus == "4"
    assert qe.modules == ["profile/chem-phys", "quantum-espresso"]


def test_the_shared_defaults_are_shown_and_their_tokens_marked(umbrella: Path, slurm: None):
    defaults = {d.key: d for d in _read(umbrella).clusters[0].defaults}
    assert defaults["account"].value == "<YOUR_ACCOUNT>" and defaults["account"].token
    assert defaults["qos"].token and defaults["partition"].token
    assert defaults["time"].value == "00:30:00" and not defaults["time"].token
    assert defaults["tasks_per_node"].value == "4"
    env = defaults["env"]
    assert env.token and env.value.splitlines()[0] == "PATH=<CRAB_DIR>/.venv/bin:$PATH"


def test_a_config_value_with_a_token_is_locked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slurm: None
):
    root = make_umbrella(tmp_path / "u")
    path = root / "configs" / "clusters.yaml"
    path.write_text(
        path.read_text().replace(
            '      nodes: "{nodes}"\n      modules:\n        - "gcc/12.2.0"',
            '      nodes: "{nodes}"\n      partition: "<SLURM_PARTITION>"\n'
            '      modules:\n        - "gcc/12.2.0"\n        - "<CRAB_DIR>/mod"',
        )
    )
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    run = _read(root).clusters[0].configs[0]
    assert run.partition == "<SLURM_PARTITION>"
    assert set(run.locked) == {"partition", "modules"}


def test_keys_outside_the_managed_set_are_listed_read_only(umbrella: Path, slurm: None):
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(
        path.read_text().replace(
            "      exclusive: true\n", '      exclusive: true\n      mem: "8G"\n'
        )
    )
    qe = _read(umbrella).clusters[0].configs[1]
    assert qe.other_keys == ["mem"]


def test_the_old_single_template_reads_the_same_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slurm: None
):
    root = make_umbrella(tmp_path / "u", template="leonardo.yaml")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    state = _read(root)
    assert state.path == "configs/leonardo.yaml"
    assert [c.name for c in state.clusters] == ["alpha"]
    assert state.clusters[0].configs[0].modules == ["gcc/12.2.0"]
    assert state.variables_nodes == [1, 2]


def test_a_template_that_is_not_there_reads_as_missing(tmp_path: Path):
    root = tmp_path / "u"
    (root / "configs").mkdir(parents=True)
    ghost = umbrella_local.Umbrella(
        ok=True,
        root=root,
        template=root / "configs" / "clusters.yaml",
        configs_ref="../../.local/configs.yaml",
    )
    state = umbrella_local.read_configs(ghost)
    assert not state.exists and state.clusters == [] and state.revision == ""


def test_a_template_that_is_not_yaml_reports_the_error(umbrella: Path, slurm: None):
    (umbrella / "configs" / "clusters.yaml").write_text("alpha: [unclosed\n")
    state = _read(umbrella)
    assert state.exists and state.clusters == []
    assert "not valid YAML" in state.error


def test_the_revision_changes_with_the_file(umbrella: Path, slurm: None):
    before = _read(umbrella).revision
    assert before and _read(umbrella).revision == before
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(path.read_text() + "# more\n")
    assert _read(umbrella).revision != before


# --- validating what the file says -------------------------------------------------------


def test_an_unknown_key_is_a_problem(umbrella: Path, slurm: None):
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(
        path.read_text().replace(
            "      exclusive: true\n", "      exclusive: true\n      gpu_count: 4\n"
        )
    )
    problems = _read(umbrella).problems
    assert any("crab_qe_{nodes}" in p and "gpu_count" in p for p in problems)


def test_a_config_name_with_nodes_needs_the_variable(umbrella: Path, slurm: None):
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(path.read_text().replace("variables:\n  nodes: [1, 2, 4, 8, 16]\n", ""))
    state = _read(umbrella)
    assert state.variables_nodes is None
    assert any("variables.nodes" in p for p in state.problems)


def test_a_good_template_has_no_problems(umbrella: Path, slurm: None):
    state = _read(umbrella)
    assert state.problems == [] and state.notice == ""


def test_two_configs_with_one_name_are_a_problem(umbrella: Path, slurm: None):
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(path.read_text().replace('"crab_qe_{nodes}"', '"crab_run_{nodes}"'))
    assert any("crab_run_{nodes}" in p and "twice" in p for p in _read(umbrella).problems)


def test_without_sbatchman_the_keys_are_not_checked_and_a_notice_says_so(
    umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    _fake_sbatchman(monkeypatch, None)
    path = umbrella / "configs" / "clusters.yaml"
    path.write_text(
        path.read_text().replace(
            "      exclusive: true\n", "      exclusive: true\n      gpu_count: 4\n"
        )
    )
    state = _read(umbrella)
    assert "SbatchMan" in state.notice and "not checked" in state.notice
    assert state.allowed_keys == {}
    assert not any("gpu_count" in p for p in state.problems)


def test_the_allowed_keys_come_from_the_scheduler_module(umbrella: Path, slurm: None):
    allowed = _read(umbrella).allowed_keys
    assert set(allowed) == {"slurm"}
    assert "partition" in allowed["slurm"] and "gpus" in allowed["slurm"]
    assert "cluster_name" not in allowed["slurm"] and "template_path" not in allowed["slurm"]


def test_the_real_sbatchman_allows_the_managed_fields():
    pytest.importorskip("sbatchman.schedulers.slurm", reason="SbatchMan is not installed")
    keys = umbrella_local.allowed_config_keys("slurm")
    assert keys is not None
    for field in (
        "name",
        "nodes",
        "gpus",
        "time",
        "exclusive",
        "modules",
        "env",
        "partition",
        "qos",
    ):
        assert field in keys


# --- the route ---------------------------------------------------------------------------


def test_get_configs_returns_the_state(tmp_path: Path, umbrella: Path, slurm: None):
    response = _client(tmp_path).get("/api/umbrella/configs")
    assert response.status_code == 200
    body = response.json()
    assert body["exists"] is True and body["path"] == "configs/clusters.yaml"
    assert body["variables_nodes"] == [1, 2, 4, 8, 16]
    assert body["clusters"][0]["name"] == "alpha"
    assert body["clusters"][0]["configs"][1]["gpus"] == "4"
    assert body["clusters"][0]["configs"][0]["locked"] == []
    assert body["clusters"][0]["defaults"][0] == {
        "key": "account",
        "value": "<YOUR_ACCOUNT>",
        "token": True,
    }
    assert body["allowed_keys"]["slurm"] and body["revision"]


def test_get_configs_outside_an_umbrella_is_refused_with_the_reason(tmp_path: Path):
    response = _client(tmp_path).get("/api/umbrella/configs")
    assert response.status_code == 422
    assert "source env.sh" in response.text
