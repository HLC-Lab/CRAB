"""The job detail's `placement`: the layout record of the job's `crab_run.json`."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import pytest

pytest.importorskip("fastapi", reason="web extra not installed")

from crab.cli import contract  # noqa: E402
from crab.cli.contract import CONTRACT_SCHEMA  # noqa: E402
from crab.web.connections.transport import CmdResult  # noqa: E402
from crab.web.models.placement import placement_from_record  # noqa: E402
from test_web_jobs import (  # noqa: E402
    ScriptedTransport,
    _client,
    _history_row,
    _leonardo_profile,
    _seed_job,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "crab_run_layout.json"
DATA_DIR = "/cluster/data/msgsize_scaling_study_2026-07-04_20-03-37-168111"


class RunRecordTransport(ScriptedTransport):
    """A ScriptedTransport that answers `crab logs --layout --json` like the real CLI would.

    `record_text` is the content of the job folder's `crab_run.json` (None: no file); the answer
    is built by `contract.gather_layout_record` on a real folder, so it is the CLI's own shape.
    """

    record_text: str | None = None
    folder: Path

    async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
        if "crab logs" in command and "--layout" in command:
            self.calls.append(command)
            assert "--json" in command
            assert DATA_DIR in command
            record = self.folder / "crab_run.json"
            if self.record_text is not None:
                record.write_text(self.record_text)
            return CmdResult(0, json.dumps(contract.gather_layout_record(self.folder)), "")
        return await super().run(command, timeout)


def _factory(record_text: str | None, folder: Path):
    history = json.dumps({"schema": CONTRACT_SCHEMA, "experiments": [_history_row()]})

    def make() -> RunRecordTransport:
        transport = RunRecordTransport(history_json=history)
        transport.record_text = record_text
        transport.folder = folder
        return transport

    return make


def _detail(tmp_path: Path, record_text: str | None) -> dict:
    _seed_job(tmp_path, job_id="1000001", data_dir=DATA_DIR, config_name="msgsize_scaling_study")
    folder = tmp_path / "job_folder"
    folder.mkdir()
    with _client(tmp_path, _factory(record_text, folder)) as client:
        client.post("/api/remotes", json=_leonardo_profile())
        client.post("/api/remotes/leonardo/connect")
        resp = client.get("/api/jobs/leonardo:1000001/experiments")
        assert resp.status_code == 200
        body = resp.json()
        transport = client.app.state.manager.get("leonardo")
        assert any(
            "crab logs" in c and "--layout" in c and "--json" in c and DATA_DIR in c
            for c in transport.calls
        )
        return body


def test_a_saved_record_becomes_the_placement(tmp_path: Path):
    body = _detail(tmp_path, FIXTURE.read_text())
    placement = body["placement"]
    assert placement["met"] is False
    assert placement["facts"] == "slurm"
    assert placement["seed"] is None
    assert placement["reasons"] == [
        "group noise spans 2 switches one level above the leaves (cell1, cell2), "
        "expected one (within near)"
    ]
    assert [g["name"] for g in placement["groups"]] == ["victim", "noise", "pinned"]
    victim, noise, pinned = placement["groups"]
    assert victim["requested"] == {
        "nodes": 3,
        "share": None,
        "switch": "a",
        "within": None,
        "hosts": None,
    }
    assert victim["hosts"][0] == {"host": "node0001", "switch": "leaf1", "above": "cell1"}
    assert noise["requested"]["within"] == "near"
    assert [h["above"] for h in noise["hosts"]] == ["cell1", "cell2"]
    assert pinned["requested"]["hosts"] == ["node0009"]


def test_no_file_means_no_placement(tmp_path: Path):
    assert _detail(tmp_path, None)["placement"] is None


def test_a_record_without_a_layout_means_no_placement(tmp_path: Path):
    assert _detail(tmp_path, json.dumps({"crab_version": "1.8.0"}))["placement"] is None


def test_malformed_json_means_no_placement_and_a_warning(tmp_path: Path, caplog):
    with caplog.at_level(logging.WARNING):
        body = _detail(tmp_path, "{not json")
    assert body["placement"] is None
    assert "unreadable crab_run.json" in caplog.text


def test_a_layout_of_the_wrong_shape_means_no_placement_and_a_warning(tmp_path: Path, caplog):
    with caplog.at_level(logging.WARNING):
        body = _detail(tmp_path, json.dumps({"layout": {"met": True, "groups": "oops"}}))
    assert body["placement"] is None
    assert "malformed layout record" in caplog.text or "placed groups" in caplog.text


def test_a_record_without_switch_facts_keeps_the_hosts_with_null_switches():
    record = {
        "requested": {"groups": {"all": {"nodes": 2}}},
        "groups": {"all": ["node0001", "node0002"]},
        "met": True,
        "reasons": [],
        "achieved": {"groups": {"all": [{"host": "node0001", "switch": None, "above": None}]}},
        "facts": None,
    }
    placement = placement_from_record(record)
    assert placement is not None
    assert placement.facts is None
    # `achieved` wins when it lists the group; the placed list is the fallback
    assert [h.host for h in placement.groups[0].hosts] == ["node0001"]
    del record["achieved"]
    fallback = placement_from_record(record)
    assert fallback is not None
    assert [(h.host, h.switch) for h in fallback.groups[0].hosts] == [
        ("node0001", None),
        ("node0002", None),
    ]


def test_a_cluster_that_cannot_be_read_does_not_fail_the_job_page(tmp_path: Path):
    class Failing(RunRecordTransport):
        async def run(self, command: str, timeout: float | None = 30.0) -> CmdResult:
            if "--layout" in command:
                raise OSError("connection reset")
            return await ScriptedTransport.run(self, command, timeout)

    _seed_job(tmp_path, job_id="1000001", data_dir=DATA_DIR, config_name="msgsize_scaling_study")
    history = json.dumps({"schema": CONTRACT_SCHEMA, "experiments": [_history_row()]})
    with _client(tmp_path, lambda: Failing(history_json=history)) as client:
        client.post("/api/remotes", json=_leonardo_profile())
        client.post("/api/remotes/leonardo/connect")
        resp = client.get("/api/jobs/leonardo:1000001/experiments")
        assert resp.status_code == 200
        assert resp.json()["placement"] is None
