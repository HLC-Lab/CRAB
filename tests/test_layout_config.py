"""Config validation and the engine path for `global_options.layout` (ADR-050).

The pure layout logic is tested in `test_layout.py`; these tests cover the wiring: the
config checks, the `gpus` forms of `ppn`, the preset `switches` map, the Slurm header and
the worker's strict refusal and `crab_run.json` record.
"""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from crab.core.config_checks import apply_layout_numnodes, check_config
from crab.core.engine import Engine
from crab.core.execution.placement import app_ppn
from crab.core.execution.placement_parse import resolve_ppn
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.core.execution.settings import SLURM_DEFAULT, from_json, from_preset, to_json
from settings_fixtures import LOCAL_DIRECT, slurm_settings

GPU_TOPOLOGY = {
    "gpu_vendor": "nvidia",
    "gpus": [{"numa": 0}, {"numa": 0}, {"numa": 1}, {"numa": 1}],
}

TWO_LEAVES = """\
SwitchName=top Level=1 Nodes= Switches=leaf-a,leaf-b
SwitchName=leaf-a Level=0 Nodes=node[001-002]
SwitchName=leaf-b Level=0 Nodes=node[003-004]
"""


def _config(
    global_options: dict | None = None,
    apps: dict | None = None,
    local: dict | None = None,
) -> dict:
    exp: dict = {"apps": apps if apps is not None else {"0": {"path": "a.py"}}}
    if local is not None:
        exp["local_options"] = local
    return {"global_options": global_options or {}, "experiments": {"e1": exp}}


def _simple_layout(**extra: object) -> dict:
    return {"groups": {"A": {"nodes": 1}, "B": {"nodes": 1}}, **extra}


def _engine() -> Engine:
    log = MagicMock()
    log.info = MagicMock()
    log.warning = MagicMock()
    log.error = MagicMock()
    return Engine(logger=log)


# -- the layout block and allocation ----------------------------------------------------------


def test_a_layout_parse_error_surfaces_as_a_config_error() -> None:
    config = _config({"layout": {"groups": {"A": {"nodes": 1}}, "bogus": 1}})
    with pytest.raises(ValueError, match=r"global_options: layout\.bogus"):
        check_config(config)


def test_layout_and_allocation_are_refused_together() -> None:
    config = _config({"layout": _simple_layout(), "allocation": {"mode": "linear"}})
    with pytest.raises(ValueError, match="use layout or allocation, not both"):
        check_config(config)


def test_a_local_allocation_with_a_global_layout_is_refused() -> None:
    config = _config({"layout": _simple_layout()}, local={"allocation": {"mode": "linear"}})
    with pytest.raises(ValueError, match="use layout or allocation, not both"):
        check_config(config)


@pytest.mark.parametrize("key", ["layout", "exclusive"])
def test_layout_and_exclusive_are_job_level_options(key: str) -> None:
    value = _simple_layout() if key == "layout" else True
    config = _config(local={key: value})
    with pytest.raises(ValueError, match=rf"local_options\.{key} is not allowed"):
        check_config(config)


@pytest.mark.parametrize("value", ["yes", 1, "", None])
def test_global_exclusive_must_be_a_boolean(value: object) -> None:
    config = _config({"exclusive": value})
    with pytest.raises(ValueError, match=r"global_options: exclusive must be true or false"):
        check_config(config)


# -- numnodes from the groups ----------------------------------------------------------------


def test_numnodes_is_the_sum_when_every_group_gives_a_count() -> None:
    config = _config({"layout": _simple_layout()})
    assert check_config(config) == []
    apply_layout_numnodes(config)
    assert config["global_options"]["numnodes"] == 2


def test_numnodes_must_match_the_sum_of_the_groups() -> None:
    config = _config({"numnodes": 3, "layout": _simple_layout()})
    with pytest.raises(ValueError, match=r"numnodes is 3 but the groups add up to 2"):
        check_config(config)


def test_a_share_group_needs_numnodes() -> None:
    layout = {"groups": {"A": {"share": 50}, "B": {"share": 50}}}
    with pytest.raises(ValueError, match="numnodes is required"):
        check_config(_config({"layout": layout}))


def test_a_layout_with_share_uses_the_given_numnodes() -> None:
    layout = {"groups": {"A": {"share": 50}, "B": {"share": 50}}}
    assert check_config(_config({"numnodes": 4, "layout": layout})) == []


def test_a_layout_larger_than_the_local_preset_is_refused() -> None:
    settings = from_preset(
        {"scheduler": "local", "launcher": "mpirun", "hosts": ["node001:4"]}, "lab"
    )
    config = _config({"layout": {"groups": {"A": {"nodes": 2}}}})
    with pytest.raises(ValueError, match=r"numnodes 2 is more than the preset's 1 host"):
        check_config(config, settings)


# -- the app `on` key ------------------------------------------------------------------------


def _with_on(on: object, start: str = "0") -> dict:
    return _config(
        {"numnodes": 2, "layout": _simple_layout()},
        {"0": {"path": "a.py", "on": on, "start": start}},
    )


