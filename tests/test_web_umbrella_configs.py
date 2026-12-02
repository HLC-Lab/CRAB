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


def test_the_shared_defaults_are_shown_and_the_site_placeholders_marked(
    umbrella: Path, slurm: None
):
    defaults = {d.key: d for d in _read(umbrella).clusters[0].defaults}
    assert defaults["account"].value == "{account}" and defaults["account"].token
    assert defaults["partition"].value == "gpu_prod" and not defaults["partition"].token
    assert defaults["qos"].value == "normal" and not defaults["qos"].token
    assert defaults["time"].value == "00:30:00" and not defaults["time"].token
    assert defaults["tasks_per_node"].value == "4"
    env = defaults["env"]
    assert env.token and env.value.splitlines()[0] == "PATH={crab_dir}/.venv/bin:$PATH"


def test_a_config_value_with_a_site_placeholder_is_locked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slurm: None
):
    root = make_umbrella(tmp_path / "u")
    path = root / "configs" / "clusters.yaml"
    path.write_text(
        path.read_text().replace(
            '      nodes: "{nodes}"\n      modules:\n        - "gcc/12.2.0"',
            '      nodes: "{nodes}"\n      partition: "{account}"\n'
            '      modules:\n        - "gcc/12.2.0"\n        - "{crab_dir}/mod"',
        )
    )
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    run = _read(root).clusters[0].configs[0]
    assert run.partition == "{account}"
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
        configs_ref="../../configs/clusters.yaml",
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
        "value": "{account}",
        "token": True,
    }
    assert body["allowed_keys"]["slurm"] and body["revision"]


def test_get_configs_outside_an_umbrella_is_refused_with_the_reason(tmp_path: Path):
    response = _client(tmp_path).get("/api/umbrella/configs")
    assert response.status_code == 422
    assert "source env.sh" in response.text


# --- editing the template ----------------------------------------------------------------

CLUSTERS = FIXTURES / "clusters.yaml"


def _template(root: Path) -> Path:
    return root / "configs" / "clusters.yaml"


def _form(entry) -> umbrella_local.ConfigUpdate:
    """What the form sends for a config it did not touch."""
    return umbrella_local.ConfigUpdate(
        index=entry.index,
        name=entry.name,
        nodes=entry.nodes,
        gpus=entry.gpus,
        time=entry.time,
        exclusive=entry.exclusive,
        modules=list(entry.modules),
        env=list(entry.env),
        partition=entry.partition,
        qos=entry.qos,
    )


def _save(root: Path, edit=None, *, new=(), drop=(), variables_nodes=None, cluster="alpha"):
    """Read the template, let ``edit(form)`` change each config's form, and save.

    ``drop`` lists config indexes that are left out (deleted); ``new`` are extra forms."""
    found = umbrella_local.find_umbrella()
    state = umbrella_local.read_configs(found)
    block = next(c for c in state.clusters if c.name == cluster)
    forms = [_form(e) for e in block.configs if e.index not in drop]
    if edit is not None:
        forms = [edit(f) for f in forms]
    update = umbrella_local.ConfigsUpdate(
        revision=state.revision,
        variables_nodes=variables_nodes,
        clusters=[umbrella_local.ClusterUpdate(name=cluster, configs=[*forms, *new])],
    )
    umbrella_local.update_configs(found, update)


def _qe(f):
    return f.name == "crab_qe_{nodes}"


def test_editing_one_config_changes_only_its_lines_and_keeps_every_comment(
    umbrella: Path, slurm: None
):
    before = _template(umbrella).read_text()
    assert before == CLUSTERS.read_text()

    def edit(f):
        if _qe(f):
            return dataclasses.replace(f, gpus="2", modules=["quantum-espresso"])
        return f

    _save(umbrella, edit)
    after = _template(umbrella).read_text()
    assert after == before.replace("      gpus: 4\n", "      gpus: 2\n").replace(
        '        - "profile/chem-phys"\n', ""
    )
    assert [line for line in after.splitlines() if "#" in line] == [
        line for line in before.splitlines() if "#" in line
    ]


