"""`crab probe --missing` and `--submit` against a fake Slurm (ADR-054)."""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from crab.cli import probe_kinds
from crab.core.allocation.node_detail import save_probe
from crab.core.allocation.node_kinds import kinds_from_sinfo, measurement_for
from crab.core.execution.probe_jobs import (
    NoPartition,
    OpenPartitions,
    choose_partition,
    option_of,
    probe_job_options,
)

# Two CPU kinds by features, one GPU kind in its own partition; node0006 is drained.
SINFO = (
    "node[0001-0002]|cpu,ib|(null)|64|256000|batch*|idle\n"
    "node0003|cpu,ib|(null)|64|256000|batch*|allocated\n"
    "node0004|cpu,ib,admin|(null)|64|256000|batch*|idle\n"
    "node0005|gpu|gpu:a100:4(S:0-1)|128|512000|gpus|mixed\n"
    "node0006|gpu|gpu:a100:4(S:0-1)|128|512000|gpus|drained\n"
    "node0007|big|(null)|64|999000|private|idle\n"
)
OPEN = "batch*|node[0001-0004]\ngpus|node[0005-0006]\n"
PRESET = {
    "lab": {
        "scheduler": "slurm",
        "sbatch": [
            "--account=acct1",
            "--partition=batch",
            "--qos=short",
            "-t 5:00:00",
            "--mem=10G",
        ],
        "header": ["module load python"],
    },
    "here": {"scheduler": "local"},
}


class Slurm:
    """A runner that answers the three reads; `queue` is the squeue text."""

    def __init__(self, queue: str = "", sinfo: str = SINFO) -> None:
        self.queue, self.sinfo = queue, sinfo

    def __call__(self, cmd: list[str]) -> str:
        if cmd[0] == "squeue":
            return self.queue
        if cmd[0] == "sinfo":
            return OPEN if "%P|%N" in cmd else self.sinfo
        raise AssertionError(cmd)


@pytest.fixture
def root(tmp_path: Path, shared_presets: Callable[..., Path]) -> Path:
    shared_presets(PRESET)
    return tmp_path


def kind_of(host: str) -> Any:
    return next(kind for kind in kinds_from_sinfo(SINFO) if host in kind.hosts)


def measured(data: Path, host: str, key: str | None, at: str = "2026-03-01T10:00:00Z") -> None:
    save_probe(data, host, {"node": {"hostname": host}}, at, key)


def missing(root: Path, slurm: Slurm | None = None, preset: str | None = "lab") -> dict[str, Any]:
    return probe_kinds.gather_probe_kinds(
        slurm or Slurm(), preset, root, data_dir=root / "data", user="me"
    )


def submit(root: Path, **options: Any) -> dict[str, Any]:
    options.setdefault("runner", Slurm())
    return probe_kinds.submit_probes(
        "lab", crab_root=root, data_dir=root / "data", user="me", **options
    )


def test_kinds_are_told_apart_by_the_profile_key() -> None:
    kinds = kinds_from_sinfo(SINFO)
    assert [kind.hosts for kind in kinds] == [
        ("node0001", "node0002", "node0003"),
        ("node0004",),
        ("node0005", "node0006"),
        ("node0007",),
    ]
    assert kinds[2].key == "128|512000|gpu:a100:4(S:0-1)|gpu"
    assert kinds[2].gpus == 4 and kinds[2].gpu_type == "a100"
    assert len({kind.id for kind in kinds}) == 4


def test_missing_lists_every_kind_with_its_state_and_an_idle_example(root: Path) -> None:
    measured(root / "data", "node0002", kind_of("node0001").key)
    answer = missing(root)
    states = {k["example"] or "none": (k["state"], k["nodes"]) for k in answer["kinds"]}
    assert answer["available"] is True
    assert states == {
        "node0001": ("measured", 3),
        # Same CPUs, memory and GRES as the measured kind, other features.
        "node0004": ("measured", 1),
        "node0005": ("missing", 2),
        "none": ("missing", 1),  # node0007 is in no partition open to the user
    }
    first, other = answer["kinds"][0], answer["kinds"][1]
    assert first["measured"] == {
        "host": "node0002",
        "probed_at": "2026-03-01T10:00:00Z",
        "other_features": False,
    }
    assert other["measured"]["other_features"] is True
    assert answer["missing"] == 2
    assert answer["kinds"][0]["example_idle"] is True
    assert answer["kinds"][2]["example_idle"] is False


def test_a_probe_saved_without_a_key_measures_the_kind_of_its_node(root: Path) -> None:
    measured(root / "data", "node0005", None)
    found = measurement_for(kind_of("node0005"), probe_kinds.load_probes(root / "data"))
    assert found is not None and found.probe.host == "node0005" and not found.other_features


def test_a_queued_probe_job_shows_its_id(root: Path) -> None:
    kind = kind_of("node0005")
    queue = f"77|me|crab_probe_{kind.id}|PENDING|1||0:00|2:00|2:00|Priority|N/A||gpus|N/A\n"
    entry = next(k for k in missing(root, Slurm(queue))["kinds"] if k["id"] == kind.id)
    assert (entry["state"], entry["job"]) == ("queued", "77")
    assert submit(root, runner=Slurm(queue), kinds=[kind.id])["skipped"] == [
        {"kind": kind.id, "reason": "job 77 is already in the queue for it"}
    ]


