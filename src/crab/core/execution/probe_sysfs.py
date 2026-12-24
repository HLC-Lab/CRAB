"""Reads one node's GPUs, RDMA NIC ports and NUMA layout from Linux sysfs (ADR-043).

No vendor tool is called: everything comes from files under `/sys` (or a copy of that tree), and a
missing file is recorded as `None`. The result is a JSON-ready dict that `probe_topology` turns into a
preset `topology` block. Hostnames stay in this dict and never go into a preset. The CPU and memory
keys (`cpu`, `memory`, `numa_distances`) are extra detail for a node view, as are each device's
`pcie` and the CPU's `l3`: each is absent when its files cannot be read.
"""

from __future__ import annotations

import os
import re
import socket
from pathlib import Path
from typing import Any

DEFAULT_SYSFS = "/sys"
DEFAULT_CPUINFO = Path("/proc/cpuinfo")

GPU_VENDORS = {"0x10de": "nvidia", "0x1002": "amd", "0x8086": "intel"}


def _read(path: Path) -> str | None:
    """Stripped text of a sysfs file, or None when it is missing or unreadable."""
    try:
        return path.read_text().strip()
    except (OSError, UnicodeDecodeError):
        return None


def _read_int(path: Path) -> int | None:
    text = _read(path)
    try:
        return int(text) if text is not None else None
    except ValueError:
        return None


def _list_dir(path: Path) -> list[str]:
    try:
        return sorted(entry.name for entry in path.iterdir())
    except OSError:
        return []


def _natural_key(name: str) -> list[Any]:
    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", name)]


def _pci_path(link: Path, sysfs: Path) -> list[str]:
    """The PCI tree path of a device, from its root complex down to itself.

    `/sys/devices/pci0000:00/0000:00:03.1/0000:19:00.0` gives `["pci0000:00", "0000:00:03.1",
    "0000:19:00.0"]`. Empty when the link does not lead into `devices/`.
    """
    real = os.path.realpath(link)
    root = os.path.realpath(sysfs / "devices")
    if not real.startswith(root + os.sep):
        return []
    return os.path.relpath(real, root).split(os.sep)


def _rate_mbps(rate: str | None) -> int | None:
    """Mb/s of a port rate such as "400 Gb/sec (4X NDR)"."""
    match = re.match(r"\s*([\d.]+)\s*([GMT]?)b/sec", rate or "")
    if not match:
        return None
    unit = {"": 1e-3, "M": 1.0, "G": 1e3, "T": 1e6}[match.group(2)]
    try:
        return round(float(match.group(1)) * unit)
    except ValueError:
        return None


def _is_gpu(vendor: str | None, device_class: str | None) -> bool:
    """A display or 3D controller of a known vendor; an Intel VGA device is an integrated GPU."""
    if vendor not in GPU_VENDORS or device_class is None or not device_class.startswith("0x03"):
        return False
    return not (GPU_VENDORS[vendor] == "intel" and device_class.startswith("0x0300"))


def _pcie(device: Path) -> dict[str, Any]:
    """The link a PCI device can train at, as `gt_s` per lane and `width`, or {} when unread.

    The `max_*` files: the current ones drop on an idle device.
    """
    match = re.match(r"\s*([\d.]+)\s*GT/s", _read(device / "max_link_speed") or "")
    width = _read_int(device / "max_link_width")
    link: dict[str, Any] = {}
    if match:
        link["gt_s"] = float(match.group(1))
    if width:
        link["width"] = width
    return {"pcie": link} if link else {}


def _collect_gpus(sysfs: Path) -> list[dict[str, Any]]:
    root = sysfs / "bus" / "pci" / "devices"
    gpus = []
    for address in sorted(_list_dir(root)):
        base = root / address
        vendor = _read(base / "vendor")
        if _is_gpu(vendor, _read(base / "class")):
            gpus.append(
                {
                    "pci": address,
                    "vendor": GPU_VENDORS[str(vendor)],
                    "numa": _read_int(base / "numa_node"),
                    "pci_path": _pci_path(base, sysfs),
                    **_pcie(base),
                }
            )
    return gpus