def test_a_save_that_changes_nothing_does_not_touch_the_file(umbrella: Path, slurm: None):
    path = _template(umbrella)
    stamp = path.stat().st_mtime_ns
    _save(umbrella)
    assert path.read_text() == CLUSTERS.read_text() and path.stat().st_mtime_ns == stamp


def test_new_values_are_written_in_the_templates_style(umbrella: Path, slurm: None):
    def edit(f):
        if f.name == "crab_run_{nodes}":
            return dataclasses.replace(f, time="01:30:00", exclusive=True, gpus="1", qos="debug")
        return f

    _save(umbrella, edit)
    text = _template(umbrella).read_text()
    assert '      time: "01:30:00"\n' in text and "      gpus: 1\n" in text
    assert "      exclusive: true\n" in text and '      qos: "debug"\n' in text
    run = _read(umbrella).clusters[0].configs[0]
    assert (run.time, run.gpus, run.exclusive, run.qos) == ("01:30:00", "1", True, "debug")


def test_emptying_a_field_removes_its_key(umbrella: Path, slurm: None):
    def edit(f):
        return dataclasses.replace(f, exclusive=None, gpus="", modules=[]) if _qe(f) else f

    _save(umbrella, edit)
    qe = _read(umbrella).clusters[0].configs[1]
    assert qe.exclusive is None and qe.gpus is None and qe.modules == []
    text = _template(umbrella).read_text()
    assert (
        "exclusive: true" not in text and "gpus: 4" not in text and "quantum-espresso" not in text
    )


def test_a_config_can_be_renamed_added_and_removed(umbrella: Path, slurm: None):
    new = umbrella_local.ConfigUpdate(
        index=None,
        name="crab_big_{nodes}",
        nodes="{nodes}",
        time="02:00:00",
        modules=["gcc/12.2.0"],
    )

    def edit(f):
        return dataclasses.replace(f, name="crab_cpu_{nodes}") if f.index == 0 else f

    _save(umbrella, edit, new=[new], drop={1})
    names = [e.name for e in _read(umbrella).clusters[0].configs]
    assert names == ["crab_cpu_{nodes}", "crab_big_{nodes}"]
    text = _template(umbrella).read_text()
    assert "crab_qe" not in text and "# CPU config for Blink." in text


def test_the_node_counts_keep_their_flow_style(umbrella: Path, slurm: None):
    _save(umbrella, variables_nodes=[1, 2, 4])
    text = _template(umbrella).read_text()
    assert "variables:\n  nodes: [1, 2, 4]\n" in text
    assert _read(umbrella).variables_nodes == [1, 2, 4]


@pytest.mark.parametrize(
    ("field", "placeholder", "change"),
    [
        ("partition", "{account}", "debug"),
        ("partition", "{account}", None),
        ("env", "{crab_dir}", ["X=elsewhere"]),
        ("env", "{crab_dir}", []),
    ],
)
def test_a_site_placeholder_value_cannot_be_changed_or_dropped(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    slurm: None,
    field: str,
    placeholder: str,
    change,
):
    root = make_umbrella(tmp_path / "u")
    path = _template(root)
    extra = (
        f'      env:\n        - "{placeholder}"\n'
        if field == "env"
        else f'      {field}: "{placeholder}"\n'
    )
    path.write_text(
        path.read_text().replace(
            '      nodes: "{nodes}"\n      modules:\n        - "gcc/12.2.0"',
            '      nodes: "{nodes}"\n' + extra + '      modules:\n        - "gcc/12.2.0"',
        )
    )
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    text = path.read_text()
    _save(root)  # echoing the placeholder back is fine
    assert path.read_text() == text

    with pytest.raises(umbrella_local.InputError, match=".local/site.yaml"):
        _save(root, lambda f: dataclasses.replace(f, **{field: change}) if f.index == 0 else f)
    assert path.read_text() == text