def test_a_local_preset_or_a_bad_one_is_said_in_words(root: Path) -> None:
    assert missing(root, preset="here")["available"] is False
    assert "not found" in missing(root, preset="nope")["error"]


def test_a_cluster_that_hides_nodes_is_unavailable(root: Path) -> None:
    def denied(cmd: list[str]) -> str:
        raise subprocess.CalledProcessError(1, cmd, stderr="Access/permission denied")

    answer = probe_kinds.gather_probe_kinds(denied, None, root, data_dir=root / "data", user="me")
    assert answer["available"] is False and "hides node details" in answer["note"]


def test_option_of_reads_every_spelling() -> None:
    assert option_of("--partition=a,b") == ("partition", "a,b")
    assert option_of("--partition a") == ("partition", "a")
    assert option_of("-p a") == ("partition", "a")
    assert option_of("-pa") == ("partition", "a")
    assert option_of("-t 10") == ("time", "10")
    assert option_of("--exclusive") == ("exclusive", "")


def test_a_probe_job_keeps_the_presets_account_and_replaces_its_shape() -> None:
    kind = kind_of("node0005")
    options = probe_job_options(kind, "node0005", None, PRESET["lab"]["sbatch"], ["module load x"])
    assert options["system_sbatch"] == ["--account=acct1", "--partition=batch", "--qos=short"]
    assert options["sbatch_directives"] == [
        f"--job-name=crab_probe_{kind.id}",
        "--time=00:02:00",
        "--nodelist=node0005",
        "--exclusive",
        "--gres=gpu:4",
    ]
    moved = probe_job_options(kind, "node0005", "gpus", PRESET["lab"]["sbatch"], [])
    assert moved["system_sbatch"] == ["--account=acct1"]
    assert moved["sbatch_directives"][-1] == "--partition=gpus"


def test_the_partition_is_one_that_holds_the_node_and_is_open() -> None:
    kind = kind_of("node0005")
    opened = OpenPartitions(frozenset({"batch", "gpus"}), "batch", frozenset({"node0005"}))
    assert choose_partition(kind, "node0005", ("batch",), opened) == "gpus"
    assert choose_partition(kind, "node0005", ("gpus",), opened) is None
    assert choose_partition(kind_of("node0001"), "node0001", (), opened) is None
    with pytest.raises(NoPartition):
        choose_partition(kind_of("node0007"), "node0007", (), opened)


def test_dry_run_prints_the_script_and_cost_and_submits_nothing(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args: Any, **kwargs: Any) -> str:
        raise AssertionError("sbatch must not run")

    monkeypatch.setattr(subprocess, "check_output", refuse)
    measured(root / "data", "node0002", kind_of("node0001").key)
    answer = submit(root, dry_run=True)
    assert answer["node_minutes"] == 2
    [job] = answer["jobs"]
    assert (job["node"], job["partition"], job["job_id"]) == ("node0005", "gpus", None)
    script = job["script"]
    assert "#SBATCH --nodes=1\n" in script
    assert "#SBATCH --time=00:02:00\n" in script
    assert "#SBATCH --gres=gpu:4\n" in script
    assert "#SBATCH --account=acct1\n" in script
    assert "--mem" not in script and "5:00:00" not in script
    assert "module load python\n" in script
    assert "-m crab probe --json --save\n" in script
    assert [s["reason"] for s in answer["skipped"]] == [
        "every node of this kind is closed to you or down"
    ]
    assert not (root / "data" / "probes" / "jobs").exists()


def test_submit_writes_and_submits_one_job_per_missing_kind(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    submitted: list[list[str]] = []

    def sbatch(cmd: list[str], **kwargs: Any) -> str:
        submitted.append(cmd)
        return f"Submitted batch job {100 + len(submitted)}\n"

    monkeypatch.setattr(subprocess, "check_output", sbatch)
    answer = submit(root)
    assert [job["job_id"] for job in answer["jobs"]] == ["101", "102", "103"]
    assert answer["node_minutes"] == 6
    assert all(cmd[0] == "sbatch" and Path(cmd[1]).name == "crab_job.sh" for cmd in submitted)
    assert Path(submitted[0][1]).read_text().count("probe --json --save") == 1


def test_a_refused_job_is_reported_and_the_others_still_go(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(cmd: list[str], **kwargs: Any) -> str:
        raise subprocess.CalledProcessError(1, cmd, output="Invalid account")

    monkeypatch.setattr(subprocess, "check_output", refuse)
    answer = submit(root, kinds=[kind_of("node0001").id])
    assert answer["jobs"] == []
    assert "Invalid account" in answer["skipped"][0]["reason"]


def test_an_unknown_kind_is_an_error(root: Path) -> None:
    assert "unknown kind" in submit(root, kinds=["zzzz"])["error"]
