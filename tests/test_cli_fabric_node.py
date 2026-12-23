"""`crab fabric --node HOST [-p PRESET] --json`: one node in detail.

`gather_node_detail` runs through a real `SlurmScheduler` with recording runners (a real `srun`
is never called) and the patched preset loader; the CLI is run in-process like
`tests/test_cli_fabric.py`. Probe caches live under `tmp_path`. The JSON fixtures
`node-*.json` under `src/crab/webui/tests/fixtures/fabric/` are compared with fresh output;
`CRAB_UPDATE_FIXTURES=1` rewrites them.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from crab.cli import contract
from crab.cli.main import cli_router
from crab.core.allocation.node_detail import save_probe
from crab.core.execution.probe_gpu_links import parse_topo_matrix
from crab.core.execution.probe_topology import build_topology
from crab.core.execution.scheduler import slurm
from crab.core.execution.settings import ExecutionSettings, from_preset
from fabric_synth import SHAPES, HiddenRunner, OwnJob
from test_node_detail import (
    EARLIER,
    GPU_GRES,
    GPU_LINE,
    LIVE_ARGV,
    four_gpu_probe,
    probe_text,
)
from test_node_detail import (
    FIXTURES as PROBE_FIXTURES,
)

LOADER = "crab.cli.orchestrator.load_environment_config"
WEB_FIXTURES = Path(__file__).resolve().parent.parent / "src/crab/webui/tests/fixtures/fabric"
FIXED_NOW = datetime(2026, 3, 1, 12, 0, 0, tzinfo=timezone.utc)
SINFO_NODE_CMD = ["sinfo", "-a", "-N", "-n", "node0001", "-h", "-o", "%N|%f|%G|%c|%m|%P|%T"]
SQUEUE_ME_CMD = ["squeue", "-u", "alice", "-t", "R", "-h", "-o", "%A|%u|%j|%N"]
SRUN_CMD = ["srun", "--overlap", "--jobid", "7001", "-w", "node0001", "-N1", "-n1", *LIVE_ARGV]
H100_LINE = "node0101|gpu,h100|gpu:h100:8|96|2048000|gpu_part|allocated\n"
CPU_LINE = "cpu0001|intel|(null)|64|256000|cpu_part|idle\n"


class Recorder:
    """A Slurm runner that records its calls; an exception as an answer is raised."""

    def __init__(self, answers: dict[tuple[str, ...], str | Exception]) -> None:
        self.answers = answers
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(cmd)
        answer = self.answers.get(tuple(cmd))
        if answer is None:
            raise AssertionError(f"unexpected command {cmd}")
        if isinstance(answer, Exception):
            raise answer
        return answer


class Srun:
    """A timed runner that records its calls and answers like `srun` would."""

    def __init__(self, answer: str | Exception) -> None:
        self.answer = answer
        self.calls: list[tuple[list[str], float]] = []

    def __call__(self, cmd: list[str], timeout: float) -> str:
        self.calls.append((cmd, timeout))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def gpu_runner(job: str = "7001|alice|crab_osu|node0001\n") -> Recorder:
    return Recorder({tuple(SINFO_NODE_CMD): GPU_LINE, tuple(SQUEUE_ME_CMD): job})


def _loaded(preset: dict[str, Any], name: str = "lab") -> dict[str, ExecutionSettings]:
    return {"settings": from_preset(preset, name)}


def gather(runner: Recorder, srun: Srun | None, root: Path, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("now", lambda: FIXED_NOW)
    kwargs.setdefault("user", "alice")
    return contract.gather_node_detail(
        "node0001", runner=runner, timed_runner=srun, data_dir=root, **kwargs
    )


def test_a_slurm_node_with_an_own_job_is_probed_live_through_one_srun(tmp_path: Path) -> None:
    runner, srun = gpu_runner(), Srun(probe_text(four_gpu_probe()))

    data = gather(runner, srun, tmp_path)

    assert data["schema"] == contract.CONTRACT_SCHEMA == 2
    assert data["node_detail_version"] == 1
    assert data["sources"] == {"profile": "slurm", "probe": "probe-live"}
    assert data["probed_at"] == "2026-03-01T12:00:00Z"
    assert data["profile"]["gres"] == GPU_GRES
    assert data["job"] == {"id": "7001", "name": "crab_osu", "user": "alice"}
    assert runner.calls == [SINFO_NODE_CMD, SQUEUE_ME_CMD]
    assert srun.calls == [(SRUN_CMD, 60.0)]
    assert (tmp_path / "probes" / "node0001.json").is_file()


def test_without_an_own_job_no_srun_runs(tmp_path: Path) -> None:
    runner = gpu_runner(job="")
    srun = Srun(AssertionError("srun must not run"))
    save_probe(tmp_path, "node0001", four_gpu_probe(), EARLIER, None)

    data = gather(runner, srun, tmp_path)

    assert srun.calls == []
    assert data["job"] is None
    assert data["sources"]["probe"] == "probe-cache-host"


def test_a_failing_srun_falls_back_to_the_cache_and_still_answers(tmp_path: Path) -> None:
    save_probe(tmp_path, "node0001", four_gpu_probe(), EARLIER, None)
    srun = Srun(subprocess.TimeoutExpired(SRUN_CMD, 60.0))

    data = gather(gpu_runner(), srun, tmp_path)

    assert data["available"] is True
    assert data["sources"]["probe"] == "probe-cache-host"
    assert "did not answer in 60 s" in data["notes"][0]


def test_a_host_sinfo_does_not_know_is_unavailable(tmp_path: Path) -> None:
    runner = Recorder({tuple(SINFO_NODE_CMD): ""})

    data = gather(runner, None, tmp_path)

    assert data["available"] is False
    assert "node0001" in data["notes"][0]
    assert runner.calls == [SINFO_NODE_CMD]


def test_the_preset_topology_block_comes_through_verbatim(tmp_path: Path) -> None:
    block = four_gpu_probe()["topology"]
    preset = {"scheduler": "slurm", "topology": block}
    with patch(LOADER, return_value=_loaded(preset, "gpu")):
        data = gather(gpu_runner(), Srun(probe_text(four_gpu_probe())), tmp_path, preset="gpu")

    assert data["topology"] == block


def test_a_preset_without_a_topology_gives_null(tmp_path: Path) -> None:
    with patch(LOADER, return_value=_loaded({"scheduler": "slurm"}, "gpu")):
        data = gather(gpu_runner(), Srun(probe_text(four_gpu_probe())), tmp_path, preset="gpu")

    assert data["topology"] is None


def test_a_local_preset_runs_no_slurm_command(tmp_path: Path) -> None:
    runner = Recorder({})
    preset = {"scheduler": "local", "hosts": ["lab01:16", "lab02:16"]}
    local_runs: list[tuple[list[str], float]] = []

    def local_runner(argv: list[str], timeout: float) -> str:
        local_runs.append((argv, timeout))
        return probe_text(four_gpu_probe("lab01"))

    with patch(LOADER, return_value=_loaded(preset)):
        here = contract.gather_node_detail(
            "lab01",
            runner=runner,
            preset="lab",
            data_dir=tmp_path,
            local_runner=local_runner,
            this_host="lab01.office.example",
            now=lambda: FIXED_NOW,
        )
        elsewhere = contract.gather_node_detail(
            "lab02",
            runner=runner,
            preset="lab",
            data_dir=tmp_path,
            local_runner=local_runner,
            this_host="lab01.office.example",
            now=lambda: FIXED_NOW,
        )

    assert runner.calls == []
    assert local_runs == [(LIVE_ARGV, 60.0)]
    assert here["sources"] == {"profile": "preset", "probe": "probe-live"}
    assert elsewhere["sources"] == {"profile": "preset", "probe": None}
    assert elsewhere["profile"]["cpus"] == 16


def test_an_unknown_preset_is_an_error_answer(tmp_path: Path) -> None:
    runner = gpu_runner()
    data = gather(runner, None, tmp_path, preset="no-such-preset")

    assert data["schema"] == 2 and "no-such-preset" in data["error"]
    assert runner.calls == []


@pytest.mark.parametrize("host", ["node[1-3]", "-n", "../x", "a,b", ""])
def test_a_host_that_is_not_a_plain_node_name_is_an_error_answer(host: str) -> None:
    runner = Recorder({})
    data = contract.gather_node_detail(host, runner=runner)

    assert data["schema"] == 2 and "not a node name" in data["error"]
    assert runner.calls == []


def test_the_profile_key_of_a_node_comes_from_one_sinfo_call() -> None:
    runner = Recorder({tuple(SINFO_NODE_CMD): GPU_LINE})

    key = contract.node_profile_key("node0001", runner)

    assert key == f"32|512000|{GPU_GRES}|a100,gpu"
    assert runner.calls == [SINFO_NODE_CMD]
    assert contract.node_profile_key("node0001", Recorder({tuple(SINFO_NODE_CMD): ""})) is None
    failing = Recorder({tuple(SINFO_NODE_CMD): FileNotFoundError("sinfo")})
    assert contract.node_profile_key("node0001", failing) is None


# --------------------------------------------------------------------------- #
# the command line
# --------------------------------------------------------------------------- #
def _crab(monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["crab", *args])
    cli_router()


def _cluster(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, srun: Srun) -> Recorder:
    runner = gpu_runner()
    monkeypatch.setattr(slurm, "_default_runner", runner)
    monkeypatch.setattr(slurm, "_default_timed_runner", srun)
    monkeypatch.setattr(contract, "_CRAB_ROOT", tmp_path)
    monkeypatch.setattr(contract, "_login_user", lambda: "alice")
    return runner


def test_the_cli_prints_compact_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    srun = Srun(probe_text(four_gpu_probe()))
    _cluster(monkeypatch, tmp_path, srun)
    _crab(monkeypatch, "fabric", "--node", "node0001", "--json")

    out = capsys.readouterr().out
    assert out.count("\n") == 1 and '": ' not in out
    data = json.loads(out)
    assert data["host"] == "node0001" and data["sources"]["probe"] == "probe-live"
    assert srun.calls == [(SRUN_CMD, 60.0)]
    assert (tmp_path / "data" / "probes" / "node0001.json").is_file()


def test_the_cli_prints_a_short_summary(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    _cluster(monkeypatch, tmp_path, Srun(probe_text(four_gpu_probe())))
    _crab(monkeypatch, "fabric", "--node", "node0001")

    out = capsys.readouterr().out
    assert not out.lstrip().startswith("{")
    assert "node0001: mixed" in out
    assert "4 GPUs (a100)" in out
    assert "probe (probe-live" in out and "4 GPUs, 4 NIC ports" in out
    assert "your job: 7001 crab_osu" in out


def test_the_cli_says_so_for_an_unavailable_node(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    runner = Recorder({tuple(SINFO_NODE_CMD): ""})
    monkeypatch.setattr(slurm, "_default_runner", runner)
    _crab(monkeypatch, "fabric", "--node", "node0001")

    assert "Slurm has no node named node0001." in capsys.readouterr().out


def test_an_empty_node_name_is_refused_not_treated_as_absent(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    runner = Recorder({})
    monkeypatch.setattr(slurm, "_default_runner", runner)
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "fabric", "--node", "", "--json")

    assert exit_info.value.code == 1
    assert "not a node name" in json.loads(capsys.readouterr().out)["error"]
    assert runner.calls == []


def test_a_local_preset_with_the_default_localhost_host_probes_live(tmp_path: Path) -> None:
    preset = {"scheduler": "local", "hosts": ["localhost"]}
    seen: list[list[str]] = []

    def local_runner(argv: list[str], timeout: float) -> str:
        seen.append(argv)
        return probe_text(four_gpu_probe("devbox"))

    with patch(LOADER, return_value=_loaded(preset)):
        data = contract.gather_node_detail(
            "localhost",
            runner=Recorder({}),
            preset="lab",
            data_dir=tmp_path,
            local_runner=local_runner,
            this_host="devbox.office.example",
            now=lambda: FIXED_NOW,
        )

    assert seen == [LIVE_ARGV]
    assert data["sources"] == {"profile": "preset", "probe": "probe-live"}


def test_node_and_state_exclude_each_other(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "fabric", "--node", "node0001", "--state", "--json")

    assert exit_info.value.code == 2
    assert "not allowed with" in capsys.readouterr().err


def test_the_cli_fails_on_an_unknown_preset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        _crab(monkeypatch, "fabric", "--node", "node0001", "-p", "no-such-preset", "--json")

    assert exit_info.value.code == 1
    assert "no-such-preset" in json.loads(capsys.readouterr().out)["error"]


# --------------------------------------------------------------------------- #
# the committed fixtures
# --------------------------------------------------------------------------- #
def under_switch(switch: int, pci: str) -> list[str]:
    """One PCIe switch holds two GPUs and their NIC, as the probed distance matrix says."""
    bus = 0x10 + switch * 0x20
    return [f"pci0000:{bus:02x}", f"0000:{bus + 1:02x}:00.0", pci]


def eight_gpu_probe(hostname: str = "node0101") -> dict[str, Any]:
    """A `crab probe --json` answer for an 8-GPU NVSwitch node with 4 NICs (hand-built sysfs data).

    The distance matrix is the hand-written `nvidia-smi topo -m` sample of the same shape.
    """
    gpus, nics, info = [], [], []
    for index in range(8):
        pci = f"0000:{0x17 + index * 0x10:02x}:00.0"
        gpus.append(
            {
                "pci": pci,
                "vendor": "nvidia",
                "numa": index // 4,
                "pci_path": under_switch(index // 2, pci),
            }
        )
        info.append(
            {"index": index, "name": "NVIDIA H100 80GB HBM3", "memory_mib": 81559, "pci": pci}
        )
    for index in range(4):
        pci = f"0000:{0x17 + index * 0x20:02x}:00.1"
        nics.append(
            {
                "dev": f"mlx5_{index}:1",
                "state": "4: ACTIVE",
                "rate_mbps": 400000,
                "link_layer": "InfiniBand",
                "pci": pci,
                "numa": index // 2,
                "pci_path": under_switch(index, pci),
            }
        )
    node: dict[str, Any] = {
        "hostname": hostname,
        "gpus": gpus,
        "nics": nics,
        "numa_cpulists": {"0": "0-47", "1": "48-95"},
        "core_threads": [[cpu] for cpu in range(96)],
        "cpu": {
            "model": "Intel(R) Xeon(R) Platinum 8480+",
            "sockets": 2,
            "cores_per_socket": 48,
            "threads_per_core": 1,
            "socket_cpulists": {"0": "0-47", "1": "48-95"},
        },
        "memory": {"total_kb": 2097152000, "numa_kb": {"0": 1048576000, "1": 1048576000}},
        "gpu_info": info,
        "gpu_links": parse_topo_matrix(
            (PROBE_FIXTURES / "nvidia_topo_eight_gpu_nvswitch.txt").read_text()
        ),
    }
    block, warnings = build_topology(node, "2026-03-01")
    return {"node": node, "topology": block, "warnings": warnings}


def fixture_payloads(root: Path) -> dict[str, dict[str, Any]]:
    """The committed node fixtures as fresh `gather_node_detail` output.

    `node-live`: a 4-GPU node probed live through the user's own job, with the preset's topology.
    `node-nvswitch`: an 8-GPU NVSwitch node with no job, answered from the cache. `node-cpu`: a
    CPU-only node with no job and no cache, so no probe.
    """
    live = four_gpu_probe()
    live_preset = {"scheduler": "slurm", "topology": live["topology"]}
    with patch(LOADER, return_value=_loaded(live_preset, "gpu")):
        node_live = contract.gather_node_detail(
            "node0001",
            runner=gpu_runner(),
            preset="gpu",
            user="alice",
            data_dir=root / "live",
            timed_runner=Srun(probe_text(live)),
            now=lambda: FIXED_NOW,
        )
    nvswitch = eight_gpu_probe()
    save_probe(
        root / "nvswitch",
        "node0101",
        nvswitch,
        "2026-02-27T09:15:00Z",
        "96|2048000|gpu:h100:8|gpu,h100",
    )
    nvswitch_runner = Recorder(
        {
            ("sinfo", "-a", "-N", "-n", "node0101", "-h", "-o", "%N|%f|%G|%c|%m|%P|%T"): H100_LINE,
            ("squeue", "-u", "alice", "-t", "R", "-h", "-o", "%A|%u|%j|%N"): "",
        }
    )
    node_nvswitch = contract.gather_node_detail(
        "node0101",
        runner=nvswitch_runner,
        user="alice",
        data_dir=root / "nvswitch",
        now=lambda: FIXED_NOW,
    )
    cpu_runner = Recorder(
        {
            ("sinfo", "-a", "-N", "-n", "cpu0001", "-h", "-o", "%N|%f|%G|%c|%m|%P|%T"): CPU_LINE,
            ("squeue", "-u", "alice", "-t", "R", "-h", "-o", "%A|%u|%j|%N"): "",
        }
    )
    node_cpu = contract.gather_node_detail(
        "cpu0001", runner=cpu_runner, user="alice", data_dir=root / "cpu", now=lambda: FIXED_NOW
    )
    hidden = contract.gather_node_detail(
        "node0001",
        runner=HiddenRunner(
            SHAPES["hidden7k"], own_jobs=[OwnJob("1000001", "crab_osu", "node[0001-0002]")]
        ),
        user="alice",
        data_dir=root / "hidden",
        timed_runner=Srun((PROBE_FIXTURES / "four_gpu_six_nic_infiniband_h100.json").read_text()),
        now=lambda: FIXED_NOW,
    )
    return {
        "node-live": node_live,
        "node-nvswitch": node_nvswitch,
        "node-cpu": node_cpu,
        "node-hidden": hidden,
    }


@pytest.mark.parametrize("name", ["node-live", "node-nvswitch", "node-cpu", "node-hidden"])
def test_the_committed_fixtures_match_fresh_output(name: str, tmp_path: Path) -> None:
    fresh = fixture_payloads(tmp_path)[name]
    path = WEB_FIXTURES / f"{name}.json"
    if os.environ.get("CRAB_UPDATE_FIXTURES") == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == fresh


def test_the_fixtures_cover_the_three_cases_the_node_view_draws() -> None:
    live = json.loads((WEB_FIXTURES / "node-live.json").read_text(encoding="utf-8"))
    nvswitch = json.loads((WEB_FIXTURES / "node-nvswitch.json").read_text(encoding="utf-8"))
    cpu = json.loads((WEB_FIXTURES / "node-cpu.json").read_text(encoding="utf-8"))

    assert live["sources"]["probe"] == "probe-live" and live["job"] is not None
    assert live["topology"] is not None and len(live["probe"]["gpus"]) == 4
    assert nvswitch["sources"]["probe"] == "probe-cache-host" and nvswitch["job"] is None
    assert (
        len(nvswitch["probe"]["gpus"]) == 8 and nvswitch["probe"]["gpu_links"]["gpus"][7] == "GPU7"
    )
    assert cpu["probe"] is None and cpu["profile"]["gpus"] == 0 and cpu["sources"]["probe"] is None


def test_the_hidden_fixture_is_a_node_whose_facts_come_from_the_probe_in_its_own_job() -> None:
    hidden = json.loads((WEB_FIXTURES / "node-hidden.json").read_text(encoding="utf-8"))

    assert hidden["node_facts"] == "hidden" and hidden["state"] == "allocated"
    assert hidden["sources"] == {"profile": "probe-live", "probe": "probe-live"}
    assert hidden["profile"]["gpus"] == 4 and hidden["profile"]["gpu_type"] == "h100"
    assert hidden["profile"]["partitions"] == [] and hidden["job"]["id"] == "1000001"
    assert len(hidden["probe"]["gpu_links"]["gpus"]) == 4