def test_a_new_value_cannot_hold_a_site_placeholder(umbrella: Path, slurm: None):
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.InputError, match=".local/site.yaml"):
        _save(
            umbrella,
            lambda f: dataclasses.replace(f, partition="{account}") if f.index == 0 else f,
        )
    with pytest.raises(umbrella_local.InputError, match=".local/site.yaml"):
        _save(
            umbrella, lambda f: dataclasses.replace(f, env=["X={crab_dir}"]) if f.index == 0 else f
        )
    assert _template(umbrella).read_text() == text


def test_a_key_the_scheduler_does_not_know_is_refused(
    umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    _fake_sbatchman(monkeypatch, [k for k in SLURM_KEYS if k != "qos"])
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.InputError, match="qos"):
        _save(umbrella, lambda f: dataclasses.replace(f, qos="debug") if f.index == 0 else f)
    assert _template(umbrella).read_text() == text


def test_without_sbatchman_the_keys_are_not_checked_on_save(
    umbrella: Path, monkeypatch: pytest.MonkeyPatch
):
    _fake_sbatchman(monkeypatch, None)
    _save(umbrella, lambda f: dataclasses.replace(f, qos="debug") if f.index == 0 else f)
    assert _read(umbrella).clusters[0].configs[0].qos == "debug"


def test_a_nodes_name_needs_the_variable(umbrella: Path, slurm: None):
    path = _template(umbrella)
    path.write_text(path.read_text().replace("variables:\n  nodes: [1, 2, 4, 8, 16]\n", ""))
    text = path.read_text()
    with pytest.raises(umbrella_local.InputError, match="variables.nodes"):
        _save(umbrella, lambda f: dataclasses.replace(f, time="01:00:00"))
    assert path.read_text() == text
    _save(umbrella, lambda f: dataclasses.replace(f, time="01:00:00"), variables_nodes=[1, 2])
    after = path.read_text()
    assert after.startswith("# TEMPLATE") and "\nvariables:\n  nodes: [1, 2]\n" in after
    assert _read(umbrella).problems == []


def test_a_stale_revision_is_a_conflict(umbrella: Path, slurm: None):
    found = umbrella_local.find_umbrella()
    state = umbrella_local.read_configs(found)
    path = _template(umbrella)
    path.write_text(path.read_text() + "# edited by hand\n")
    update = umbrella_local.ConfigsUpdate(
        revision=state.revision, variables_nodes=None, clusters=[]
    )
    with pytest.raises(umbrella_local.ConflictError):
        umbrella_local.update_configs(found, update)
    assert path.read_text().endswith("# edited by hand\n")


@pytest.mark.parametrize(
    ("change", "match"),
    [
        ({"name": ""}, "name"),
        ({"name": "has space"}, "name"),
        ({"time": "soon"}, "time"),
        ({"time": "1:2"}, "time"),
        ({"nodes": "many"}, "nodes"),
        ({"gpus": "-1"}, "gpus"),
        ({"modules": ["ok", "bad\nline"]}, "modules"),
        ({"env": ["no_equals_is_fine", ""]}, "env"),
        ({"name": "crab_qe_{nodes}"}, "twice"),
    ],
)
def test_bad_field_values_are_refused(umbrella: Path, slurm: None, change: dict, match: str):
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.InputError, match=match):
        _save(umbrella, lambda f: dataclasses.replace(f, **change) if f.index == 0 else f)
    assert _template(umbrella).read_text() == text


def test_time_accepts_days_and_hours(umbrella: Path, slurm: None):
    _save(umbrella, lambda f: dataclasses.replace(f, time="1-12:00:00") if f.index == 0 else f)
    assert _read(umbrella).clusters[0].configs[0].time == "1-12:00:00"