def test_an_app_on_names_existing_groups() -> None:
    assert check_config(_with_on(["A", "B"])) == []


def test_on_without_a_layout_is_refused() -> None:
    config = _config({"numnodes": 2}, {"0": {"path": "a.py", "on": ["A"]}})
    with pytest.raises(ValueError, match=r"app 0: on needs a layout"):
        check_config(config)


@pytest.mark.parametrize(
    ("on", "fragment"),
    [
        ([], "must be a non-empty list"),
        ("A", "must be a non-empty list"),
        (["A", "A"], "names group 'A' twice"),
        (["D"], "not in the layout's groups"),
        ([1], "group names must be non-empty strings"),
    ],
)
def test_a_bad_on_is_refused(on: object, fragment: str) -> None:
    with pytest.raises(ValueError, match=fragment):
        check_config(_with_on(on))


def test_a_bad_chain_is_reported_with_a_layout() -> None:
    config = _config(
        {"numnodes": 2, "layout": _simple_layout()},
        {"0": {"path": "a.py"}, "1": {"path": "b.py", "start": "s9"}},
    )
    with pytest.raises(ValueError, match=r"experiment e1: app 1: start 's9' names no app"):
        check_config(config)


def test_on_on_a_chained_app_is_refused() -> None:
    config = _config(
        {"numnodes": 2, "layout": _simple_layout()},
        {
            "0": {"path": "a.py", "on": ["A"]},
            "1": {"path": "b.py", "on": ["B"], "start": "s0"},
        },
    )
    with pytest.raises(ValueError, match=r"on cannot be set on an app that starts after another"):
        check_config(config)


# -- ppn: gpus and gpus/N --------------------------------------------------------------------


def test_gpus_ppn_forms_resolve_against_the_gpu_count() -> None:
    assert resolve_ppn("gpus", 4) == 4
    assert resolve_ppn("gpus/2", 4) == 2
    assert resolve_ppn("gpus/1", 4) == 4
    assert resolve_ppn(4, 4) == 4
    assert resolve_ppn("4", 4) == 4


def test_gpus_ppn_without_gpu_facts_names_the_preset() -> None:
    with pytest.raises(ValueError, match="preset"):
        resolve_ppn("gpus", None)


@pytest.mark.parametrize("value", ["gpus/3", "gpus/0", "gpus/x"])
def test_a_gpus_ppn_that_does_not_fit_is_refused(value: str) -> None:
    with pytest.raises(ValueError, match="ppn"):
        resolve_ppn(value, 4)


def test_a_gpus_ppn_passes_the_config_checks_with_gpu_facts() -> None:
    settings = from_preset({"scheduler": "slurm", "topology": GPU_TOPOLOGY}, "gpu")
    config = _config({"numnodes": 1, "ppn": "gpus/2"}, {"0": {"path": "a.py", "ppn": "gpus"}})
    assert check_config(config, settings) == []
    assert app_ppn({"ppn": "gpus"}, {}, 4) == 4


def test_a_gpus_ppn_without_gpu_facts_is_a_config_error() -> None:
    config = _config({"numnodes": 1, "ppn": "gpus"})
    with pytest.raises(ValueError, match=r"global_options: ppn 'gpus'.*topology"):
        check_config(config, SLURM_DEFAULT)


# -- the preset `switches` map ---------------------------------------------------------------


def test_preset_switches_are_parsed_and_round_trip() -> None:
    settings = from_preset(
        {"scheduler": "local", "switches": {"node001": "leaf-a1", "node002": "leaf-a1"}}, "lab"
    )
    assert dict(settings.switches or {}) == {"node001": "leaf-a1", "node002": "leaf-a1"}
    assert from_json(to_json(settings)) == settings


@pytest.mark.parametrize(
    ("switches", "fragment"),
    [
        ([], "must be an object"),
        ({"node001": ""}, "non-empty switch label"),
        ({"node001": 3}, "non-empty switch label"),
        ({"": "leaf-a1"}, "host names must be non-empty strings"),
    ],
)
def test_a_bad_preset_switches_map_is_refused(switches: object, fragment: str) -> None:
    with pytest.raises(ValueError, match=fragment):
        from_preset({"scheduler": "local", "switches": switches}, "lab")


# -- the Slurm header and the local scheduler ------------------------------------------------


def test_exclusive_true_adds_the_sbatch_flag() -> None:
    header = SlurmScheduler(MagicMock(), "/").generate_header(
        {"numnodes": 1, "exclusive": True}, "/tmp/job"
    )
    assert "#SBATCH --exclusive" in header


def test_a_user_exclusive_directive_is_not_duplicated() -> None:
    header = SlurmScheduler(MagicMock(), "/").generate_header(
        {"numnodes": 1, "exclusive": True, "sbatch_directives": ["--exclusive"]}, "/tmp/job"
    )
    assert header.count("#SBATCH --exclusive") == 1


def test_a_local_preset_accepts_global_exclusive_and_ignores_it() -> None:
    assert check_config(_config({"numnodes": 1, "exclusive": True}), LOCAL_DIRECT) == []


