"""The node detail: sinfo profile, preset topology and the richest probe (live, cached, or none).

The scheduler is a fake that records its calls, so the tests assert exactly which commands would
run on a cluster (a real `srun` is never called). Caches live under pytest's `tmp_path`. The
probe samples are built from the M3 fixtures in `tests/fixtures/probe/` (hand-written text in the
documented `nvidia-smi` formats, not captured from a machine).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from crab.cli import contract, probe
from crab.core.allocation import node_detail
from crab.core.allocation.node_detail import (
    NodeJob,
    find_profile_probe,
    hardware_part,
    load_probe,
    local_node_detail,
    parse_node_line,
    probe_cache_path,
    save_probe,
    slurm_node_detail,
    valid_host,
)
from crab.core.execution.probe_gpu_links import parse_gpu_query, parse_topo_matrix
from crab.core.execution.probe_topology import build_topology
from crab.core.execution.scheduler import slurm
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.log import CrabLogger

FIXTURES = Path(__file__).parent / "fixtures" / "probe"
NOW = "2026-03-01T12:00:00Z"
EARLIER = "2026-02-01T08:00:00Z"
LATER = "2026-03-02T09:30:00Z"
GPU_GRES = "gpu:a100:4(S:0-1)"
GPU_LINE = f"node0001|gpu,a100|{GPU_GRES}|32|512000|gpu_part|mixed\n"
GPU_KEY = f"32|512000|{GPU_GRES}|a100,gpu"
CPU_LINE = "cpu0001|intel|(null)|64|256000|cpu_part|idle\n"
LIVE_ARGV = [sys.executable, "-m", "crab", "probe", "--json"]


def _one_root_per_pair(node):
    """Put each GPU with its card under one PCI root, and say the same in addresses and matrix."""
    names = []
    for i, (gpu, nic) in enumerate(zip(node["gpus"], node["nics"], strict=True)):
        root = gpu["pci_path"][0]
        bus = int(gpu["pci_path"][1].split(":")[1], 16)
        up = f"0000:{bus:02x}:00.0"
        gpu["pci"] = node["gpu_info"][i]["pci"] = f"0000:{bus + 2:02x}:00.0"
        gpu["pci_path"] = [
            root,
            up,
            f"0000:{bus + 1:02x}:00.0",
            f"0000:{bus + 1:02x}:01.0",
            gpu["pci"],
        ]
        nic["pci"] = f"0000:{bus + 4:02x}:00.0"
        nic["pci_path"] = [
            root,
            up,
            f"0000:{bus + 3:02x}:00.0",
            f"0000:{bus + 3:02x}:01.0",
            nic["pci"],
        ]
        gpu["numa"] = nic["numa"] = i // 2
        names.append(nic["dev"].split(":")[0])
    gpus, nics = [f"GPU{i}" for i in range(4)], [f"NIC{i}" for i in range(4)]
    columns = gpus + nics
    matrix = {}
    for i, row in enumerate(columns):
        matrix[row] = {
            column: "NV4" if i < 4 and k < 4 else "PXB" if i % 4 == k % 4 else "SYS"
            for k, column in enumerate(columns)
            if k != i
        }
    node["gpu_links"] = {
        "gpus": gpus,
        "nics": nics,
        "nic_names": dict(zip(nics, names, strict=True)),
        "matrix": matrix,
        "cpu_affinity": {g: "0-15" if i < 2 else "16-31" for i, g in enumerate(gpus)},
        "numa_affinity": {g: str(i // 2) for i, g in enumerate(gpus)},
    }


def four_gpu_probe(hostname: str = "node0001") -> dict[str, Any]:
    """A `crab probe --json` answer for a 4-GPU, 4-NIC node, with CPU, memory and GPU links."""
    sample = json.loads((FIXTURES / "four_gpu_four_nic_infiniband.json").read_text())
    node: dict[str, Any] = {**sample["node"], "hostname": hostname}
    node["cpu"] = {
        "model": "Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz",
        "sockets": 1,
        "cores_per_socket": 32,
        "threads_per_core": 1,
        "socket_cpulists": {"0": "0-31"},
    }
    node["memory"] = {"total_kb": 527804052, "numa_kb": {"0": 263804052, "1": 264000000}}
    node["gpu_info"] = parse_gpu_query((FIXTURES / "nvidia_query_gpu_four_a100.csv").read_text())
    node["gpu_links"] = parse_topo_matrix(
        (FIXTURES / "nvidia_topo_four_gpu_nv4_two_nic.txt").read_text()
    )
    _one_root_per_pair(node)
    block, warnings = build_topology(node, "2026-03-01")
    return {"node": node, "topology": block, "warnings": warnings}


def probe_text(result: dict[str, Any]) -> str:
    return json.dumps(result)


class FakeScheduler:
    """Answers the three node commands and records them; an exception as an answer is raised."""

    def __init__(
        self,
        line: str | None = GPU_LINE,
        job: NodeJob | None = None,
        probe: str | Exception = "",
        squeue: Exception | None = None,
    ) -> None:
        self.line = line
        self.job = job
        self.squeue = squeue
        self.probe = probe
        self.calls: list[tuple[Any, ...]] = []

    def node_line(self, host: str) -> str | None:
        self.calls.append(("node_line", host))
        return self.line

    def own_job_on(self, host: str, user: str) -> NodeJob | None:
        self.calls.append(("own_job_on", host, user))
        if self.squeue is not None:
            raise self.squeue
        return self.job

    def probe_via_job(self, job: str, host: str, argv: list[str], timeout: float) -> str:
        self.calls.append(("probe_via_job", job, host, argv, timeout))
        if isinstance(self.probe, Exception):
            raise self.probe
        return self.probe

    def names(self) -> list[str]:
        return [call[0] for call in self.calls]


MY_JOB = NodeJob(id="7001", user="alice", name="crab_osu")


def detail(
    scheduler: FakeScheduler,
    root: Path,
    host: str = "node0001",
    topology: dict[str, Any] | None = None,
    taken_at: str = NOW,
) -> dict[str, Any]:
    return slurm_node_detail(host, scheduler, root, topology, taken_at, schema=2, user="alice")


# --------------------------------------------------------------------------- #
# the sinfo line
# --------------------------------------------------------------------------- #
def test_a_gpu_node_line_gives_the_profile_and_state() -> None:
    line = parse_node_line("node0001", GPU_LINE)

    assert line is not None
    assert line.state == "mixed"
    assert line.profile_json() == {
        "cpus": 32,
        "memory_mb": 512000,
        "gres": GPU_GRES,
        "gpus": 4,
        "gpu_type": "a100",
        "features": ["a100", "gpu"],
        "partitions": ["gpu_part"],
    }
    assert line.profile_key() == GPU_KEY


def test_a_cpu_node_line_has_no_gpus() -> None:
    line = parse_node_line("cpu0001", CPU_LINE)

    assert line is not None
    assert line.state == "idle"
    assert line.profile_json()["gpus"] == 0
    assert line.profile_json()["gpu_type"] is None


def test_a_node_in_two_partitions_merges_them_and_keeps_the_first_line_state() -> None:
    text = (
        f"node0001|gpu,a100|{GPU_GRES}|32|512000|gpu_part|drained\n"
        f"node0001|gpu,a100|{GPU_GRES}|32|512000|debug|idle\n"
    )
    line = parse_node_line("node0001", text)

    assert line is not None
    assert line.state == "drained"
    assert line.partitions == ("debug", "gpu_part")


def test_lines_of_other_nodes_and_broken_lines_are_skipped() -> None:
    text = "garbage\nother01|x|(null)|8|1000|p|idle\n" + GPU_LINE
    assert parse_node_line("node0001", text) is not None
    assert parse_node_line("node0002", text) is None
    assert parse_node_line("node0001", "") is None


def test_the_profile_key_ignores_feature_order_and_tells_hardware_apart() -> None:
    first = parse_node_line("node0001", GPU_LINE)
    second = parse_node_line("node0002", GPU_LINE.replace("node0001", "node0002"))
    reordered = parse_node_line(
        "node0003", GPU_LINE.replace("node0001", "node0003").replace("gpu,a100", "a100,gpu")
    )
    other = parse_node_line(
        "node0004", GPU_LINE.replace("node0001", "node0004").replace("32|", "64|")
    )

    assert first is not None and second is not None and reordered is not None and other is not None
    assert first.profile_key() == second.profile_key() == reordered.profile_key()
    assert other.profile_key() != first.profile_key()


@pytest.mark.parametrize(
    ("host", "ok"),
    [
        ("node0001", True),
        ("node-01.cluster", True),
        ("a_b", True),
        ("node[1-3]", False),
        ("a,b", False),
        ("-n", False),
        ("../etc", False),
        ("a b", False),
        ("", False),
    ],
)
def test_only_plain_node_names_are_valid(host: str, ok: bool) -> None:
    assert valid_host(host) is ok


# --------------------------------------------------------------------------- #
# the cache
# --------------------------------------------------------------------------- #
def test_a_probe_is_saved_under_probes_with_the_short_host_name(tmp_path: Path) -> None:
    result = four_gpu_probe()
    path = save_probe(tmp_path, "node0001.cluster.example", result, NOW, GPU_KEY)

    assert path == tmp_path / "probes" / "node0001.json"
    assert probe_cache_path(tmp_path, "node0001") == path
    entry = json.loads(path.read_text())
    assert entry == {
        "cache_version": 1,
        "host": "node0001",
        "probed_at": NOW,
        "profile_key": GPU_KEY,
        "probe": result,
    }
    assert [p.name for p in (tmp_path / "probes").iterdir()] == ["node0001.json"]  # no temp file
    cached = load_probe(tmp_path, "node0001")
    assert cached is not None and cached.probe == result and cached.probed_at == NOW


def test_saving_again_replaces_the_file_whole(tmp_path: Path) -> None:
    save_probe(tmp_path, "node0001", four_gpu_probe(), EARLIER, GPU_KEY)
    save_probe(tmp_path, "node0001", four_gpu_probe(), LATER, GPU_KEY)

    cached = load_probe(tmp_path, "node0001")
    assert cached is not None and cached.probed_at == LATER
    assert len(list((tmp_path / "probes").iterdir())) == 1


def test_a_missing_corrupt_or_incomplete_cache_file_is_a_miss(tmp_path: Path) -> None:
    assert load_probe(tmp_path, "node0001") is None
    folder = tmp_path / "probes"
    folder.mkdir()
    (folder / "node0001.json").write_text("{not json")
    assert load_probe(tmp_path, "node0001") is None
    (folder / "node0001.json").write_text("[]")
    assert load_probe(tmp_path, "node0001") is None
    (folder / "node0001.json").write_text(
        json.dumps({"cache_version": 1, "host": "node0001", "probed_at": "yesterday", "probe": {}})
    )
    assert load_probe(tmp_path, "node0001") is None
    (folder / "node0001.json").write_text(
        json.dumps({"cache_version": 9, "host": "node0001", "probed_at": NOW, "probe": {}})
    )
    assert load_probe(tmp_path, "node0001") is None


def test_the_profile_fallback_takes_the_newest_probe_of_another_node_with_the_same_key(
    tmp_path: Path,
) -> None:
    save_probe(tmp_path, "node0002", four_gpu_probe("node0002"), EARLIER, GPU_KEY)
    save_probe(tmp_path, "node0003", four_gpu_probe("node0003"), LATER, GPU_KEY)
    save_probe(tmp_path, "node0004", four_gpu_probe("node0004"), LATER, "other-hardware")
    save_probe(tmp_path, "node0001", four_gpu_probe("node0001"), "2026-04-01T00:00:00Z", GPU_KEY)

    found = find_profile_probe(tmp_path, GPU_KEY, "node0001")

    assert found is not None and found.host == "node0003" and found.probed_at == LATER


def test_the_profile_fallback_compares_times_not_text(tmp_path: Path) -> None:
    save_probe(tmp_path, "node0002", four_gpu_probe(), "2026-03-01T12:00:00+00:00", GPU_KEY)
    save_probe(tmp_path, "node0003", four_gpu_probe(), "2026-03-01T13:00:00+02:00", GPU_KEY)

    found = find_profile_probe(tmp_path, GPU_KEY, "node0001")

    # 13:00+02:00 is 11:00 UTC: older than 12:00 UTC, though it sorts later as text
    assert found is not None and found.host == "node0002"


def test_the_profile_fallback_without_a_match_is_none(tmp_path: Path) -> None:
    assert find_profile_probe(tmp_path, GPU_KEY, "node0001") is None  # no folder at all
    save_probe(tmp_path, "node0002", four_gpu_probe(), NOW, None)  # a save without a key
    assert find_profile_probe(tmp_path, GPU_KEY, "node0001") is None


# --------------------------------------------------------------------------- #
# the live path (Slurm)
# --------------------------------------------------------------------------- #
def test_with_an_own_job_the_probe_runs_through_srun_in_that_job_and_is_saved(
    tmp_path: Path,
) -> None:
    result = four_gpu_probe()
    scheduler = FakeScheduler(job=MY_JOB, probe=probe_text(result))

    answer = detail(scheduler, tmp_path)

    assert scheduler.calls == [
        ("node_line", "node0001"),
        ("own_job_on", "node0001", "alice"),
        ("probe_via_job", "7001", "node0001", LIVE_ARGV, 60.0),
    ]
    assert answer["available"] is True
    assert answer["sources"] == {"profile": "slurm", "probe": "probe-live"}
    assert answer["probe"] == result["node"]
    assert answer["probed_at"] == NOW
    assert answer["job"] == {"id": "7001", "name": "crab_osu", "user": "alice"}
    cached = load_probe(tmp_path, "node0001")
    assert cached is not None
    assert cached.probe == result and cached.probed_at == NOW and cached.profile_key == GPU_KEY


def test_the_probe_argv_is_this_interpreters_crab_probe_json() -> None:
    assert node_detail.PROBE_ARGV == [sys.executable, "-m", "crab", "probe", "--json"]
    assert node_detail.PROBE_TIMEOUT_S == 60.0


@pytest.mark.parametrize(
    ("failure", "words"),
    [
        (subprocess.TimeoutExpired(["srun"], 60.0), "did not answer in 60 s"),
        (
            subprocess.CalledProcessError(1, ["srun"], stderr="srun: error: Invalid job id\n"),
            "exited with status 1: srun: error: Invalid job id",
        ),
        (FileNotFoundError("srun"), "FileNotFoundError"),
    ],
)
def test_a_failing_live_probe_falls_back_to_the_cache_with_a_note_and_never_raises(
    tmp_path: Path, failure: Exception, words: str
) -> None:
    cached = four_gpu_probe()
    save_probe(tmp_path, "node0001", cached, EARLIER, GPU_KEY)
    scheduler = FakeScheduler(job=MY_JOB, probe=failure)

    answer = detail(scheduler, tmp_path)

    assert answer["sources"]["probe"] == "probe-cache-host"
    assert answer["probe"] == cached["node"]
    assert answer["probed_at"] == EARLIER
    assert len(answer["notes"]) == 1
    assert "The live probe through your job 7001 failed" in answer["notes"][0]
    assert words in answer["notes"][0]
    kept = load_probe(tmp_path, "node0001")
    assert kept is not None and kept.probed_at == EARLIER


def test_a_failing_live_probe_with_no_cache_has_no_probe(tmp_path: Path) -> None:
    scheduler = FakeScheduler(job=MY_JOB, probe=subprocess.TimeoutExpired(["srun"], 60.0))

    answer = detail(scheduler, tmp_path)

    assert answer["available"] is True
    assert answer["probe"] is None and answer["probed_at"] is None
    assert answer["sources"] == {"profile": "slurm", "probe": None}
    assert answer["job"] == {"id": "7001", "name": "crab_osu", "user": "alice"}
    assert any("did not answer" in note for note in answer["notes"])
    assert any("No probe" in note for note in answer["notes"])
    assert not (tmp_path / "probes").exists()


@pytest.mark.parametrize("text", ["", "not json", "[]", '{"topology": {}}', '{"node": 3}'])
def test_a_live_answer_that_is_not_a_probe_result_counts_as_a_failure(
    tmp_path: Path, text: str
) -> None:
    answer = detail(FakeScheduler(job=MY_JOB, probe=text), tmp_path)

    assert answer["probe"] is None
    assert "not a crab probe result" in answer["notes"][0]
    assert not (tmp_path / "probes").exists()


def test_probe_warnings_become_notes(tmp_path: Path) -> None:
    result = {**four_gpu_probe(), "warnings": ["2 of the 4 GPUs sysfs lists are visible"]}
    answer = detail(FakeScheduler(job=MY_JOB, probe=probe_text(result)), tmp_path)

    assert answer["notes"] == ["The probe warned: 2 of the 4 GPUs sysfs lists are visible"]


def test_an_unwritable_cache_only_adds_a_note(tmp_path: Path) -> None:
    blocked = tmp_path / "probes"
    blocked.write_text("a file where the folder should be")
    answer = detail(FakeScheduler(job=MY_JOB, probe=probe_text(four_gpu_probe())), tmp_path)

    assert answer["sources"]["probe"] == "probe-live"
    assert answer["notes"] == ["The live probe could not be saved to the cache."]


# --------------------------------------------------------------------------- #
# no own job: no srun at all
# --------------------------------------------------------------------------- #
def test_without_an_own_job_there_is_no_srun_and_the_host_cache_answers(tmp_path: Path) -> None:
    cached = four_gpu_probe()
    save_probe(tmp_path, "node0001", cached, EARLIER, GPU_KEY)
    scheduler = FakeScheduler(job=None, probe=AssertionError("srun must not run"))

    answer = detail(scheduler, tmp_path)

    assert scheduler.names() == ["node_line", "own_job_on"]
    assert answer["job"] is None
    assert answer["sources"] == {"profile": "slurm", "probe": "probe-cache-host"}
    assert answer["probe"] == cached["node"] and answer["probed_at"] == EARLIER
    assert answer["notes"] == ["You have no running job on node0001, so there is no live probe."]


def test_without_a_host_cache_the_profile_cache_of_another_node_answers(tmp_path: Path) -> None:
    other = four_gpu_probe("node0009")
    save_probe(tmp_path, "node0009", other, LATER, GPU_KEY)
    scheduler = FakeScheduler(job=None, probe=AssertionError("srun must not run"))

    answer = detail(scheduler, tmp_path)

    assert "probe_via_job" not in scheduler.names()
    assert answer["sources"]["probe"] == "probe-cache-profile"
    assert answer["probe"] == other["node"] and answer["probed_at"] == LATER
    assert any("node0009" in note and "same hardware profile" in note for note in answer["notes"])


def test_the_host_cache_beats_a_newer_profile_cache(tmp_path: Path) -> None:
    save_probe(tmp_path, "node0001", four_gpu_probe(), EARLIER, GPU_KEY)
    save_probe(tmp_path, "node0009", four_gpu_probe("node0009"), LATER, GPU_KEY)

    answer = detail(FakeScheduler(), tmp_path)

    assert answer["sources"]["probe"] == "probe-cache-host" and answer["probed_at"] == EARLIER


def test_no_cache_at_all_gives_no_probe_and_says_so(tmp_path: Path) -> None:
    answer = detail(FakeScheduler(), tmp_path)

    assert answer["available"] is True
    assert answer["probe"] is None and answer["probed_at"] is None
    assert answer["sources"] == {"profile": "slurm", "probe": None}
    assert answer["notes"][-1].startswith("No probe of this node")


# --------------------------------------------------------------------------- #
# unavailable
# --------------------------------------------------------------------------- #
def test_a_host_sinfo_does_not_list_is_unavailable_and_runs_nothing_else(tmp_path: Path) -> None:
    scheduler = FakeScheduler(line="")

    answer = detail(scheduler, tmp_path, host="ghost01")

    assert answer["available"] is False
    assert answer["host"] == "ghost01"
    assert "ghost01" in answer["notes"][0]
    assert answer["probe"] is None and answer["profile"] is None and answer["state"] is None
    assert scheduler.names() == ["node_line"]


def test_a_failing_sinfo_is_unavailable_and_names_the_host(tmp_path: Path) -> None:
    answer = detail(FakeScheduler(line=None), tmp_path)

    assert answer["available"] is False
    assert "node0001" in answer["notes"][0] and "sinfo" in answer["notes"][0]


# --------------------------------------------------------------------------- #
# the payload
# --------------------------------------------------------------------------- #
def test_the_payload_has_exactly_the_documented_keys(tmp_path: Path) -> None:
    block = {"gpu_vendor": "nvidia", "gpus": [{}, {}, {}, {}], "nics": []}
    answer = detail(FakeScheduler(), tmp_path, topology=block)

    assert list(answer) == [
        "schema",
        "node_detail_version",
        "host",
        "available",
        "state",
        "profile",
        "job",
        "topology",
        "probe",
        "sources",
        "probed_at",
        "notes",
    ]
    assert answer["schema"] == 2 and answer["node_detail_version"] == 1
    assert answer["host"] == "node0001" and answer["state"] == "mixed"
    assert answer["topology"] == block
    assert answer["profile"]["gres"] == GPU_GRES
    assert json.loads(json.dumps(answer)) == answer


# A described GPU node: 4 GPUs, 32 CPUs in two NUMA domains.
GPU_NODE_BLOCK = {
    "gpu_vendor": "nvidia",
    "numa": {"0": "0-15", "1": "16-31"},
    "gpus": [{"numa": 0}, {"numa": 0}, {"numa": 1}, {"numa": 1}],
    "nics": [],
}
THREADED = {
    "gpu_vendor": "nvidia",
    "numa": {"0": "0-63"},
    "physical": {"0": "0-31"},
    "gpus": [{}, {}, {}, {}],
    "nics": [],
}


def node_line(cpus: str, gres: str = "(null)") -> str:
    return f"node0001|x|{gres}|{cpus}|256000|part|idle\n"


@pytest.mark.parametrize(
    "line, block, why",
    [
        (node_line("112"), GPU_NODE_BLOCK, "4 GPUs and Slurm lists 0"),
        (node_line("112", "gpu:4"), GPU_NODE_BLOCK, "32 CPUs and Slurm lists 112"),
        (node_line("48", "gpu:4"), THREADED, "64 CPUs and Slurm lists 48"),
        (node_line("32", "gpu:2"), GPU_NODE_BLOCK, "4 GPUs and Slurm lists 2"),
    ],
)
def test_a_description_of_another_node_is_dropped_with_a_note(
    line: str, block: dict[str, Any], why: str, tmp_path: Path
) -> None:
    answer = detail(FakeScheduler(line=line), tmp_path, topology=block)

    assert answer["topology"] is None
    assert f"The preset's node description is not used: it has {why}." in answer["notes"]


@pytest.mark.parametrize(
    "line, block",
    [
        (node_line("32", "gpu:4"), GPU_NODE_BLOCK),
        (node_line("16", "gpu:4"), GPU_NODE_BLOCK),  # could be the physical cores of 32 threads
        (node_line("32", "gpu:4"), THREADED),
        (node_line("64", "gpu:4"), THREADED),
        (node_line("N/A", "gpu:4"), GPU_NODE_BLOCK),  # Slurm gave no CPU number
        (node_line("7", "gpu:4"), {"gpu_vendor": "nvidia", "gpus": [{}, {}, {}, {}], "nics": []}),
    ],
)
def test_a_description_nothing_contradicts_is_kept(
    line: str, block: dict[str, Any], tmp_path: Path
) -> None:
    answer = detail(FakeScheduler(line=line), tmp_path, topology=block)

    assert answer["topology"] == block
    assert not any("is not used" in note for note in answer["notes"])


def test_a_leaf_description_that_does_not_fit_is_not_used(tmp_path: Path) -> None:
    scheduler = FakeScheduler(line=node_line("112"))

    answer = slurm_node_detail(
        "node0001",
        scheduler,
        tmp_path,
        None,
        NOW,
        schema=2,
        user="alice",
        documented=lambda: GPU_NODE_BLOCK,
    )

    assert answer["topology"] is None and answer["sources"]["probe"] is None
    assert any("leaf is not used: it has 4 GPUs" in note for note in answer["notes"])


def test_a_leaf_description_that_fits_replaces_a_preset_one_that_does_not(tmp_path: Path) -> None:
    cpu_block = {"gpu_vendor": "none", "numa": {"0": "0-111"}, "gpus": [], "nics": []}

    answer = slurm_node_detail(
        "node0001",
        FakeScheduler(line=node_line("112")),
        tmp_path,
        GPU_NODE_BLOCK,
        NOW,
        schema=2,
        user="alice",
        documented=lambda: cpu_block,
    )

    assert answer["topology"] == cpu_block and answer["sources"]["probe"] == "documented"
    assert not any("is not used" in note for note in answer["notes"])


def test_the_unavailable_payload_has_the_same_keys(tmp_path: Path) -> None:
    ok = detail(FakeScheduler(), tmp_path)
    gone = detail(FakeScheduler(line=""), tmp_path)

    assert list(gone) == list(ok)
    assert gone["sources"] == {"profile": None, "probe": None}


# --------------------------------------------------------------------------- #
# a local preset
# --------------------------------------------------------------------------- #
def run_must_not_happen(argv: list[str], timeout: float) -> str:
    raise AssertionError("no probe may run for another machine")


def local(
    host: str,
    root: Path,
    this_host: str = "lab01.office.example",
    run: Any = run_must_not_happen,
) -> dict[str, Any]:
    return local_node_detail(
        host,
        {"lab01": 16, "lab02": 16, "lab03": None},
        2,
        this_host,
        run,
        root,
        None,
        NOW,
        schema=2,
    )


def test_a_local_host_that_is_this_machine_probes_live_in_process_argv(tmp_path: Path) -> None:
    result = four_gpu_probe("lab01")
    seen: list[tuple[list[str], float]] = []

    def run(argv: list[str], timeout: float) -> str:
        seen.append((argv, timeout))
        return probe_text(result)

    answer = local("lab01", tmp_path, run=run)

    assert seen == [(LIVE_ARGV, 60.0)]
    assert answer["sources"] == {"profile": "preset", "probe": "probe-live"}
    assert answer["probe"] == result["node"] and answer["probed_at"] == NOW
    assert answer["profile"] == {
        "cpus": 16,
        "memory_mb": None,
        "gres": None,
        "gpus": 2,
        "gpu_type": None,
        "features": [],
        "partitions": [],
    }
    assert answer["state"] is None and answer["job"] is None
    assert load_probe(tmp_path, "lab01") is not None


def test_another_local_host_runs_nothing_and_answers_from_the_cache(tmp_path: Path) -> None:
    cached = four_gpu_probe("lab02")
    save_probe(tmp_path, "lab02", cached, EARLIER, None)

    answer = local("lab02", tmp_path)

    assert answer["sources"] == {"profile": "preset", "probe": "probe-cache-host"}
    assert answer["probe"] == cached["node"] and answer["probed_at"] == EARLIER
    assert answer["notes"] == ["lab02 is not this machine, so there is no live probe."]


def test_another_local_host_with_no_cache_has_no_probe(tmp_path: Path) -> None:
    answer = local("lab03", tmp_path)

    assert answer["available"] is True and answer["probe"] is None
    assert answer["profile"]["cpus"] is None


def test_a_local_live_failure_falls_back_to_the_cache(tmp_path: Path) -> None:
    save_probe(tmp_path, "lab01", four_gpu_probe("lab01"), EARLIER, None)

    def run(argv: list[str], timeout: float) -> str:
        raise subprocess.TimeoutExpired(argv, timeout)

    answer = local("lab01", tmp_path, run=run)

    assert answer["sources"]["probe"] == "probe-cache-host"
    assert "The live probe failed: it did not answer in 60 s." in answer["notes"]


def test_a_host_the_local_preset_does_not_list_is_unavailable(tmp_path: Path) -> None:
    answer = local("ghost01", tmp_path)

    assert answer["available"] is False and "ghost01" in answer["notes"][0]


# --------------------------------------------------------------------------- #
# the Slurm commands
# --------------------------------------------------------------------------- #
class Runner:
    def __init__(self, answer: str | Exception) -> None:
        self.answer = answer
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


class TimedRunner:
    def __init__(self, answer: str | Exception) -> None:
        self.answer = answer
        self.calls: list[tuple[list[str], float]] = []

    def __call__(self, cmd: list[str], timeout: float) -> str:
        self.calls.append((cmd, timeout))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def slurm_with(runner: Runner, timed: TimedRunner | None = None) -> SlurmScheduler:
    return SlurmScheduler(CrabLogger(), "/unused", runner=runner, timed_runner=timed)


def test_node_line_asks_sinfo_for_one_node() -> None:
    runner = Runner(GPU_LINE)

    assert slurm_with(runner).node_line("node0001") == GPU_LINE
    assert runner.calls == [
        ["sinfo", "-a", "-N", "-n", "node0001", "-h", "-o", "%N|%f|%G|%c|%m|%P|%T"]
    ]


def test_node_line_is_none_when_sinfo_fails_and_empty_when_it_prints_nothing() -> None:
    assert slurm_with(Runner(FileNotFoundError("sinfo"))).node_line("n1") is None
    assert slurm_with(Runner(subprocess.CalledProcessError(1, ["sinfo"]))).node_line("n1") is None
    assert slurm_with(Runner("")).node_line("n1") == ""


def test_own_job_on_asks_squeue_for_my_running_jobs_without_w() -> None:
    runner = Runner("7001|alice|crab_osu|node0001\n7002|alice|other|node0002\n")

    job = slurm_with(runner).own_job_on("node0001", "alice")

    assert runner.calls == [["squeue", "-u", "alice", "-t", "R", "-h", "-o", "%A|%u|%j|%N"]]
    assert job == NodeJob(id="7001", user="alice", name="crab_osu")


def test_own_job_on_picks_the_first_job_whose_nodelist_holds_the_host() -> None:
    answer = (
        "7001|alice|first|node[0010-0012]\n"
        "7002|alice|second|node[0001-0003,0020]\n"
        "7003|alice|third|node0002\n"
    )

    job = slurm_with(Runner(answer)).own_job_on("node0002", "alice")

    assert job == NodeJob(id="7002", user="alice", name="second")


def test_own_job_on_is_none_when_no_job_holds_the_host() -> None:
    answer = "7001|alice|first|node[0010-0012]\n7002|alice|second|node0020\n"

    assert slurm_with(Runner(answer)).own_job_on("node0001", "alice") is None


def test_own_job_on_skips_a_line_with_an_unreadable_nodelist() -> None:
    answer = "7001|alice|first|node[0010\n7002|alice|second|node0001\n"

    job = slurm_with(Runner(answer)).own_job_on("node0001", "alice")

    assert job == NodeJob(id="7002", user="alice", name="second")


def test_own_job_on_keeps_a_job_name_with_a_bar_whole() -> None:
    job = slurm_with(Runner("7001|alice|a|b|c|n1\n")).own_job_on("n1", "alice")

    assert job == NodeJob(id="7001", user="alice", name="a|b|c")


@pytest.mark.parametrize("answer", ["", "\n", "garbage\n", "|alice|x|n1\n", "7001|alice|x|\n"])
def test_own_job_on_is_none_without_a_job(answer: str) -> None:
    assert slurm_with(Runner(answer)).own_job_on("n1", "alice") is None


@pytest.mark.parametrize(
    "failure", [FileNotFoundError("squeue"), subprocess.CalledProcessError(1, ["squeue"])]
)
def test_own_job_on_lets_a_squeue_failure_through_so_it_is_not_mistaken_for_no_job(
    failure: Exception,
) -> None:
    with pytest.raises(type(failure)):
        slurm_with(Runner(failure)).own_job_on("n1", "alice")


@pytest.mark.parametrize(
    "failure", [FileNotFoundError("squeue"), subprocess.CalledProcessError(1, ["squeue"])]
)
def test_a_failing_squeue_says_so_and_runs_no_srun(tmp_path: Path, failure: Exception) -> None:
    scheduler = FakeScheduler(squeue=failure, probe=AssertionError("srun must not run"))

    answer = detail(scheduler, tmp_path)

    assert answer["job"] is None and answer["available"] is True
    assert "probe_via_job" not in scheduler.names()
    assert answer["notes"][0] == "squeue failed, cannot look for your job on node0001."
    assert not any("no running job" in note for note in answer["notes"])


def test_no_login_name_means_no_job_lookup(tmp_path: Path) -> None:
    scheduler = FakeScheduler()

    answer = slurm_node_detail("node0001", scheduler, tmp_path, None, NOW, schema=2, user="")

    assert scheduler.names() == ["node_line"]
    assert answer["notes"][0] == "The login name is unknown, cannot look for your job on node0001."


def test_a_cache_file_name_is_never_a_path(tmp_path: Path) -> None:
    for bad in ("/etc/foo", "a/../../b", "", "..", "-n", "a b"):
        with pytest.raises(ValueError):
            save_probe(tmp_path, bad, four_gpu_probe(), NOW, None)
    assert not (tmp_path / "probes").exists()


@pytest.mark.parametrize("name", ["localhost", "127.0.0.1", "::1"])
def test_loopback_names_are_this_machine_for_a_local_preset(tmp_path: Path, name: str) -> None:
    result = four_gpu_probe("devbox")
    seen: list[list[str]] = []

    def run(argv: list[str], timeout: float) -> str:
        seen.append(argv)
        return probe_text(result)

    answer = local_node_detail(
        name, {name: 8}, 0, "devbox.office.example", run, tmp_path, None, NOW, schema=2
    )

    assert seen == [LIVE_ARGV]
    assert answer["sources"]["probe"] == "probe-live"


def test_a_loopback_probe_that_cannot_be_filed_still_answers(tmp_path: Path) -> None:
    answer = local_node_detail(
        "::1",
        {"::1": 8},
        0,
        "devbox",
        lambda argv, timeout: probe_text(four_gpu_probe()),
        tmp_path,
        None,
        NOW,
        schema=2,
    )

    assert answer["sources"]["probe"] == "probe-live"
    assert answer["notes"] == ["The live probe could not be saved to the cache."]


def test_probe_via_job_runs_srun_overlapping_the_job_on_one_task_of_the_node() -> None:
    timed = TimedRunner('{"node": {}}')

    text = slurm_with(Runner(""), timed).probe_via_job("7001", "node0001", LIVE_ARGV, 60.0)

    assert text == '{"node": {}}'
    assert timed.calls == [
        (
            ["srun", "--overlap", "--jobid", "7001", "-w", "node0001", "-N1", "-n1", *LIVE_ARGV],
            60.0,
        )
    ]


def test_probe_via_job_lets_the_failure_through_for_the_caller_to_report() -> None:
    timed = TimedRunner(subprocess.TimeoutExpired(["srun"], 5.0))
    with pytest.raises(subprocess.TimeoutExpired):
        slurm_with(Runner(""), timed).probe_via_job("7001", "n1", LIVE_ARGV, 5.0)


def test_the_default_timed_runner_returns_stdout_raises_on_exit_and_on_timeout() -> None:
    assert slurm._default_timed_runner([sys.executable, "-c", "print('ok')"], 30.0) == "ok\n"
    with pytest.raises(subprocess.CalledProcessError) as failed:
        slurm._default_timed_runner(
            [sys.executable, "-c", "import sys; sys.stderr.write('boom'); sys.exit(3)"], 30.0
        )
    assert failed.value.returncode == 3 and failed.value.stderr == "boom"
    with pytest.raises(subprocess.TimeoutExpired):
        slurm._default_timed_runner([sys.executable, "-c", "import time; time.sleep(30)"], 0.3)


# --------------------------------------------------------------------------- #
# crab probe --save
# --------------------------------------------------------------------------- #
def run_probe_save(
    monkeypatch: pytest.MonkeyPatch, root: Path, node: dict[str, Any], **options: Any
) -> None:
    monkeypatch.setattr(contract, "_CRAB_ROOT", root)
    monkeypatch.setattr(contract, "node_profile_key", lambda host: GPU_KEY)
    monkeypatch.setattr(probe, "_read_node", lambda args: node)
    monkeypatch.setattr(probe, "visible_gpu_count", lambda: 4)
    monkeypatch.setattr(probe, "_run_nvidia_smi", lambda arguments: None)
    monkeypatch.setenv("SLURMD_NODENAME", node["hostname"])
    defaults = {
        "sysfs": "/sys",
        "node_file": None,
        "json": True,
        "check": False,
        "preset": None,
        "topology_file": None,
        "save": True,
    }
    probe.handle_probe(argparse.Namespace(**{**defaults, **options}))


def test_probe_save_writes_the_answer_to_the_cache_path(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    node = four_gpu_probe("node0007.cluster.example")["node"]
    run_probe_save(monkeypatch, tmp_path, node)

    printed = json.loads(capsys.readouterr().out)
    cached = load_probe(tmp_path / "data", "node0007")
    assert cached is not None
    assert cached.probe == printed
    assert cached.profile_key == GPU_KEY
    assert cached.host == "node0007"
    moment = datetime.fromisoformat(cached.probed_at.replace("Z", "+00:00"))
    assert abs(datetime.now(timezone.utc) - moment) < timedelta(minutes=5)


@pytest.mark.parametrize("hostname", ["/etc/foo", "a/../../b", ""])
def test_probe_save_refuses_a_host_name_that_is_not_a_plain_name(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    hostname: str,
) -> None:
    node = {**four_gpu_probe()["node"], "hostname": hostname}
    with pytest.raises(SystemExit) as exit_info:
        run_probe_save(monkeypatch, tmp_path, node)

    assert exit_info.value.code == 1
    assert "could not save the probe" in capsys.readouterr().err
    assert not (tmp_path / "data").exists()


@pytest.mark.parametrize("option", [{"node_file": "saved.json"}, {"check": True}])
def test_probe_save_refuses_node_file_and_check(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    option: dict[str, Any],
) -> None:
    node = four_gpu_probe("node0007")["node"]
    with pytest.raises(SystemExit) as exit_info:
        run_probe_save(monkeypatch, tmp_path, node, **option)

    assert exit_info.value.code == 2
    err = capsys.readouterr().err
    assert "--save" in err and "--check" in err and "--node-file" in err
    assert not (tmp_path / "data").exists()


def test_probe_without_save_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    node = four_gpu_probe("node0007")["node"]
    run_probe_save(monkeypatch, tmp_path, node, save=False)

    capsys.readouterr()
    assert not (tmp_path / "data").exists()


def test_the_same_cpus_memory_and_gres_with_other_features_answer_last(tmp_path: Path) -> None:
    cpus, memory, gres, _ = GPU_KEY.split("|")
    other = four_gpu_probe("node0009")
    save_probe(tmp_path, "node0009", other, LATER, f"{cpus}|{memory}|{gres}|admin,extra")
    save_probe(tmp_path, "node0008", four_gpu_probe("node0008"), LATER, f"{cpus}|1|{gres}|admin")
    scheduler = FakeScheduler(job=None, probe=AssertionError("srun must not run"))

    answer = detail(scheduler, tmp_path)

    assert answer["sources"]["probe"] == "probe-cache-hardware"
    assert answer["probe"] == other["node"]
    assert any("node0009" in note and "other features" in note for note in answer["notes"])


def test_unknown_cpus_or_memory_are_never_the_same_hardware() -> None:
    assert hardware_part("64|256000|(null)|cpu") == "64|256000|(null)"
    assert hardware_part("None|256000|(null)|cpu") is None
    assert hardware_part("64|None|(null)|") is None
