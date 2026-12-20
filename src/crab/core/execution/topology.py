"""A preset's `topology`: the GPUs, NICs and NUMA domains of one node type (ADR-043).

The block is plain data, handwritten from a cluster's documentation or written by `crab probe`;
both use this schema. Nothing here reads the machine. The block is parsed, validated and carried
in `ExecutionSettings` and `execution.json`; `bind_apply.py` and `bind_resolve.py` place an app's
ranks from it and `node_check.py` checks a node against it.

A block can also describe the node for people: `cpu`, `memory`, `gpu_info`, `gpu_links` and
`disks`, in the keys and shapes of `crab probe --json`'s `node`, so a documented node is drawn
from the same reader as a probed one. They are documentation only: placement, the hash and the
node check ignore them.

Every error is a `ValueError` that starts with where the problem is, such as
`preset 'lab': topology.nics[2].near_gpu`. Imports nothing from `placement.py`, which imports
`settings.py`, which imports this module.
"""

from __future__ import annotations

import copy
import hashlib
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any

GPU_VENDORS = ("nvidia", "amd", "intel", "none")
DISTANCES = ("PIX", "PXB", "PHB", "NODE", "SYS")
LINK_LAYERS = ("InfiniBand", "Ethernet")
SOURCE_KINDS = ("handwritten", "probe")
DESCRIBED_KEYS = ("cpu", "memory", "gpu_info", "gpu_links", "disks")
TOPOLOGY_KEYS = (
    "gpu_vendor",
    "nic_env",
    "numa",
    "physical",
    "gpus",
    "nics",
    "source",
    *DESCRIBED_KEYS,
)
CPU_KEYS = ("model", "sockets", "cores_per_socket", "threads_per_core", "socket_cpulists")
MEMORY_KEYS = ("total_kb", "numa_kb")
GPU_INFO_KEYS = ("index", "name", "memory_mib", "pci")
GPU_LINKS_KEYS = ("gpus", "nics", "nic_names", "matrix", "cpu_affinity", "numa_affinity")
DISK_KEYS = ("name", "size_gb", "numa")
GPU_KEYS = ("numa", "pci")
NIC_KEYS = (
    "dev",
    "numa",
    "near_gpu",
    "card",
    "pci",
    "dist",
    "tags",
    "rate_mbps",
    "link_layer",
)
SOURCE_KEYS = ("kind", "version", "date")
GPU_ENV = {
    "nvidia": "CUDA_VISIBLE_DEVICES",
    "amd": "ROCR_VISIBLE_DEVICES",
    "intel": "ZE_AFFINITY_MASK",
}
DEFAULT_NIC_ENV = "UCX_NET_DEVICES"

PCI_ADDRESS = re.compile(r"[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]")
PCI_CARD = re.compile(r"[0-9a-f]+(:[0-9a-f]+){1,2}")
NIC_NAME = re.compile(r"[A-Za-z0-9_.:-]+")
ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
TAG = re.compile(r"[A-Za-z0-9_.-]+")
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
GPU_LABEL = re.compile(r"GPU[0-9]+")
NIC_LABEL = re.compile(r"NIC[0-9]+")
LINK_CODE = re.compile(r"NV[0-9]+|PIX|PXB|PHB|NODE|SYS")
DISK_NAME = re.compile(r"[A-Za-z0-9_.:-]+")


@dataclass(frozen=True)
class Gpu:
    """One GPU. Its id is its position in `Topology.gpus` (PCI bus order)."""

    numa: int | None
    pci: str | None


@dataclass(frozen=True)
class Nic:
    """One NIC port as UCX names it, such as `mlx5_0:1`, and what is known about its place."""

    dev: str
    numa: int | None
    near_gpu: int | None
    card: str | None
    pci: str | None
    dist: str | None
    tags: tuple[str, ...]
    rate_mbps: int | None
    link_layer: str | None