# -- a valid layout passes the pre-submit placement checks -----------------------------------


def test_a_valid_layout_passes_the_config_checks_with_a_preset() -> None:
    settings = from_preset(
        {
            "scheduler": "local",
            "launcher": "mpirun",
            "hosts": ["node001:4", "node002:4", "node003:4"],
        },
        "lab",
    )
    config = _config(
        {"numnodes": 2, "layout": _simple_layout()},
        {"0": {"path": "a.py", "on": ["A"]}, "1": {"path": "b.py", "on": ["B"]}},
    )
    assert check_config(config, settings) == []


# -- the worker: strict refusal and the provenance record ------------------------------------


def test_a_strict_layout_is_refused_before_any_experiment() -> None:
    settings = slurm_settings()
    layout = {
        "groups": {
            "A": {"nodes": 1, "switch": "s1"},
            "B": {"nodes": 1, "switch": "s2"},
        },
        "switches": {"s2": {"from": "s1", "distance": "far"}},
    }
    config = {
        "global_options": {"numnodes": 2, "layout": layout},
        "experiments": {"e": {"apps": {}}},
    }
    engine = _engine()
    with (
        patch.object(SlurmScheduler, "node_list", return_value=["node001", "node002"]),
        patch.object(SlurmScheduler, "topology_text", return_value=TWO_LEAVES),
        patch("crab.core.engine.ExperimentRunner") as runner,
        patch("crab.core.engine.write_provenance") as write,
    ):
        with pytest.raises(RuntimeError, match="node layout could not be met"):
            engine._run_worker(config, {}, "/tmp/unused", settings=settings)
    runner.assert_not_called()
    write.assert_not_called()
    messages = [call.args[0] for call in engine.log.error.call_args_list]
    assert any("Layout not met" in message for message in messages)


def test_the_worker_records_the_layout_in_crab_run_json(tmp_path: Path) -> None:
    raw = {"groups": {"A": {"nodes": 1}}}
    config = {"global_options": {"numnodes": 1, "layout": raw}, "experiments": {}}
    _engine()._run_worker(config, {}, str(tmp_path), settings=LOCAL_DIRECT)

    data = json.loads((tmp_path / "crab_run.json").read_text())
    assert data["layout"] == {
        "requested": raw,
        "groups": {"A": ["localhost"]},
        "met": True,
        "reasons": [],
        "achieved": {
            "groups": {"A": [{"host": "localhost", "switch": None, "above": None}]},
            "distances": {},
        },
        "facts": None,
    }


def test_every_experiment_gets_the_jobs_one_layout_placement() -> None:
    raw = {"groups": {"A": {"nodes": 1}}}
    config = {
        "global_options": {"numnodes": 1, "layout": raw},
        "experiments": {"a": {"apps": {}}, "b": {"apps": {}}},
    }
    engine = _engine()
    with (
        patch("crab.core.engine.write_provenance"),
        patch("crab.core.engine.time.sleep"),
        patch("crab.core.engine.ExperimentRunner") as runner,
    ):
        engine._run_worker(config, {}, "/tmp/unused", settings=LOCAL_DIRECT)

    assert runner.call_count == 2
    for call in runner.call_args_list:
        assert call.kwargs["layout_groups"] == {"A": ["localhost"]}


def test_the_layout_record_names_the_preset_as_its_fact_source(tmp_path: Path) -> None:
    settings = from_preset({"scheduler": "local", "switches": {"localhost": "leaf-a1"}}, "lab")
    raw = {"groups": {"A": {"nodes": 1, "switch": "s1"}}}
    config = {"global_options": {"numnodes": 1, "layout": raw}, "experiments": {}}
    _engine()._run_worker(config, {}, str(tmp_path), settings=settings)

    data = json.loads((tmp_path / "crab_run.json").read_text())
    assert data["layout"]["facts"] == "preset"
    assert data["layout"]["met"] is True
    assert data["layout"]["groups"] == {"A": ["localhost"]}


def test_a_non_strict_layout_runs_and_records_the_gap(tmp_path: Path) -> None:
    settings = slurm_settings()
    layout = {
        "groups": {
            "A": {"nodes": 1, "switch": "s1"},
            "B": {"nodes": 1, "switch": "s2"},
        },
        "switches": {"s2": {"from": "s1", "distance": "far"}},
        "strict": False,
    }
    config = {"global_options": {"numnodes": 2, "layout": layout}, "experiments": {}}
    engine = _engine()
    with (
        patch.object(SlurmScheduler, "node_list", return_value=["node001", "node002"]),
        patch.object(SlurmScheduler, "topology_text", return_value=TWO_LEAVES),
    ):
        engine._run_worker(config, {}, str(tmp_path), settings=settings)

    data = json.loads((tmp_path / "crab_run.json").read_text())
    assert data["layout"]["met"] is False
    assert data["layout"]["reasons"]
    assert data["layout"]["facts"] == "slurm"
    messages = [call.args[0] for call in engine.log.warning.call_args_list]
    assert any("Layout not met" in message for message in messages)