def test_unknown_clusters_and_indexes_are_refused(umbrella: Path, slurm: None):
    found = umbrella_local.find_umbrella()
    state = umbrella_local.read_configs(found)
    forms = [_form(e) for e in state.clusters[0].configs]

    def send(cluster: str, configs):
        update = umbrella_local.ConfigsUpdate(
            revision=state.revision,
            variables_nodes=None,
            clusters=[umbrella_local.ClusterUpdate(name=cluster, configs=configs)],
        )
        umbrella_local.update_configs(found, update)

    with pytest.raises(umbrella_local.InputError, match="no cluster block"):
        send("gamma", forms)
    with pytest.raises(umbrella_local.InputError, match="index"):
        send("alpha", [dataclasses.replace(forms[0], index=9)])
    with pytest.raises(umbrella_local.InputError, match="index"):
        send("alpha", [forms[0], dataclasses.replace(forms[1], index=0)])
    assert _template(umbrella).read_text() == CLUSTERS.read_text()


@pytest.mark.parametrize("nodes", [[], [0], [1, 1], [True], [100001]])
def test_bad_node_counts_are_refused(umbrella: Path, slurm: None, nodes: list):
    with pytest.raises(umbrella_local.InputError, match="node count"):
        _save(umbrella, variables_nodes=nodes)


def test_a_save_leaves_no_temp_file_and_keeps_the_mode(umbrella: Path, slurm: None):
    path = _template(umbrella)
    path.chmod(0o640)
    _save(umbrella, lambda f: dataclasses.replace(f, time="01:00:00") if f.index == 0 else f)
    assert sorted(p.name for p in path.parent.iterdir()) == ["clusters.yaml"]
    assert path.stat().st_mode & 0o777 == 0o640


def test_a_template_symlinked_out_of_configs_is_not_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slurm: None
):
    root = make_umbrella(tmp_path / "u")
    outside = tmp_path / "outside.yaml"
    shutil.move(_template(root), outside)
    _template(root).symlink_to(outside)
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    text = outside.read_text()
    with pytest.raises(umbrella_local.InputError, match="outside"):
        _save(root, lambda f: dataclasses.replace(f, time="01:00:00") if f.index == 0 else f)
    assert outside.read_text() == text and _template(root).is_symlink()


# --- adding a cluster block --------------------------------------------------------------


def _add(root: Path, name: str = "beta", partition: str = "gpu_prod", qos: str = "normal"):
    return umbrella_local.add_cluster(umbrella_local.find_umbrella(), name, partition, qos)


def test_a_cluster_block_is_appended_with_its_site_file(umbrella: Path, slurm: None):
    before = _template(umbrella).read_text()
    site = _add(umbrella)
    assert site == "site/beta.env"
    after = _template(umbrella).read_text()
    assert after.startswith(before)  # nothing before the new block changed
    block = after[len(before) :]
    assert "\nbeta:\n  scheduler: slurm\n" in block
    for line in (
        '    account: "{account}"',
        '    partition: "gpu_prod"',
        '    qos: "normal"',
        '    time: "00:30:00"',
        '      - "PATH={crab_dir}/.venv/bin:$PATH"',
        '      - "CRAB_ROOT={crab_dir}"',
        '      - "CRAB_SYSTEM=beta"',
        '      - "CRAB_PATH_WRAPPERS={crab_dir}/wrappers"',
        "  configs: []",
    ):
        assert line in block
    # install.sh finds the block by a line that starts with `beta:`
    assert any(line.startswith("beta:") for line in after.splitlines())
    env = (umbrella / "site" / "beta.env").read_text()
    assert "SLURM_PARTITION" not in env and "SLURM_QOS" not in env and "SLURM_ACCOUNT=" in env
    state = _read(umbrella)
    assert [c.name for c in state.clusters] == ["alpha", "beta"]
    beta = state.clusters[1]
    assert beta.scheduler == "slurm" and beta.configs == []
    assert state.problems == [] and not state.error