@dataclass(frozen=True)
class Topology:
    """The facts about one node type. `nic_env` is the variable that selects a NIC per rank."""

    gpu_vendor: str
    nic_env: str | None
    numa: Mapping[int, tuple[int, ...]]
    gpus: tuple[Gpu, ...]
    nics: tuple[Nic, ...]
    source: Mapping[str, str]
    physical: Mapping[int, tuple[int, ...]] = field(default_factory=lambda: MappingProxyType({}))
    # The descriptive keys that were written (`DESCRIBED_KEYS`), validated and kept as written.
    # Documentation only: placement, the hash and the node check never read them.
    described: Mapping[str, Any] = field(default_factory=lambda: MappingProxyType({}))


def _object(value: object, where: str, allowed: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{where}: must be an object.")
    for key in value:
        if key not in allowed:
            raise ValueError(f"{where}: unknown key {key!r}; allowed: {', '.join(allowed)}.")
    return value


def _index(value: object, where: str) -> int | None:
    """An optional non-negative integer (a NUMA id or a GPU index)."""
    if value is None:
        return None
    if type(value) is not int or value < 0:
        raise ValueError(f"{where}: must be a non-negative integer, got {value!r}.")
    return value


def _text(value: object, where: str, pattern: re.Pattern[str]) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"{where}: {value!r} is not valid (expected {pattern.pattern}).")
    return value


def _choice(value: object, where: str, allowed: tuple[str, ...]) -> str | None:
    if value is None:
        return None
    if value not in allowed:
        raise ValueError(f"{where}: must be one of {', '.join(allowed)}, got {value!r}.")
    return str(value)


def device_env(topology: Topology | None) -> tuple[str, str]:
    """The variables a rank's NIC and GPU are set through: (NIC variable, GPU variable).

    The topology says which; without one the defaults are UCX's and CUDA's.
    """
    nic, vendor = DEFAULT_NIC_ENV, "nvidia"
    if topology is not None:
        nic = topology.nic_env or nic
        vendor = topology.gpu_vendor if topology.gpu_vendor in GPU_ENV else vendor
    return nic, GPU_ENV[vendor]


def parse_core_list(text: object, where: str) -> tuple[int, ...]:
    """ "0-15,32" as the sorted cores; the same syntax as an app's `cpus`."""
    if not isinstance(text, str) or not text.strip():
        raise ValueError(f"{where}: must be a core list such as '0-15,32', got {text!r}.")
    cores: list[int] = []
    for item in text.split(","):
        item = item.strip()
        span = re.fullmatch(r"([0-9]+)(?:-([0-9]+))?", item)
        if span is None or (span[2] is not None and int(span[1]) > int(span[2])):
            raise ValueError(f"{where}: {text!r} has the invalid item {item!r}; use N or A-B.")
        cores.extend(range(int(span[1]), int(span[2] or span[1]) + 1))
    if len(set(cores)) != len(cores):
        raise ValueError(f"{where}: {text!r} lists a core more than once.")
    return tuple(sorted(cores))


def _parse_numa(value: object, where: str) -> Mapping[int, tuple[int, ...]]:
    if not isinstance(value, dict):
        raise ValueError(f"{where}: must be an object of NUMA id to core list.")
    domains: dict[int, tuple[int, ...]] = {}
    taken: dict[int, int] = {}
    for key, text in value.items():
        if not isinstance(key, str) or not key.isdigit():
            raise ValueError(f"{where}: key {key!r} must be a NUMA domain number.")
        cores = parse_core_list(text, f"{where}.{key}")
        for core in cores:
            if core in taken:
                raise ValueError(
                    f"{where}.{key}: core {core} is also in domain {taken[core]}; "
                    "the domains must not overlap."
                )
            taken[core] = int(key)
        domains[int(key)] = cores
    return MappingProxyType(domains)


