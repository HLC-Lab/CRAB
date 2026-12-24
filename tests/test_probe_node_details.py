"""`crab probe --json` also records CPU, memory and GPU links (what a node-interior view needs).

The sysfs trees are synthetic; the `nvidia-smi topo -m` samples in `tests/fixtures/probe/` are written by
hand from the tool's documented tab-separated format, not captured from a machine.
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from crab.cli import probe
from crab.core.execution.probe_gpu_links import (
    parse_gpu_query,
    parse_nvlink_status,
    parse_topo_matrix,
)
from crab.core.execution.probe_sysfs import collect_cpu, collect_memory, collect_node
from crab.core.execution.probe_topology import build_topology
from crab.core.execution.topology import parse_topology, topology_sha256
from sysfs_fixtures import four_by_four
from topology_fixtures import captured_doc

FIXTURES = Path(__file__).parent / "fixtures" / "probe"

CPUINFO = """processor\t: 0
vendor_id\t: GenuineIntel
model name\t: Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz
cpu MHz\t\t: 2600.000

processor\t: 1
model name\t: Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz
"""


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def two_socket_cpus(sysfs: Path) -> None:
    """2 sockets x 4 cores x 2 threads: thread 0 of core k is cpu k, its sibling is cpu k + 8."""
    for cpu in range(16):
        socket = (cpu % 8) // 4
        core = cpu % 8
        base = sysfs / "devices" / "system" / "cpu" / f"cpu{cpu}" / "topology"
        write(base / "physical_package_id", f"{socket}\n")
        write(base / "core_id", f"{core}\n")
        write(base / "thread_siblings_list", f"{cpu % 8},{cpu % 8 + 8}\n")


def two_numa_memory(sysfs: Path) -> None:
    for number, kb in ((0, 263804052), (1, 264000000)):
        write(
            sysfs / "devices" / "system" / "node" / f"node{number}" / "meminfo",
            f"Node {number} MemTotal:       {kb} kB\nNode {number} MemFree:        1000 kB\n",
        )


def topo(name: str) -> dict[str, Any] | None:
    return parse_topo_matrix((FIXTURES / name).read_text())


def test_cpu_model_sockets_cores_and_threads_come_from_sysfs_and_cpuinfo(tmp_path: Path) -> None:
    two_socket_cpus(tmp_path)
    cpuinfo = tmp_path / "cpuinfo"
    write(cpuinfo, CPUINFO)
    assert collect_cpu(tmp_path, cpuinfo) == {
        "model": "Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz",
        "sockets": 2,
        "cores_per_socket": 4,
        "threads_per_core": 2,
        "socket_cpulists": {"0": "0-3,8-11", "1": "4-7,12-15"},
    }


def test_missing_cpu_files_leave_the_keys_out_and_never_raise(tmp_path: Path) -> None:
    assert collect_cpu(tmp_path, tmp_path / "no-cpuinfo") == {}
    two_socket_cpus(tmp_path)
    assert collect_cpu(tmp_path, tmp_path / "no-cpuinfo") == {
        "sockets": 2,
        "cores_per_socket": 4,
        "threads_per_core": 2,
        "socket_cpulists": {"0": "0-3,8-11", "1": "4-7,12-15"},
    }
    only_model = tmp_path / "other"
    only_model.mkdir()
    write(only_model / "cpuinfo", CPUINFO)
    assert collect_cpu(only_model, only_model / "cpuinfo") == {
        "model": "Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz"
    }


def test_memory_is_the_sum_of_the_numa_domains(tmp_path: Path) -> None:
    two_numa_memory(tmp_path)
    assert collect_memory(tmp_path) == {
        "total_kb": 263804052 + 264000000,
        "numa_kb": {"0": 263804052, "1": 264000000},
    }


def test_memory_without_meminfo_files_is_empty(tmp_path: Path) -> None:
    assert collect_memory(tmp_path) == {}
    write(tmp_path / "devices" / "system" / "node" / "node0" / "meminfo", "garbage\n")
    assert collect_memory(tmp_path) == {}


def test_a_node_keeps_cpu_and_memory_only_when_they_were_read(tmp_path: Path) -> None:
    bare = collect_node(four_by_four(tmp_path / "bare").root, hostname="n1")
    assert "cpu" not in bare and "memory" not in bare
    fs = four_by_four(tmp_path / "full")
    two_socket_cpus(fs.root)
    two_numa_memory(fs.root)
    cpuinfo = tmp_path / "cpuinfo"
    write(cpuinfo, CPUINFO)
    node = collect_node(fs.root, hostname="n1", cpuinfo=cpuinfo)
    assert node["cpu"]["sockets"] == 2 and node["cpu"]["model"].startswith("Intel")
    assert node["memory"]["numa_kb"] == {"0": 263804052, "1": 264000000}


def test_four_gpus_all_nv4_with_two_nics_under_pix() -> None:
    parsed = topo("nvidia_topo_four_gpu_nv4_two_nic.txt")
    assert parsed is not None
    assert parsed["gpus"] == ["GPU0", "GPU1", "GPU2", "GPU3"]
    assert parsed["nics"] == ["NIC0", "NIC1"]
    assert parsed["nic_names"] == {"NIC0": "mlx5_0", "NIC1": "mlx5_1"}
    assert parsed["matrix"]["GPU0"] == {
        "GPU1": "NV4",
        "GPU2": "NV4",
        "GPU3": "NV4",
        "NIC0": "PIX",
        "NIC1": "SYS",
    }
    assert parsed["matrix"]["NIC1"] == {
        "GPU0": "SYS",
        "GPU1": "SYS",
        "GPU2": "PIX",
        "GPU3": "PIX",
        "NIC0": "SYS",
    }
    assert parsed["cpu_affinity"] == {
        "GPU0": "0-15",
        "GPU1": "0-15",
        "GPU2": "16-31",
        "GPU3": "16-31",
    }
    assert parsed["numa_affinity"] == {"GPU0": "0", "GPU1": "0", "GPU2": "1", "GPU3": "1"}


def test_eight_gpus_on_nvswitch_are_nv18_to_each_other() -> None:
    parsed = topo("nvidia_topo_eight_gpu_nvswitch.txt")
    assert parsed is not None
    assert parsed["gpus"] == [f"GPU{i}" for i in range(8)]
    assert parsed["nics"] == [f"NIC{i}" for i in range(4)]
    assert parsed["nic_names"]["NIC3"] == "mlx5_3"
    gpu_to_gpu = {
        cell
        for gpu in parsed["gpus"]
        for other, cell in parsed["matrix"][gpu].items()
        if other.startswith("GPU")
    }
    assert gpu_to_gpu == {"NV18"}
    assert parsed["matrix"]["GPU0"]["NIC0"] == "PIX"
    assert parsed["matrix"]["GPU7"]["NIC3"] == "PIX"
    assert parsed["matrix"]["GPU0"]["NIC3"] == "SYS"
    assert parsed["cpu_affinity"]["GPU5"] == "48-95" and parsed["numa_affinity"]["GPU5"] == "1"


def test_a_pcie_only_box_has_sys_between_gpus_no_nics_and_numa_ids() -> None:
    parsed = topo("nvidia_topo_two_gpu_pcie.txt")
    assert parsed == {
        "gpus": ["GPU0", "GPU1"],
        "nics": [],
        "nic_names": {},
        "matrix": {"GPU0": {"GPU1": "SYS"}, "GPU1": {"GPU0": "SYS"}},
        "cpu_affinity": {"GPU0": "0-23", "GPU1": "24-47"},
        "numa_affinity": {"GPU0": "0", "GPU1": "1"},
    }


def test_an_old_driver_without_affinity_columns_names_nics_by_their_device() -> None:
    parsed = topo("nvidia_topo_old_driver_node.txt")
    assert parsed is not None
    assert parsed["gpus"] == ["GPU0", "GPU1"] and parsed["nics"] == ["mlx5_0"]
    assert parsed["nic_names"] == {"mlx5_0": "mlx5_0"}
    assert parsed["matrix"]["GPU0"] == {"GPU1": "NV2", "mlx5_0": "NODE"}
    assert parsed["cpu_affinity"] == {} and parsed["numa_affinity"] == {}


def test_ansi_escape_codes_are_stripped() -> None:
    text = (FIXTURES / "nvidia_topo_four_gpu_nv4_two_nic.txt").read_text()
    colored = text.replace("NV4", "\x1b[32mNV4\x1b[0m").replace("PIX", "\x1b[1;33mPIX\x1b[0m")
    assert colored != text
    assert parse_topo_matrix(colored) == parse_topo_matrix(text)


def test_text_that_is_not_a_topology_matrix_gives_none() -> None:
    assert parse_topo_matrix("") is None
    assert parse_topo_matrix("nvidia-smi: command not found\n") is None
    assert parse_topo_matrix("NVIDIA-SMI has failed because it couldn't communicate\n") is None
    assert parse_topo_matrix("\tGPU0\tGPU1\n") is None


def test_the_gpu_query_gives_index_name_memory_and_the_sysfs_style_pci_address() -> None:
    parsed = parse_gpu_query((FIXTURES / "nvidia_query_gpu_four_a100.csv").read_text())
    assert [g["index"] for g in parsed] == [0, 1, 2, 3]
    assert parsed[0] == {
        "index": 0,
        "name": "NVIDIA A100-SXM-64GB",
        "memory_mib": 65536,
        "pci": "0000:1d:00.0",
    }
    assert parsed[3]["pci"] == "0000:7d:00.0"


def test_the_gpu_query_skips_lines_it_cannot_read() -> None:
    text = "0, Tesla T4, 15360, 00000000:00:04.0\nbroken\nx, Tesla T4, 1, 00000000:00:05.0\n\n"
    assert parse_gpu_query(text) == [
        {"index": 0, "name": "Tesla T4", "memory_mib": 15360, "pci": "0000:00:04.0"}
    ]
    assert parse_gpu_query("No devices were found\n") == []


def live_node(tmp_path: Path) -> dict[str, Any]:
    fs = four_by_four(tmp_path / "sys")
    two_socket_cpus(fs.root)
    two_numa_memory(fs.root)
    cpuinfo = tmp_path / "cpuinfo"
    write(cpuinfo, CPUINFO)
    return collect_node(fs.root, hostname="n1", cpuinfo=cpuinfo)


def run_live(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    smi: Any,
    **options: Any,
) -> dict[str, Any]:
    node = live_node(tmp_path)
    monkeypatch.setattr(probe, "_read_node", lambda args: node)
    monkeypatch.setattr(probe, "visible_gpu_count", lambda: 4)
    monkeypatch.setattr(probe, "_run_nvidia_smi", smi)
    monkeypatch.setenv("SLURMD_NODENAME", "n1")
    defaults = {"sysfs": "/sys", "node_file": None, "json": True, "check": False}
    args = argparse.Namespace(**{**defaults, "preset": None, "topology_file": None, **options})
    probe.handle_probe(args)
    result: dict[str, Any] = json.loads(capsys.readouterr().out)
    return result


def fake_smi(arguments: list[str]) -> str | None:
    if "topo" in arguments:
        return (FIXTURES / "nvidia_topo_four_gpu_nv4_two_nic.txt").read_text()
    return (FIXTURES / "nvidia_query_gpu_four_a100.csv").read_text()


def test_a_live_run_adds_cpu_memory_gpu_info_and_gpu_links(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    result = run_live(monkeypatch, capsys, tmp_path, fake_smi)
    node = result["node"]
    assert result["warnings"] == []
    assert node["cpu"]["cores_per_socket"] == 4 and node["memory"]["total_kb"] > 0
    assert [g["name"] for g in node["gpu_info"]] == ["NVIDIA A100-SXM-64GB"] * 4
    assert node["gpu_links"]["matrix"]["GPU0"]["GPU1"] == "NV4"
    assert node["gpu_links"]["nic_names"] == {"NIC0": "mlx5_0", "NIC1": "mlx5_1"}


def test_a_live_run_without_nvidia_smi_keeps_only_cpu_and_memory(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    result = run_live(monkeypatch, capsys, tmp_path, lambda arguments: None)
    assert result["warnings"] == []
    assert "cpu" in result["node"] and "memory" in result["node"]
    assert "gpu_info" not in result["node"] and "gpu_links" not in result["node"]


def test_an_nvidia_smi_timeout_leaves_the_gpu_keys_out_with_one_warning(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def slow(arguments: list[str]) -> str | None:
        raise subprocess.TimeoutExpired(cmd="nvidia-smi", timeout=20)

    result = run_live(monkeypatch, capsys, tmp_path, slow)
    assert "gpu_info" not in result["node"] and "gpu_links" not in result["node"]
    assert "cpu" in result["node"]
    assert len(result["warnings"]) == 1
    assert result["warnings"][0].startswith("nvidia-smi gave no answer in 20 s")


def test_unreadable_nvidia_smi_output_leaves_the_gpu_keys_out_without_a_warning(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    result = run_live(monkeypatch, capsys, tmp_path, lambda arguments: "garbage\n")
    assert "gpu_info" not in result["node"] and "gpu_links" not in result["node"]
    assert result["warnings"] == []


def test_a_sysfs_copy_or_a_saved_node_never_calls_nvidia_smi(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def forbidden(arguments: list[str]) -> str | None:
        raise AssertionError("an offline run must not call nvidia-smi")

    for sub, options in (("a", {"sysfs": str(tmp_path / "a" / "sys")}), ("b", {"node_file": "n"})):
        result = run_live(monkeypatch, capsys, tmp_path / sub, forbidden, **options)
        assert "gpu_info" not in result["node"]


def test_reading_a_sysfs_copy_does_not_take_the_model_from_this_machines_cpuinfo(
    tmp_path: Path,
) -> None:
    two_socket_cpus(tmp_path)
    (tmp_path / "bus" / "pci" / "devices").mkdir(parents=True)
    node = probe._read_node(argparse.Namespace(node_file=None, sysfs=str(tmp_path)))
    assert "model" not in node["cpu"] and node["cpu"]["sockets"] == 2


def test_the_topology_block_and_its_hash_are_unchanged_by_the_new_node_keys() -> None:
    node = captured_doc("four_gpu_four_nic_infiniband")["node"]
    old, _ = build_topology(node, "2026-11-01")
    richer = node | {
        "cpu": {"model": "x", "sockets": 2},
        "memory": {"total_kb": 1, "numa_kb": {"0": 1}},
        "gpu_info": [{"index": 0, "name": "x", "memory_mib": 1, "pci": "0000:1d:00.0"}],
        "gpu_links": {"gpus": ["GPU0"], "nics": [], "nic_names": {}, "matrix": {}},
    }
    new, _ = build_topology(richer, "2026-11-01")
    assert json.dumps(new, sort_keys=True) == json.dumps(old, sort_keys=True)
    # Pinned before the change: the preset hash of this fixture's block.
    assert (
        topology_sha256(parse_topology(new, "probed"))
        == "e0f7cfd1b2dbf15cab673f6f8aff5753463b3e72cbb75c3898c02d7509492aa1"
    )


def test_numa_distances_pcie_links_and_l3_caches_come_from_sysfs(tmp_path: Path) -> None:
    fs = four_by_four(tmp_path)
    write(tmp_path / "devices" / "system" / "node" / "node0" / "distance", "10 21\n")
    write(tmp_path / "devices" / "system" / "node" / "node1" / "distance", "21 10\n")
    for gpu in (tmp_path / "bus" / "pci" / "devices").iterdir():
        write(gpu / "max_link_speed", "16.0 GT/s PCIe\n")
        write(gpu / "max_link_width", "16\n")
    for cpu, shared in ((0, "0-1"), (1, "0-1"), (2, "2-3")):
        cache = tmp_path / "devices" / "system" / "cpu" / f"cpu{cpu}" / "cache" / "index3"
        write(cache / "level", "3\n")
        write(cache / "size", "32768K\n")
        write(cache / "shared_cpu_list", shared + "\n")

    node = collect_node(fs.root, hostname="n1")

    assert node["numa_distances"] == {"0": [10, 21], "1": [21, 10]}
    assert node["gpus"][0]["pcie"] == {"gt_s": 16.0, "width": 16}
    assert node["nics"][0]["pcie"] == {"gt_s": 16.0, "width": 16}
    assert node["cpu"]["l3"] == [
        {"size_kb": 32768, "cpus": "0-1"},
        {"size_kb": 32768, "cpus": "2-3"},
    ]


def test_a_tree_without_those_files_leaves_the_keys_out(tmp_path: Path) -> None:
    node = collect_node(four_by_four(tmp_path).root, hostname="n1")
    assert "numa_distances" not in node and "pcie" not in node["gpus"][0]
    assert "l3" not in node.get("cpu", {})


NVLINK = """GPU 0: NVIDIA A100-SXM4-80GB (UUID: GPU-x)
\t Link 0: 25.781 GB/s
\t Link 1: 25.781 GB/s
\t Link 2: <inactive>
GPU 1: NVIDIA A100-SXM4-80GB (UUID: GPU-y)
\t Link 0: 25.781 GB/s
"""


def test_nvlink_status_gives_active_links_and_their_speed_per_gpu() -> None:
    assert parse_nvlink_status(NVLINK) == [
        {"gpu": 0, "links": 2, "gb_s": 25.781},
        {"gpu": 1, "links": 1, "gb_s": 25.781},
    ]
    assert parse_nvlink_status("NVIDIA-SMI has failed") == []