def test_a_new_block_takes_its_first_config_as_a_block_list(umbrella: Path, slurm: None):
    _add(umbrella)
    new = umbrella_local.ConfigUpdate(
        index=None, name="crab_run_{nodes}", nodes="{nodes}", modules=["gcc/12.2.0"]
    )
    _save(umbrella, cluster="beta", new=[new])
    tail = _template(umbrella).read_text().split("\nbeta:\n", 1)[1]
    assert '  configs:\n    - name: "crab_run_{nodes}"\n      nodes: "{nodes}"\n' in tail
    assert '      modules:\n        - "gcc/12.2.0"\n' in tail
    assert "configs: []" not in tail


def test_a_cluster_block_creates_the_site_folder_and_a_missing_template(tmp_path: Path):
    root = tmp_path / "u"
    (root / "configs").mkdir(parents=True)
    ghost = umbrella_local.Umbrella(
        ok=True,
        root=root,
        template=root / "configs" / "clusters.yaml",
        configs_ref="../../configs/clusters.yaml",
    )
    assert umbrella_local.add_cluster(ghost, "alpha", "p1", "q1") == "site/alpha.env"
    assert (root / "site" / "alpha.env").is_file()
    text = (root / "configs" / "clusters.yaml").read_text()
    assert text.startswith("alpha:\n") or "\nalpha:\n" in text
    assert [c.name for c in umbrella_local.read_configs(ghost).clusters] == ["alpha"]


def test_an_existing_cluster_name_is_a_conflict_and_nothing_is_written(umbrella: Path, slurm: None):
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.ConflictError, match="alpha"):
        _add(umbrella, "alpha")
    assert _template(umbrella).read_text() == text
    assert not (umbrella / "site" / "alpha.env").exists()


def test_an_existing_site_file_is_never_overwritten(umbrella: Path, slurm: None):
    (umbrella / "site").mkdir()
    mine = umbrella / "site" / "beta.env"
    mine.write_text('SLURM_PARTITION="mine"\n')
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.ConflictError, match=r"site/beta\.env"):
        _add(umbrella)
    assert (
        mine.read_text() == 'SLURM_PARTITION="mine"\n' and _template(umbrella).read_text() == text
    )


@pytest.mark.parametrize(
    "name", ["", "a b", "../x", "x/y", "-x", ".x", "1x", "variables", "Yes", "null", "x" * 65]
)
def test_bad_cluster_names_are_refused(umbrella: Path, slurm: None, name: str):
    with pytest.raises(umbrella_local.InputError, match="cluster name"):
        _add(umbrella, name)
    assert not (umbrella / "site").exists()


@pytest.mark.parametrize("value", ["", "a b", "$(id)", "x;y", '"q"', "{account}", "a`b`", "x\ny"])
def test_site_values_must_be_shell_safe(umbrella: Path, slurm: None, value: str):
    with pytest.raises(umbrella_local.InputError, match="partition"):
        _add(umbrella, partition=value)
    with pytest.raises(umbrella_local.InputError, match="QOS"):
        _add(umbrella, qos=value)
    assert not (umbrella / "site").exists()


def test_a_site_folder_that_leaves_the_clone_is_refused(
    tmp_path: Path, umbrella: Path, slurm: None
):
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (umbrella / "site").symlink_to(outside)
    text = _template(umbrella).read_text()
    with pytest.raises(umbrella_local.InputError, match="outside"):
        _add(umbrella)
    assert list(outside.iterdir()) == [] and _template(umbrella).read_text() == text


# --- the routes --------------------------------------------------------------------------


def _body(client, **change) -> dict:
    state = client.get("/api/umbrella/configs").json()
    block = state["clusters"][0]
    return {
        "revision": state["revision"],
        "variables_nodes": None,
        "clusters": [{"name": block["name"], "configs": block["configs"]}],
    } | change


def test_put_saves_and_returns_the_fresh_state(tmp_path: Path, umbrella: Path, slurm: None):
    client = _client(tmp_path)
    body = _body(client)
    body["clusters"][0]["configs"][1]["gpus"] = "8"
    response = client.put("/api/umbrella/configs", json=body)
    assert response.status_code == 200
    assert response.json()["clusters"][0]["configs"][1]["gpus"] == "8"
    assert response.json()["revision"] != body["revision"]
    assert "      gpus: 8\n" in _template(umbrella).read_text()