def _parse_physical(
    value: object, where: str, domains: Mapping[int, tuple[int, ...]]
) -> Mapping[int, tuple[int, ...]]:
    """Per NUMA domain, the first hardware thread of each physical core (a subset of `numa`)."""
    if not isinstance(value, dict):
        raise ValueError(f"{where}: must be an object of NUMA id to core list.")
    physical: dict[int, tuple[int, ...]] = {}
    for key, text in value.items():
        if not isinstance(key, str) or not key.isdigit() or int(key) not in domains:
            known = ", ".join(str(d) for d in sorted(domains)) or "none"
            raise ValueError(
                f"{where}: key {key!r} must be a NUMA domain of topology.numa ({known})."
            )
        cores = parse_core_list(text, f"{where}.{key}")
        outside = [core for core in cores if core not in domains[int(key)]]
        if outside:
            raise ValueError(f"{where}.{key}: core {outside[0]} is not in topology.numa.{key}.")
        physical[int(key)] = cores
    return MappingProxyType(physical)


def _check_domain(numa: int | None, domains: Mapping[int, tuple[int, ...]], where: str) -> None:
    if numa is not None and domains and numa not in domains:
        known = ", ".join(str(d) for d in sorted(domains))
        raise ValueError(f"{where}: NUMA domain {numa} is not in topology.numa ({known}).")


def _parse_gpus(
    value: object, where: str, domains: Mapping[int, tuple[int, ...]]
) -> tuple[Gpu, ...]:
    if not isinstance(value, list):
        raise ValueError(f"{where}: must be a list of GPU objects.")
    gpus = []
    for position, item in enumerate(value):
        here = f"{where}[{position}]"
        body = _object(item, here, GPU_KEYS)
        numa = _index(body.get("numa"), f"{here}.numa")
        _check_domain(numa, domains, f"{here}.numa")
        gpus.append(Gpu(numa, _text(body.get("pci"), f"{here}.pci", PCI_ADDRESS)))
    _check_pci_order(gpus, where)
    return tuple(gpus)


def _check_pci_order(gpus: list[Gpu], where: str) -> None:
    """GPU n is the nth lowest PCI address (the rank shim sets CUDA_DEVICE_ORDER=PCI_BUS_ID)."""
    addresses = [gpu.pci for gpu in gpus]
    if any(address is None for address in addresses):
        return
    for position in range(1, len(addresses)):
        previous = str(addresses[position - 1])
        current = str(addresses[position])
        if current <= previous:
            raise ValueError(
                f"{where}[{position}].pci: {current} comes after {previous}; "
                "list GPUs in ascending PCI order (GPU n is the nth lowest address)."
            )


def _parse_nic(
    item: object, here: str, domains: Mapping[int, tuple[int, ...]], gpu_count: int
) -> Nic:
    body = _object(item, here, NIC_KEYS)
    dev = _text(body.get("dev"), f"{here}.dev", NIC_NAME)
    if dev is None:
        raise ValueError(f'{here}.dev: required, such as "mlx5_0:1".')
    numa = _index(body.get("numa"), f"{here}.numa")
    _check_domain(numa, domains, f"{here}.numa")
    near = _index(body.get("near_gpu"), f"{here}.near_gpu")
    if near is not None and near >= gpu_count:
        raise ValueError(
            f"{here}.near_gpu: {near} is not a GPU index "
            f"(topology.gpus has {gpu_count} entr{'y' if gpu_count == 1 else 'ies'})."
        )
    tags = body.get("tags", [])
    if not isinstance(tags, list):
        raise ValueError(f"{here}.tags: must be a list of strings.")
    for position, tag in enumerate(tags):
        if not isinstance(tag, str):
            raise ValueError(f"{here}.tags[{position}]: must be a string, got {tag!r}.")
    rate = body.get("rate_mbps")
    if rate is not None and (type(rate) is not int or rate < 1):
        raise ValueError(f"{here}.rate_mbps: must be a positive integer, got {rate!r}.")
    return Nic(
        dev=dev,
        numa=numa,
        near_gpu=near,
        card=_text(body.get("card"), f"{here}.card", PCI_CARD),
        pci=_text(body.get("pci"), f"{here}.pci", PCI_ADDRESS),
        dist=_choice(body.get("dist"), f"{here}.dist", DISTANCES),
        tags=tuple(str(_text(tag, f"{here}.tags", TAG)) for tag in tags),
        rate_mbps=rate,
        link_layer=_choice(body.get("link_layer"), f"{here}.link_layer", LINK_LAYERS),
    )