def _collect_nics(sysfs: Path) -> list[dict[str, Any]]:
    """One entry per RDMA port, with the placement of the PCI function it belongs to."""
    root = sysfs / "class" / "infiniband"
    nics = []
    for name in sorted(_list_dir(root), key=_natural_key):
        base = root / name
        pci_path = _pci_path(base / "device", sysfs)
        for port in sorted(_list_dir(base / "ports"), key=_natural_key):
            port_dir = base / "ports" / port
            nics.append(
                {
                    "dev": f"{name}:{port}",
                    "state": _read(port_dir / "state"),
                    "rate_mbps": _rate_mbps(_read(port_dir / "rate")),
                    "link_layer": _read(port_dir / "link_layer"),
                    "pci": pci_path[-1] if pci_path else None,
                    "numa": _read_int(base / "device" / "numa_node"),
                    "pci_path": pci_path,
                    **_pcie(base / "device"),
                }
            )
    return nics


def _parse_cpulist(text: str | None) -> list[int]:
    """Cores of a kernel cpulist such as "0,80" or "0-3"; unparsable input gives an empty list."""
    cores: set[int] = set()
    for item in (text or "").split(","):
        first, _, last = item.strip().partition("-")
        if (
            not first.isdigit()
            or (last and not last.isdigit())
            or (last and int(last) < int(first))
        ):
            return []
        cores.update(range(int(first), int(last or first) + 1))
    return sorted(cores)


def _collect_core_threads(sysfs: Path) -> list[list[int]]:
    """The distinct sets of hardware threads that share a physical core, e.g. [[0, 80], [1, 81]]."""
    root = sysfs / "devices" / "system" / "cpu"
    groups = {
        tuple(_parse_cpulist(_read(root / entry / "topology" / "thread_siblings_list")))
        for entry in _list_dir(root)
        if re.fullmatch(r"cpu\d+", entry)
    }
    return sorted(list(group) for group in groups if group)


def _collect_numa(sysfs: Path) -> dict[str, str | None]:
    root = sysfs / "devices" / "system" / "node"
    return {
        entry[4:]: _read(root / entry / "cpulist")
        for entry in sorted(_list_dir(root), key=_natural_key)
        if re.fullmatch(r"node\d+", entry)
    }


def _collect_numa_distances(sysfs: Path) -> dict[str, list[int]]:
    """Each NUMA domain's distance to every domain, in domain order (the kernel's table)."""
    root = sysfs / "devices" / "system" / "node"
    found: dict[str, list[int]] = {}
    for entry in sorted(_list_dir(root), key=_natural_key):
        if not re.fullmatch(r"node\d+", entry):
            continue
        words = (_read(root / entry / "distance") or "").split()
        if words and all(word.isdigit() for word in words):
            found[entry[4:]] = [int(word) for word in words]
    return found


def _collect_l3(sysfs: Path) -> list[dict[str, Any]]:
    """Each level 3 cache once: its size in kB and the CPUs that share it."""
    root = sysfs / "devices" / "system" / "cpu"
    found: dict[str, int] = {}
    for entry in _list_dir(root):
        if not re.fullmatch(r"cpu\d+", entry):
            continue
        for index in _list_dir(root / entry / "cache"):
            cache = root / entry / "cache" / index
            if _read(cache / "level") != "3":
                continue
            size = re.fullmatch(r"(\d+)K", _read(cache / "size") or "")
            shared = _read(cache / "shared_cpu_list")
            if size and shared:
                found[shared] = int(size.group(1))
    ordered = sorted(found, key=lambda text: _parse_cpulist(text)[:1])
    return [{"size_kb": found[cpus], "cpus": cpus} for cpus in ordered]


def _format_cpulist(cpus: list[int]) -> str:
    """The kernel cpulist of sorted cores: [0, 1, 2, 3, 8, 9] gives "0-3,8-9"."""
    ranges: list[str] = []
    first = 0
    for index, cpu in enumerate(cpus):
        if index + 1 < len(cpus) and cpus[index + 1] == cpu + 1:
            continue
        ranges.append(str(cpus[first]) if cpus[first] == cpu else f"{cpus[first]}-{cpu}")
        first = index + 1
    return ",".join(ranges)