def test_put_with_a_stale_revision_is_409_and_a_bad_value_is_422(
    tmp_path: Path, umbrella: Path, slurm: None
):
    client = _client(tmp_path)
    body = _body(client)
    body["clusters"][0]["configs"][0]["time"] = "soon"
    assert client.put("/api/umbrella/configs", json=body).status_code == 422
    body["clusters"][0]["configs"][0]["time"] = "00:10:00"
    body["revision"] = "0" * 64
    assert client.put("/api/umbrella/configs", json=body).status_code == 409


def test_post_cluster_adds_the_block(tmp_path: Path, umbrella: Path, slurm: None):
    client = _client(tmp_path)
    response = client.post(
        "/api/umbrella/configs/clusters", json={"name": "beta", "partition": "p", "qos": "q"}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["site_env"] == "site/beta.env"
    assert [c["name"] for c in body["configs"]["clusters"]] == ["alpha", "beta"]
    again = client.post(
        "/api/umbrella/configs/clusters", json={"name": "beta", "partition": "p", "qos": "q"}
    )
    assert again.status_code == 409


def test_the_write_routes_refuse_outside_an_umbrella(tmp_path: Path):
    client = _client(tmp_path)
    assert (
        client.put("/api/umbrella/configs", json={"revision": "", "clusters": []}).status_code
        == 422
    )
    posted = client.post(
        "/api/umbrella/configs/clusters", json={"name": "beta", "partition": "p", "qos": "q"}
    )
    assert posted.status_code == 422


# --- the edit keeps what it does not name ------------------------------------------------


def test_the_last_module_of_a_config_can_go_without_losing_the_next_heading(
    umbrella: Path, slurm: None
):
    _save(umbrella, lambda f: dataclasses.replace(f, modules=["gcc/12.2.0"]) if f.index == 0 else f)
    before = CLUSTERS.read_text()
    assert _template(umbrella).read_text() == before.replace('        - "openmpi/4.1.6"\n', "")


def test_a_new_config_goes_before_the_comment_that_closes_the_file(umbrella: Path, slurm: None):
    new = umbrella_local.ConfigUpdate(index=None, name="crab_big", nodes="4", time="02:00:00")
    _save(umbrella, new=[new])
    text = _template(umbrella).read_text()
    appended = '\n    - name: "crab_big"\n      nodes: 4\n      time: "02:00:00"\n'
    assert text == CLUSTERS.read_text().replace(
        '        - "quantum-espresso"\n', '        - "quantum-espresso"\n' + appended
    )


def test_removing_a_config_takes_its_heading_comment_and_nothing_else(umbrella: Path, slurm: None):
    _save(umbrella, drop={1})
    expected = CLUSTERS.read_text()
    start = expected.index("\n    # GPU config for Quantum ESPRESSO.")
    end = expected.index('        - "quantum-espresso"\n') + len('        - "quantum-espresso"\n')
    assert _template(umbrella).read_text() == expected[:start] + expected[end:]


def test_an_inline_comment_and_the_quote_style_survive_a_value_change(umbrella: Path, slurm: None):
    path = _template(umbrella)
    path.write_text(
        path.read_text().replace(
            "      gpus: 4\n", "      gpus: 4  # one per rank\n      time: '00:10:00'  # short\n"
        )
    )
    _save(umbrella, lambda f: dataclasses.replace(f, gpus="8", time="00:20:00") if _qe(f) else f)
    text = path.read_text()
    assert "      gpus: 8  # one per rank\n" in text
    assert '      time: "00:20:00"  # short\n' in text


def test_comments_between_list_entries_stay_with_their_entries(umbrella: Path, slurm: None):
    path = _template(umbrella)
    path.write_text(
        path.read_text().replace(
            '        - "gcc/12.2.0"\n',
            '        - "gcc/12.2.0"  # the compiler\n        # the MPI stack\n',
        )
    )
    _save(
        umbrella,
        lambda f: (
            dataclasses.replace(f, modules=["gcc/12.2.0", "openmpi/5.0", "extra"])
            if f.index == 0
            else f
        ),
    )
    text = path.read_text()
    assert (
        '        - "gcc/12.2.0"  # the compiler\n        # the MPI stack\n        - "openmpi/5.0"\n        - "extra"\n'
        in text
    )


def test_a_one_line_module_list_is_rewritten_in_its_own_style(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, slurm: None
):
    root = make_umbrella(tmp_path / "u", template="leonardo.yaml")
    monkeypatch.setenv("CRAB_UMBRELLA_ROOT", str(root))
    path = root / "configs" / "leonardo.yaml"
    _save(root, lambda f: dataclasses.replace(f, modules=["gcc/12.2.0", "openmpi/4.1.6"]))
    assert '      modules: ["gcc/12.2.0", "openmpi/4.1.6"]\n' in path.read_text()
    _save(root, lambda f: dataclasses.replace(f, modules=[]))
    assert "modules" not in path.read_text() and path.read_text().endswith(
        '      nodes: "{nodes}"\n'
    )
    _save(root, lambda f: dataclasses.replace(f, modules=["intel"], gpus="2"))
    assert path.read_text().endswith(
        '      nodes: "{nodes}"\n      gpus: 2\n      modules:\n        - "intel"\n'
    )


def test_a_config_added_to_an_empty_list_keeps_the_block_style(umbrella: Path, slurm: None):
    _add(umbrella)
    new = [
        umbrella_local.ConfigUpdate(index=None, name="a", modules=["m1"]),
        umbrella_local.ConfigUpdate(index=None, name="b", env=["X=1"]),
    ]
    _save(umbrella, cluster="beta", new=new)
    text = _template(umbrella).read_text()
    tail = text.split("\nbeta:\n", 1)[1].split("  configs:\n", 1)[1]
    assert tail == (
        '    - name: "a"\n      modules:\n        - "m1"\n\n'
        '    - name: "b"\n      env:\n        - "X=1"\n'
    )


def test_text_in_a_quoted_value_is_escaped(umbrella: Path, slurm: None):
    _save(
        umbrella, lambda f: dataclasses.replace(f, env=['A="x y"', "B=\\n"]) if f.index == 0 else f
    )
    assert _read(umbrella).clusters[0].configs[0].env == ['A="x y"', "B=\\n"]


def test_a_plain_unquoted_value_is_replaced_in_place(umbrella: Path, slurm: None):
    path = _template(umbrella)
    path.write_text(
        path.read_text().replace("      gpus: 4\n", "      time: 00:10:00 # t\n      gpus: 4\n")
    )
    _save(umbrella, lambda f: dataclasses.replace(f, time="00:20:00") if _qe(f) else f)
    assert '      time: "00:20:00" # t\n' in path.read_text()
    assert _read(umbrella).clusters[0].configs[1].time == "00:20:00"


def test_a_value_in_a_layout_the_edit_cannot_follow_is_refused_untouched(
    umbrella: Path, slurm: None
):
    path = _template(umbrella)
    path.write_text(
        path.read_text().replace(
            "      gpus: 4\n", '      time: "00:10:\n        00"\n      gpus: 4\n'
        )
    )
    before = path.read_text()
    with pytest.raises(umbrella_local.InputError, match="by hand"):
        _save(umbrella, lambda f: dataclasses.replace(f, time="00:20:00") if _qe(f) else f)
    assert path.read_text() == before


def test_windows_line_endings_are_refused(umbrella: Path, slurm: None):
    path = _template(umbrella)
    found = umbrella_local.find_umbrella()
    revision = umbrella_local.read_configs(found).revision
    path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
    revision = umbrella_local.read_configs(found).revision
    update = umbrella_local.ConfigsUpdate(revision=revision, variables_nodes=[1], clusters=[])
    with pytest.raises(umbrella_local.InputError, match="line endings"):
        umbrella_local.update_configs(found, update)