def _parse_nics(
    value: object, where: str, domains: Mapping[int, tuple[int, ...]], gpu_count: int
) -> tuple[Nic, ...]:
    if not isinstance(value, list):
        raise ValueError(f"{where}: must be a list of NIC objects.")
    nics = tuple(
        _parse_nic(item, f"{where}[{i}]", domains, gpu_count) for i, item in enumerate(value)
    )
    seen: dict[str, int] = {}
    for position, nic in enumerate(nics):
        if nic.dev in seen:
            raise ValueError(
                f"{where}[{position}].dev: {nic.dev!r} is already entry {seen[nic.dev]}."
            )
        seen[nic.dev] = position
    return nics


def _parse_source(value: object, where: str) -> Mapping[str, str]:
    body = _object(value, where, SOURCE_KEYS)
    kind = _choice(body.get("kind"), f"{where}.kind", SOURCE_KINDS)
    if kind is None:
        raise ValueError(f"{where}.kind: required, one of {', '.join(SOURCE_KINDS)}.")
    source = {"kind": kind}
    for key in ("version", "date"):
        if key in body:
            if not isinstance(body[key], str) or not body[key]:
                raise ValueError(f"{where}.{key}: must be a non-empty string.")
            source[key] = body[key]
    if "date" in source and not DATE.fullmatch(source["date"]):
        raise ValueError(f"{where}.date: must look like 2026-11-01, got {source['date']!r}.")
    return MappingProxyType(source)


def _count(value: object, where: str) -> int:
    """A positive integer (a socket count, a size)."""
    if type(value) is not int or value < 1:
        raise ValueError(f"{where}: must be a positive integer, got {value!r}.")
    return value


