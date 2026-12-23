"""`web/queue_delta.py`: a queue poll answers with only what changed since the caller's revision."""

from __future__ import annotations

from pathlib import Path

from crab.web.queue_delta import QueueSnapshots
from test_web_queue import QueueTransport, _client, _connected


def _job(job_id: str, **more) -> dict:
    return {
        "id": job_id,
        "user": "user1",
        "node_count": 1,
        "elapsed": "0:10",
        "left": "1:00",
        **more,
    }


def _payload(running: list[dict], pending: list[dict] | None = None, **more) -> dict:
    return {"schema": 2, "running": running, "pending": pending or [], **more}


def test_first_answer_is_whole_and_named():
    out = QueueSnapshots().answer("k", _payload([_job("1")]), None)

    assert out["rev"]
    assert "base" not in out
    assert [j["id"] for j in out["running"]] == ["1"]


def test_time_passing_alone_is_no_change():
    snapshots = QueueSnapshots()
    first = snapshots.answer("k", _payload([_job("1")]), None)

    later = _payload([_job("1", elapsed="0:40", left="0:30")], generated_at="later")
    out = snapshots.answer("k", later, first["rev"])

    assert out["rev"] == first["rev"]
    assert out["base"] == first["rev"]
    assert out["running"] == [] and out["pending"] == []
    assert out["gone"] == {"running": [], "pending": []}
    assert out["generated_at"] == "later"


def test_only_new_changed_and_gone_jobs_are_sent():
    snapshots = QueueSnapshots()
    first = snapshots.answer("k", _payload([_job("1"), _job("2")], [_job("3")]), None)

    out = snapshots.answer(
        "k", _payload([_job("2", node_count=4), _job("3")], [_job("4")]), first["rev"]
    )

    assert out["rev"] != first["rev"]
    assert [j["id"] for j in out["running"]] == ["2", "3"]
    assert [j["id"] for j in out["pending"]] == ["4"]
    assert out["gone"] == {"running": ["1"], "pending": ["3"]}


def test_a_revision_two_polls_old_still_gets_a_difference():
    snapshots = QueueSnapshots()
    first = snapshots.answer("k", _payload([_job("1")]), None)
    snapshots.answer("k", _payload([_job("1"), _job("2")]), first["rev"])

    out = snapshots.answer("k", _payload([_job("2"), _job("3")]), first["rev"])

    assert out["base"] == first["rev"]
    assert [j["id"] for j in out["running"]] == ["2", "3"]
    assert out["gone"]["running"] == ["1"]


def test_an_unknown_revision_gets_the_whole_answer():
    out = QueueSnapshots().answer("k", _payload([_job("1")]), "stale-7")

    assert "base" not in out
    assert [j["id"] for j in out["running"]] == ["1"]


def test_queues_do_not_share_revisions():
    snapshots = QueueSnapshots()
    first = snapshots.answer("a", _payload([_job("1")]), None)

    out = snapshots.answer("b", _payload([_job("1")]), first["rev"])

    assert "base" not in out


def test_an_unavailable_queue_is_passed_on_untouched():
    payload = {"schema": 2, "available": False, "note": "no queue"}

    assert QueueSnapshots().answer("k", payload, "x") is payload


def test_route_answers_since_with_an_empty_difference(tmp_path: Path):
    transport = QueueTransport()
    with _client(tmp_path, transport) as client:
        _connected(client)
        first = client.get("/api/remotes/cluster-a/queue").json()
        second = client.get(f"/api/remotes/cluster-a/queue?since={first['rev']}").json()

    assert first["running"] and first["rev"]
    assert second["base"] == first["rev"]
    assert second["running"] == [] and second["pending"] == []
    assert second["gone"] == {"running": [], "pending": []}
    assert second["counts"] == first["counts"]