def _cpu_model(cpuinfo: Path | None) -> str | None:
    match = re.search(r"^model name\s*:\s*(.+)$", (_read(cpuinfo) if cpuinfo else None) or "", re.M)
    return match.group(1).strip() if match else None


def collect_cpu(sysfs: Path, cpuinfo: Path | None = DEFAULT_CPUINFO) -> dict[str, Any]:
    """The CPU as `model`, `sockets`, `cores_per_socket`, `threads_per_core` and `socket_cpulists`.

    Sockets, cores and threads come from each `cpu<N>/topology/` folder; the model name from the
    `cpuinfo` file (None skips it). A key whose files are missing is left out.
    """
    root = sysfs / "devices" / "system" / "cpu"
    cpus_of: dict[int, list[int]] = {}
    cores_of: dict[int, set[int]] = {}
    threads = 0
    for entry in _list_dir(root):
        if not re.fullmatch(r"cpu\d+", entry):
            continue
        base = root / entry / "topology"
        package = _read_int(base / "physical_package_id")
        core = _read_int(base / "core_id")
        threads = max(threads, len(_parse_cpulist(_read(base / "thread_siblings_list"))))
        if package is None or package < 0:
            continue
        cpus_of.setdefault(package, []).append(int(entry[3:]))
        if core is not None:
            cores_of.setdefault(package, set()).add(core)
    cpu: dict[str, Any] = {}
    model = _cpu_model(cpuinfo)
    if model:
        cpu["model"] = model
    if cpus_of:
        cpu["sockets"] = len(cpus_of)
    if cores_of:
        cpu["cores_per_socket"] = max(len(cores) for cores in cores_of.values())
    if threads:
        cpu["threads_per_core"] = threads
    if cpus_of:
        cpu["socket_cpulists"] = {
            str(package): _format_cpulist(sorted(cpus)) for package, cpus in sorted(cpus_of.items())
        }
    l3 = _collect_l3(sysfs)
    if l3:
        cpu["l3"] = l3
    return cpu


def collect_memory(sysfs: Path) -> dict[str, Any]:
    """Memory in kB as `total_kb` and `numa_kb` (per NUMA domain, from `node<N>/meminfo`); empty when unreadable."""
    root = sysfs / "devices" / "system" / "node"
    numa_kb: dict[str, int] = {}
    for entry in sorted(_list_dir(root), key=_natural_key):
        match = re.search(r"MemTotal:\s*(\d+)\s*kB", _read(root / entry / "meminfo") or "")
        if re.fullmatch(r"node\d+", entry) and match:
            numa_kb[entry[4:]] = int(match.group(1))
    return {"total_kb": sum(numa_kb.values()), "numa_kb": numa_kb} if numa_kb else {}


def collect_node(
    sysfs: Path, hostname: str | None = None, cpuinfo: Path | None = None
) -> dict[str, Any]:
    """Describe this node as a JSON-ready dict: `gpus`, `nics` (one per port), `numa_cpulists` and
    `core_threads`, plus `cpu` and `memory` when their files were readable.

    `cpuinfo` is the file the CPU model name is read from (None leaves the model out): it is the
    running machine's, so a copy of sysfs from another machine must not pass it.
    """
    node: dict[str, Any] = {
        "hostname": hostname if hostname is not None else socket.gethostname(),
        "gpus": _collect_gpus(sysfs),
        "nics": _collect_nics(sysfs),
        "numa_cpulists": _collect_numa(sysfs),
        "core_threads": _collect_core_threads(sysfs),
    }
    for key, detail in (
        ("cpu", collect_cpu(sysfs, cpuinfo)),
        ("memory", collect_memory(sysfs)),
        ("numa_distances", _collect_numa_distances(sysfs)),
    ):
        if detail:
            node[key] = detail
    return node