def _words(value: object, where: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{where}: must be a non-empty string, got {value!r}.")
    return value


def _parse_cpu(value: object, where: str) -> dict[str, Any]:
    body = _object(value, where, CPU_KEYS)
    cpu: dict[str, Any] = {}
    if "model" in body:
        cpu["model"] = _words(body["model"], f"{where}.model")
    for key in ("sockets", "cores_per_socket", "threads_per_core"):
        if key in body:
            cpu[key] = _count(body[key], f"{where}.{key}")
    if "socket_cpulists" in body:
        lists = body["socket_cpulists"]
        here = f"{where}.socket_cpulists"
        if not isinstance(lists, dict):
            raise ValueError(f"{here}: must be an object of socket number to core list.")
        taken: dict[int, int] = {}
        for key, text in lists.items():
            if not isinstance(key, str) or not key.isdigit():
                raise ValueError(f"{here}: key {key!r} must be a socket number.")
            if "sockets" in cpu and int(key) >= cpu["sockets"]:
                raise ValueError(
                    f"{here}: key {key!r} is not a socket (cpu.sockets is {cpu['sockets']})."
                )
            for core in parse_core_list(text, f"{here}.{key}"):
                if core in taken:
                    raise ValueError(
                        f"{here}.{key}: core {core} is also in socket {taken[core]}; "
                        "the sockets must not overlap."
                    )
                taken[core] = int(key)
        cpu["socket_cpulists"] = dict(lists)
    return cpu


def _parse_memory(
    value: object, where: str, domains: Mapping[int, tuple[int, ...]]
) -> dict[str, Any]:
    body = _object(value, where, MEMORY_KEYS)
    memory: dict[str, Any] = {}
    if "total_kb" in body:
        memory["total_kb"] = _count(body["total_kb"], f"{where}.total_kb")
    if "numa_kb" in body:
        sizes = body["numa_kb"]
        here = f"{where}.numa_kb"
        if not isinstance(sizes, dict):
            raise ValueError(f"{here}: must be an object of NUMA id to kilobytes.")
        for key, size in sizes.items():
            if (
                not isinstance(key, str)
                or not key.isdigit()
                or (domains and int(key) not in domains)
            ):
                known = ", ".join(str(d) for d in sorted(domains)) or "none"
                raise ValueError(
                    f"{here}: key {key!r} must be a NUMA domain of topology.numa ({known})."
                )
            _count(size, f"{here}.{key}")
        memory["numa_kb"] = dict(sizes)
    return memory


def _parse_gpu_info(value: object, where: str, gpus: tuple[Gpu, ...]) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ValueError(f"{where}: must be a list of GPU objects.")
    if gpus and len(value) != len(gpus):
        raise ValueError(
            f"{where}: lists {len(value)} GPU{'' if len(value) == 1 else 's'} "
            f"but topology.gpus has {len(gpus)}."
        )
    info: list[dict[str, Any]] = []
    for position, item in enumerate(value):
        here = f"{where}[{position}]"
        body = _object(item, here, GPU_INFO_KEYS)
        entry: dict[str, Any] = {}
        if "index" in body:
            if body["index"] != position or type(body["index"]) is not int:
                raise ValueError(
                    f"{here}.index: must be {position}, the position in the list, "
                    f"got {body['index']!r}."
                )
            entry["index"] = position
        if "name" in body:
            entry["name"] = _words(body["name"], f"{here}.name")
        if "memory_mib" in body:
            entry["memory_mib"] = _count(body["memory_mib"], f"{here}.memory_mib")
        if "pci" in body:
            pci = _text(body["pci"], f"{here}.pci", PCI_ADDRESS)
            if gpus and gpus[position].pci is not None and pci != gpus[position].pci:
                raise ValueError(
                    f"{here}.pci: {pci!r} is not topology.gpus[{position}].pci "
                    f"({gpus[position].pci!r})."
                )
            entry["pci"] = pci
        info.append(entry)
    return info


def _labels(value: object, where: str, pattern: re.Pattern[str], example: str) -> list[str]:
    if not isinstance(value, list):
        raise ValueError(f"{where}: must be a list of labels such as {example}.")
    seen: set[str] = set()
    for position, label in enumerate(value):
        if not isinstance(label, str) or not pattern.fullmatch(label):
            raise ValueError(f"{where}[{position}]: {label!r} must be a label such as {example}.")
        if label in seen:
            raise ValueError(f"{where}[{position}]: {label!r} is listed twice.")
        seen.add(label)
    return list(value)


def _label_map(value: object, where: str, keys: set[str], what: str) -> dict[str, str]:
    """An object of label to text whose keys are all in `keys` (the labels of `what`)."""
    if not isinstance(value, dict):
        raise ValueError(f"{where}: must be an object of label to text.")
    for key, text in value.items():
        if key not in keys:
            raise ValueError(f"{where}: key {key!r} is not in {what}.")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"{where}.{key}: must be a non-empty string, got {text!r}.")
    return dict(value)


