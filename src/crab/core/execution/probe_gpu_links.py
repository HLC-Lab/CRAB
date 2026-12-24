"""Parsers for what `nvidia-smi` prints about a node's GPUs: the link matrix, the GPU list and the
NVLink speeds (`nvidia-smi nvlink -s`).

Pure text in, dicts out: nothing here runs a command. `crab probe` calls `nvidia-smi` on a live node
and passes the text in. The matrix is the output of `nvidia-smi topo -m`:

    <tab>GPU0<tab>GPU1<tab>NIC0<tab>CPU Affinity<tab>NUMA Affinity<tab>GPU NUMA ID
    GPU0<tab> X <tab>NV4<tab>PIX<tab>0-15<tab>0<tab>N/A
    ...
    NIC Legend:
      NIC0: mlx5_0

A cell is `X` (itself), `NV#` (a bonded set of NVLinks) or a PCIe distance class (`PIX`, `PXB`,
`PHB`, `NODE`, `SYS`).
"""

from __future__ import annotations

import re
from typing import Any

ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
AFFINITY_COLUMNS = ("CPU Affinity", "NUMA Affinity", "GPU NUMA ID")
UNDERSCORED = {name.replace(" ", "_"): name for name in AFFINITY_COLUMNS}
NOT_A_VALUE = ("", "N/A")


def _cells(line: str, tabbed: bool) -> list[str]:
    """The cells of one table line; the tool pads with tabs when it writes into a pipe."""
    if tabbed:
        return [cell.strip() for cell in line.split("\t")]
    for name in AFFINITY_COLUMNS:
        line = line.replace(name, name.replace(" ", "_"))
    return [UNDERSCORED.get(cell, cell) for cell in line.split()]


def _header(lines: list[str]) -> int | None:
    """Index of the header line: the first one that starts with the column `GPU0`."""
    for index, line in enumerate(lines):
        words = line.split()
        if words and words[0] == "GPU0":
            return index
    return None


def parse_topo_matrix(text: str) -> dict[str, Any] | None:
    """Turn `nvidia-smi topo -m` text into `gpus`, `nics`, `nic_names`, `matrix`, `cpu_affinity` and
    `numa_affinity`; None when the text holds no GPU matrix.

    `matrix[row][column]` is the cell between two devices; a device is not listed against itself.
    """
    lines = ANSI.sub("", text).splitlines()
    start = _header(lines)
    if start is None:
        return None
    tabbed = "\t" in lines[start]
    header = [cell for cell in _cells(lines[start], tabbed) if cell]
    extra_names = [name for name in header if name in AFFINITY_COLUMNS]
    columns = [name for name in header if name not in AFFINITY_COLUMNS]
    matrix: dict[str, dict[str, str]] = {}
    cpu_affinity: dict[str, str] = {}
    numa_affinity: dict[str, str] = {}
    for line in lines[start + 1 :]:
        if not line.strip():
            break
        cells = _cells(line, tabbed)
        label, values = cells[0], cells[1 : 1 + len(columns)]
        if label not in columns or len(values) < len(columns):
            continue
        matrix[label] = {
            column: value
            for column, value in zip(columns, values, strict=False)
            if column != label and value != "X"
        }
        extras = dict(zip(extra_names, cells[1 + len(columns) :], strict=False))
        if extras.get("CPU Affinity", "") not in NOT_A_VALUE:
            cpu_affinity[label] = extras["CPU Affinity"]
        if extras.get("NUMA Affinity", "") not in NOT_A_VALUE:
            numa_affinity[label] = extras["NUMA Affinity"]
    gpus = [name for name in columns if re.fullmatch(r"GPU\d+", name)]
    if not any(gpu in matrix for gpu in gpus):
        return None
    nics = [name for name in columns if name not in gpus]
    nic_names = {
        match.group(1): match.group(2)
        for match in (re.match(r"\s*(NIC\d+):\s*(\S+)\s*$", line) for line in lines)
        if match
    }
    for nic in nics:
        if nic not in nic_names and not re.fullmatch(r"NIC\d+", nic):
            nic_names[nic] = nic  # older drivers label NIC rows with the device name itself
    return {
        "gpus": gpus,
        "nics": nics,
        "nic_names": nic_names,
        "matrix": matrix,
        "cpu_affinity": cpu_affinity,
        "numa_affinity": numa_affinity,
    }


def _sysfs_pci(address: str) -> str:
    """`00000000:1D:00.0` (nvidia-smi) as `0000:1d:00.0`, the form sysfs uses."""
    address = address.strip().lower()
    return address[4:] if re.fullmatch(r"[0-9a-f]{8}:.+", address) else address


def parse_gpu_query(text: str) -> list[dict[str, Any]]:
    """Parse `nvidia-smi --query-gpu=index,name,memory.total,pci.bus_id --format=csv,noheader,nounits`.

    One dict per readable line: `index`, `name`, `memory_mib` and `pci` (as sysfs writes it). A line
    that does not parse is skipped.
    """
    gpus: list[dict[str, Any]] = []
    for line in ANSI.sub("", text).splitlines():
        parts = line.split(",")
        if len(parts) < 4:
            continue
        try:
            index, memory_mib = int(parts[0]), int(parts[-2])
        except ValueError:
            continue
        gpus.append(
            {
                "index": index,
                "name": ",".join(parts[1:-2]).strip(),
                "memory_mib": memory_mib,
                "pci": _sysfs_pci(parts[-1]),
            }
        )
    return gpus


def parse_nvlink_status(text: str) -> list[dict[str, Any]]:
    """Parse `nvidia-smi nvlink -s` into `{"gpu", "links", "gb_s"}` rows.

    One row per GPU and speed: `links` active links of `gb_s` GB/s each. An inactive link or a
    line that does not parse counts for nothing; no active link gives an empty list.
    """
    found: dict[tuple[int, float], int] = {}
    gpu: int | None = None
    for line in ANSI.sub("", text).splitlines():
        header = re.match(r"\s*GPU\s+(\d+):", line)
        if header:
            gpu = int(header.group(1))
            continue
        link = re.match(r"\s*Link\s+\d+:\s*([\d.]+)\s*GB/s", line)
        if link and gpu is not None:
            key = (gpu, float(link.group(1)))
            found[key] = found.get(key, 0) + 1
    return [{"gpu": g, "links": n, "gb_s": rate} for (g, rate), n in found.items()]
