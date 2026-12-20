"""The descriptive part of a preset's `topology`: `cpu`, `memory`, `gpu_info`, `gpu_links`, `disks`.

The keys and shapes are `crab probe --json`'s own, so one reader draws a documented node and a
probed one. They are documentation only: validated at load, written back by `to_json`, and
ignored by placement (`topology_sha256`) and by the node check.
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from crab.core.execution.topology import parse_topology, topology_sha256
from crab.core.execution.topology import to_json as topology_to_json

WHERE = "preset 'lab'"

GPU_LABELS = ["GPU0", "GPU1"]


def _links() -> dict[str, Any]:
    return {
        "gpus": GPU_LABELS,
        "nics": ["NIC0", "NIC1"],
        "nic_names": {"NIC0": "mlx5_0", "NIC1": "mlx5_1"},
        "matrix": {
            "GPU0": {"GPU1": "NV6", "NIC0": "PXB", "NIC1": "SYS"},
            "GPU1": {"GPU0": "NV6", "NIC0": "SYS", "NIC1": "PXB"},
            "NIC0": {"GPU0": "PXB", "GPU1": "SYS", "NIC1": "SYS"},
            "NIC1": {"GPU0": "SYS", "GPU1": "PXB", "NIC0": "SYS"},
        },
        "cpu_affinity": {"GPU0": "0-39,80-119", "GPU1": "40-79,120-159"},
        "numa_affinity": {"GPU0": "0", "GPU1": "1"},
    }


DESCRIBED: dict[str, Any] = {
    "gpu_vendor": "nvidia",
    "numa": {"0": "0-39,80-119", "1": "40-79,120-159"},
    "gpus": [{"numa": 0, "pci": "0000:1b:00.0"}, {"numa": 1, "pci": "0000:2c:00.0"}],
    "nics": [
        {"dev": "mlx5_0:1", "numa": 0, "near_gpu": 0, "dist": "PXB"},
        {"dev": "mlx5_1:1", "numa": 1, "near_gpu": 1, "dist": "PXB"},
    ],
    "cpu": {
        "model": "Intel(R) Xeon(R) Platinum 8460Y+",
        "sockets": 2,
        "cores_per_socket": 40,
        "threads_per_core": 2,
        "socket_cpulists": {"0": "0-39,80-119", "1": "40-79,120-159"},
    },
    "memory": {"total_kb": 536870912, "numa_kb": {"0": 268435456, "1": 268435456}},
    "gpu_info": [
        {"name": "NVIDIA H100", "memory_mib": 65536, "pci": "0000:1b:00.0"},
        {"name": "NVIDIA H100", "memory_mib": 65536, "pci": "0000:2c:00.0"},
    ],
    "gpu_links": _links(),
    "disks": [{"name": "nvme0n1", "size_gb": 480, "numa": 1}],
}


def with_(**changes: Any) -> dict[str, Any]:
    return {**copy.deepcopy(DESCRIBED), **changes}


def test_the_description_parses_and_is_kept_as_written() -> None:
    topology = parse_topology(DESCRIBED, WHERE)

    assert topology_to_json(topology)["cpu"]["model"] == "Intel(R) Xeon(R) Platinum 8460Y+"
    assert (
        topology_to_json(topology)["cpu"]["socket_cpulists"] == DESCRIBED["cpu"]["socket_cpulists"]
    )
    assert topology_to_json(topology)["memory"] == DESCRIBED["memory"]
    assert topology_to_json(topology)["gpu_info"] == DESCRIBED["gpu_info"]
    assert topology_to_json(topology)["gpu_links"] == DESCRIBED["gpu_links"]
    assert topology_to_json(topology)["disks"] == DESCRIBED["disks"]


def test_the_description_reads_back_to_an_equal_topology() -> None:
    topology = parse_topology(DESCRIBED, WHERE)

    assert parse_topology(topology_to_json(topology), WHERE) == topology


def test_a_block_without_a_description_writes_none_of_the_keys() -> None:
    plain = {
        k: v
        for k, v in DESCRIBED.items()
        if k not in ("cpu", "memory", "gpu_info", "gpu_links", "disks")
    }
    written = topology_to_json(parse_topology(plain, WHERE))

    assert not {"cpu", "memory", "gpu_info", "gpu_links", "disks"} & set(written)


def test_each_part_is_optional_on_its_own() -> None:
    for key in ("cpu", "memory", "gpu_info", "gpu_links", "disks"):
        alone = {k: v for k, v in DESCRIBED.items() if k != key}
        assert key not in topology_to_json(parse_topology(alone, WHERE))


def test_placement_and_the_hash_ignore_the_description() -> None:
    plain = {
        k: v
        for k, v in DESCRIBED.items()
        if k not in ("cpu", "memory", "gpu_info", "gpu_links", "disks")
    }

    assert topology_sha256(parse_topology(DESCRIBED, WHERE)) == topology_sha256(
        parse_topology(plain, WHERE)
    )


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (with_(cpu="Xeon"), "topology.cpu: must be an object."),
        (with_(cpu={"model": ""}), "topology.cpu.model: must be a non-empty string"),
        (with_(cpu={"vendor": "intel"}), "topology.cpu: unknown key 'vendor'"),
        (with_(cpu={"sockets": 0}), "topology.cpu.sockets: must be a positive integer, got 0."),
        (
            with_(cpu={"cores_per_socket": 1.5}),
            "topology.cpu.cores_per_socket: must be a positive integer, got 1.5.",
        ),
        (
            with_(cpu={"threads_per_core": True}),
            "topology.cpu.threads_per_core: must be a positive integer, got True.",
        ),
        (
            with_(cpu={"socket_cpulists": {"0": "0-3", "1": "3-5"}}),
            "topology.cpu.socket_cpulists.1: core 3 is also in socket 0",
        ),
        (
            with_(cpu={"socket_cpulists": {"x": "0-3"}}),
            "topology.cpu.socket_cpulists: key 'x' must be a socket number.",
        ),
        (
            with_(cpu={"sockets": 1, "socket_cpulists": {"1": "0-3"}}),
            "topology.cpu.socket_cpulists: key '1' is not a socket (cpu.sockets is 1).",
        ),
        (with_(memory={"total_kb": -1}), "topology.memory.total_kb: must be a positive integer"),
        (with_(memory={"free_kb": 1}), "topology.memory: unknown key 'free_kb'"),
        (
            with_(memory={"numa_kb": {"7": 1024}}),
            "topology.memory.numa_kb: key '7' must be a NUMA domain of topology.numa (0, 1).",
        ),
        (
            with_(memory={"numa_kb": {"0": 0}}),
            "topology.memory.numa_kb.0: must be a positive integer, got 0.",
        ),
        (with_(gpu_info={}), "topology.gpu_info: must be a list of GPU objects."),
        (
            with_(gpu_info=[{"name": "H100"}]),
            "topology.gpu_info: lists 1 GPU but topology.gpus has 2.",
        ),
        (
            with_(gpu_info=[{"name": "H100", "extra": 1}, {"name": "H100"}]),
            "topology.gpu_info[0]: unknown key 'extra'",
        ),
        (
            with_(gpu_info=[{"name": ""}, {"name": "H100"}]),
            "topology.gpu_info[0].name: must be a non-empty string",
        ),
        (
            with_(gpu_info=[{"memory_mib": 0}, {"name": "H100"}]),
            "topology.gpu_info[0].memory_mib: must be a positive integer, got 0.",
        ),
        (
            with_(gpu_info=[{"pci": "0000:ff:00.0"}, {"pci": "0000:2c:00.0"}]),
            "topology.gpu_info[0].pci: '0000:ff:00.0' is not topology.gpus[0].pci",
        ),
        (
            with_(gpu_info=[{"index": 1}, {"index": 0}]),
            "topology.gpu_info[0].index: must be 0, the position in the list, got 1.",
        ),
        (with_(gpu_links=[]), "topology.gpu_links: must be an object."),
        (
            with_(gpu_links={**_links(), "bogus": 1}),
            "topology.gpu_links: unknown key 'bogus'",
        ),
        (
            with_(gpu_links={k: v for k, v in _links().items() if k != "matrix"}),
            "topology.gpu_links.matrix: required",
        ),
        (
            with_(gpu_links={**_links(), "gpus": ["GPU0", "GPU1", "GPU2"]}),
            "topology.gpu_links.gpus: lists 3 GPUs but topology.gpus has 2.",
        ),
        (
            with_(gpu_links={**_links(), "gpus": ["GPU0", "gpu1"]}),
            "topology.gpu_links.gpus[1]: 'gpu1' must be a label such as GPU0.",
        ),
        (
            with_(
                gpu_links={
                    **_links(),
                    "matrix": {"GPU0": {"GPU1": "FAST"}, "GPU1": {"GPU0": "NV6"}},
                }
            ),
            "topology.gpu_links.matrix.GPU0.GPU1: 'FAST' is not a link code",
        ),
        (
            with_(gpu_links={**_links(), "matrix": {"GPU9": {"GPU0": "NV6"}}}),
            "topology.gpu_links.matrix: row 'GPU9' is not in gpus or nics.",
        ),
        (
            with_(gpu_links={**_links(), "nic_names": {"NIC7": "mlx5_7"}}),
            "topology.gpu_links.nic_names: key 'NIC7' is not in nics.",
        ),
        (with_(disks={}), "topology.disks: must be a list of disk objects."),
        (
            with_(disks=[{"size_gb": 480}]),
            'topology.disks[0].name: required, such as "nvme0n1".',
        ),
        (
            with_(disks=[{"name": "nvme0n1", "size_gb": 0}]),
            "topology.disks[0].size_gb: must be a positive number, got 0.",
        ),
        (
            with_(disks=[{"name": "nvme0n1", "numa": 5}]),
            "topology.disks[0].numa: NUMA domain 5 is not in topology.numa (0, 1).",
        ),
        (
            with_(disks=[{"name": "nvme0n1", "bus": "x"}]),
            "topology.disks[0]: unknown key 'bus'",
        ),
        (
            with_(disks=[{"name": "nvme0n1"}, {"name": "nvme0n1"}]),
            "topology.disks[1].name: 'nvme0n1' is already entry 0.",
        ),
    ],
)
def test_invalid_descriptions_name_the_field(data: Any, message: str) -> None:
    with pytest.raises(ValueError) as error:
        parse_topology(data, WHERE)
    assert message in str(error.value)
    assert str(error.value).startswith(WHERE)


def test_a_cpu_block_alone_needs_no_gpus() -> None:
    cpu_node = {
        "numa": {"0": "0-55", "1": "56-111"},
        "cpu": {"model": "Intel(R) Xeon(R) Platinum 8480+", "sockets": 2, "cores_per_socket": 56},
        "memory": {"total_kb": 268435456},
        "disks": [{"name": "nvme0n1", "size_gb": 960, "numa": 1}],
    }

    topology = parse_topology(cpu_node, WHERE)

    assert topology.gpus == () and topology_to_json(topology)["disks"][0]["size_gb"] == 960