def _parse_gpu_links(value: object, where: str, gpus: tuple[Gpu, ...]) -> dict[str, Any]:
    body = _object(value, where, GPU_LINKS_KEYS)
    if "matrix" not in body:
        raise ValueError(f"{where}.matrix: required, the GPU and NIC link codes of each row.")
    gpu_labels = _labels(body.get("gpus", []), f"{where}.gpus", GPU_LABEL, "GPU0")
    if gpus and len(gpu_labels) != len(gpus):
        raise ValueError(
            f"{where}.gpus: lists {len(gpu_labels)} GPU{'' if len(gpu_labels) == 1 else 's'} "
            f"but topology.gpus has {len(gpus)}."
        )
    nic_labels = _labels(body.get("nics", []), f"{where}.nics", NIC_LABEL, "NIC0")
    known = set(gpu_labels) | set(nic_labels)
    links: dict[str, Any] = {"gpus": gpu_labels, "nics": nic_labels}
    if "nic_names" in body:
        names = _label_map(body["nic_names"], f"{where}.nic_names", set(nic_labels), "nics")
        for label, name in names.items():
            if not NIC_NAME.fullmatch(name):
                raise ValueError(f"{where}.nic_names.{label}: {name!r} is not a device name.")
        links["nic_names"] = names
    matrix = body["matrix"]
    if not isinstance(matrix, dict):
        raise ValueError(f"{where}.matrix: must be an object of row label to cells.")
    rows: dict[str, dict[str, str]] = {}
    for row, cells in matrix.items():
        if row not in known:
            raise ValueError(f"{where}.matrix: row {row!r} is not in gpus or nics.")
        if not isinstance(cells, dict):
            raise ValueError(f"{where}.matrix.{row}: must be an object of column label to code.")
        for column, code in cells.items():
            if column not in known:
                raise ValueError(
                    f"{where}.matrix.{row}.{column}: column {column!r} is not in gpus or nics."
                )
            if not isinstance(code, str) or not LINK_CODE.fullmatch(code):
                raise ValueError(
                    f"{where}.matrix.{row}.{column}: {code!r} is not a link code "
                    "(NV<n>, PIX, PXB, PHB, NODE or SYS)."
                )
        rows[row] = dict(cells)
    links["matrix"] = rows
    for key in ("cpu_affinity", "numa_affinity"):
        if key in body:
            links[key] = _label_map(body[key], f"{where}.{key}", set(gpu_labels), "gpus")
    return links


def _parse_disks(
    value: object, where: str, domains: Mapping[int, tuple[int, ...]]
) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ValueError(f"{where}: must be a list of disk objects.")
    disks: list[dict[str, Any]] = []
    seen: dict[str, int] = {}
    for position, item in enumerate(value):
        here = f"{where}[{position}]"
        body = _object(item, here, DISK_KEYS)
        name = _text(body.get("name"), f"{here}.name", DISK_NAME)
        if name is None:
            raise ValueError(f'{here}.name: required, such as "nvme0n1".')
        if name in seen:
            raise ValueError(f"{here}.name: {name!r} is already entry {seen[name]}.")
        seen[name] = position
        disk: dict[str, Any] = {"name": name}
        if "size_gb" in body:
            size = body["size_gb"]
            if isinstance(size, bool) or not isinstance(size, (int, float)) or size <= 0:
                raise ValueError(f"{here}.size_gb: must be a positive number, got {size!r}.")
            disk["size_gb"] = size
        if "numa" in body:
            numa = _index(body["numa"], f"{here}.numa")
            _check_domain(numa, domains, f"{here}.numa")
            disk["numa"] = numa
        disks.append(disk)
    return disks


def _parse_described(
    body: Mapping[str, Any],
    here: str,
    domains: Mapping[int, tuple[int, ...]],
    gpus: tuple[Gpu, ...],
) -> Mapping[str, Any]:
    """The descriptive keys that are in `body`, validated (see the module docstring)."""
    parsed: dict[str, Any] = {}
    if "cpu" in body:
        parsed["cpu"] = _parse_cpu(body["cpu"], f"{here}.cpu")
    if "memory" in body:
        parsed["memory"] = _parse_memory(body["memory"], f"{here}.memory", domains)
    if "gpu_info" in body:
        parsed["gpu_info"] = _parse_gpu_info(body["gpu_info"], f"{here}.gpu_info", gpus)
    if "gpu_links" in body:
        parsed["gpu_links"] = _parse_gpu_links(body["gpu_links"], f"{here}.gpu_links", gpus)
    if "disks" in body:
        parsed["disks"] = _parse_disks(body["disks"], f"{here}.disks", domains)
    return MappingProxyType(parsed)


def parse_topology(value: object, where: str) -> Topology:
    """Validate a preset's `topology` block. `where` names the preset, e.g. `preset 'lab'`.

    Raises:
        ValueError: a key is unknown, a value has the wrong type or form, a NUMA domain or GPU
            index is out of range, a core is in two domains, or a NIC device appears twice.
    """
    here = f"{where}: topology"
    body = _object(value, here, TOPOLOGY_KEYS)
    vendor = _choice(body.get("gpu_vendor", "none"), f"{here}.gpu_vendor", GPU_VENDORS)
    nic_env = _text(body.get("nic_env"), f"{here}.nic_env", ENV_NAME)
    domains = _parse_numa(body["numa"], f"{here}.numa") if "numa" in body else MappingProxyType({})
    physical = _parse_physical(body.get("physical", {}), f"{here}.physical", domains)
    gpus = _parse_gpus(body.get("gpus", []), f"{here}.gpus", domains)
    if gpus and vendor == "none":
        raise ValueError(f'{here}.gpu_vendor: GPUs are listed, so it cannot be "none".')
    nics = _parse_nics(body.get("nics", []), f"{here}.nics", domains, len(gpus))
    source = _parse_source(body.get("source", {"kind": "handwritten"}), f"{here}.source")
    described = _parse_described(body, here, domains, gpus)
    return Topology(str(vendor), nic_env, domains, gpus, nics, source, physical, described)


def _present(**fields: Any) -> dict[str, Any]:
    """The fields that are set: `None` and an empty tuple are left out."""
    return {
        k: list(v) if isinstance(v, tuple) else v for k, v in fields.items() if v not in (None, ())
    }


def to_json(topology: Topology) -> dict[str, Any]:
    """The block in the preset shape; `parse_topology` reads it back to an equal `Topology`."""
    data: dict[str, Any] = {"gpu_vendor": topology.gpu_vendor}
    if topology.nic_env is not None:
        data["nic_env"] = topology.nic_env
    if topology.numa:
        data["numa"] = {str(d): cores_text(c) for d, c in sorted(topology.numa.items())}
    if topology.physical:
        data["physical"] = {str(d): cores_text(c) for d, c in sorted(topology.physical.items())}
    data["gpus"] = [_present(numa=g.numa, pci=g.pci) for g in topology.gpus]
    data["nics"] = [
        _present(
            dev=n.dev,
            numa=n.numa,
            near_gpu=n.near_gpu,
            card=n.card,
            pci=n.pci,
            dist=n.dist,
            tags=n.tags,
            rate_mbps=n.rate_mbps,
            link_layer=n.link_layer,
        )
        for n in topology.nics
    ]
    for key in DESCRIBED_KEYS:
        if key in topology.described:
            data[key] = copy.deepcopy(topology.described[key])
    data["source"] = dict(topology.source)
    return data


def cores_text(cores: tuple[int, ...]) -> str:
    """The cores as a list of runs, `(0, 1, 2, 8)` -> `0-2,8`."""
    runs: list[str] = []
    start = previous = cores[0]
    for core in (*cores[1:], None):
        if core is not None and core == previous + 1:
            previous = core
            continue
        runs.append(str(start) if start == previous else f"{start}-{previous}")
        if core is not None:
            start = previous = core
    return ",".join(runs)


def topology_sha256(topology: Topology) -> str:
    """A hash of what placement depends on: everything except `source` and the descriptive keys."""
    data = to_json(topology)
    del data["source"]
    for key in DESCRIBED_KEYS:
        data.pop(key, None)
    text = json.dumps(data, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()
