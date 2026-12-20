"""NIC traffic counters from sysfs, and the rates between two readings.

`crab traffic --sample` runs on a compute node: it reads every NIC's counters, sleeps, reads them
again and prints one JSON line (`take_sample`). The login side parses those lines
(`parse_sample`) and turns each pair of readings into Gb/s and a congestion rate (`nic_rates`).

What is read, all from files a normal user may read (no privileged tool):

* InfiniBand and RoCE ports: `<sysfs>/class/infiniband/<dev>/ports/<p>/counters/` with
  `port_xmit_data` and `port_rcv_data` (counted in 4-byte words, so they are multiplied by 4) and
  `port_xmit_wait` (clock ticks the port had data but no credit to send: congestion
  back-pressure). The NIC is named `<dev>:<p>`, like `crab probe` names it.
  Omni-Path (`hfi1_*`) counts flits, not 4-byte words: its ports are listed with no counters and
  a note, never a wrong rate.
* Ethernet interfaces: `<sysfs>/class/net/<if>/statistics/{tx_bytes,rx_bytes}`. Loopback, virtual
  devices (no `device` link), IPoIB interfaces and the netdev of a RoCE port (their traffic is
  already in the port counters, and both resolve to the same PCI device) are skipped.
* Slingshot: `<sysfs>/class/cxi/<dev>` is listed with no counters and a note. The counter files
  of a cxi device are not verified on a real system, so none is guessed.

A 32-bit legacy counter stops at 4294967295 instead of wrapping: such a reading gives no rate.
A counter that went backwards between the two readings (a wrap or a reset) gives no rate for that
counter. A missing rate is `None` with a note, never a made-up number.
"""

from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

SAMPLE_VERSION = 1
KIND_INFINIBAND = "infiniband"
KIND_ETHERNET = "ethernet"
KIND_CXI = "cxi"

_IB_WORD_BYTES = 4
_SATURATED = 0xFFFFFFFF  # where a 32-bit legacy counter stops
_ARPHRD_INFINIBAND = "32"  # the `type` of an IPoIB interface
CXI_NOTE = (
    "Slingshot (cxi) counters are not read: their file format is not verified on a real system."
)
_NO_COUNTERS_NOTE = "no readable counters"
_OMNI_PATH_PREFIX = "hfi1"  # the kernel driver and device name of Omni-Path
OMNI_PATH_NOTE = (
    "Omni-Path counters are not converted: they count flits, not 4-byte words, so no rate is given."
)
_SATURATED_NOTE = (
    "32-bit legacy counters stopped at 4294967295: no rate (read the 64-bit counters instead)."
)
_BACKWARDS_NOTE = "a counter went backwards (wrap or reset): no rate for it."
_NO_TIME_NOTE = "no usable time between the two readings: no rate."


@dataclass(frozen=True)
class NicReading:
    """One NIC's counters at one moment. Data counters are in bytes, `xmit_wait` in clock ticks.

    A counter that does not exist for the NIC, or could not be read, is None. `saturated` says a
    32-bit legacy counter had stopped at its maximum. `note` says why the NIC has no counters.
    """

    name: str
    kind: str
    link_layer: str | None
    xmit_bytes: int | None
    rcv_bytes: int | None
    xmit_wait: int | None
    saturated: bool
    note: str | None

    def to_json(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class NicRate:
    """The traffic of one NIC between two readings: Gb/s out and in, and `xmit_wait` ticks per second."""

    name: str
    kind: str
    link_layer: str | None
    gbps_out: float | None
    gbps_in: float | None
    xmit_wait_per_s: float | None
    notes: tuple[str, ...]


@dataclass(frozen=True)
class Sample:
    """What `crab traffic --sample` printed: the node's name, the time between readings and both."""

    host: str
    elapsed_s: float
    first: list[NicReading]
    second: list[NicReading]


# --------------------------------------------------------------------------- #
# reading sysfs
# --------------------------------------------------------------------------- #
def _text(path: Path) -> str | None:
    try:
        return path.read_text().strip()
    except (OSError, UnicodeDecodeError):
        return None


def _counter(path: Path) -> int | None:
    text = _text(path)
    try:
        return int(text) if text is not None else None
    except ValueError:
        return None


def _names(path: Path) -> list[str]:
    """The entries of a folder in natural order (`mlx5_2` before `mlx5_10`); none when unreadable."""
    try:
        names = [entry.name for entry in path.iterdir()]
    except OSError:
        return []
    return sorted(names, key=_natural_key)


def _natural_key(name: str) -> list[Any]:
    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", name)]


def _words_to_bytes(words: int | None) -> int | None:
    return None if words is None else words * _IB_WORD_BYTES


def _device_path(link: Path) -> Path | None:
    """Where a `device` link ends (the PCI device), or None when it is missing or cannot resolve."""
    if not link.exists():
        return None
    try:
        return link.resolve()
    except (OSError, RuntimeError):
        return None


def _infiniband_devices(sysfs: Path) -> set[Path]:
    """The PCI devices behind the InfiniBand and RoCE devices."""
    root = sysfs / "class" / "infiniband"
    found = (_device_path(root / dev / "device") for dev in _names(root))
    return {path for path in found if path is not None}


def _read_infiniband(sysfs: Path) -> list[NicReading]:
    root = sysfs / "class" / "infiniband"
    nics: list[NicReading] = []
    for dev in _names(root):
        for port in _names(root / dev / "ports"):
            base = root / dev / "ports" / port
            if dev.startswith(_OMNI_PATH_PREFIX):
                nics.append(
                    NicReading(
                        f"{dev}:{port}",
                        KIND_INFINIBAND,
                        _text(base / "link_layer"),
                        None,
                        None,
                        None,
                        False,
                        OMNI_PATH_NOTE,
                    )
                )
                continue
            xmit = _counter(base / "counters" / "port_xmit_data")
            rcv = _counter(base / "counters" / "port_rcv_data")
            wait = _counter(base / "counters" / "port_xmit_wait")
            raw = (xmit, rcv, wait)
            nics.append(
                NicReading(
                    name=f"{dev}:{port}",
                    kind=KIND_INFINIBAND,
                    link_layer=_text(base / "link_layer"),
                    xmit_bytes=_words_to_bytes(xmit),
                    rcv_bytes=_words_to_bytes(rcv),
                    xmit_wait=wait,
                    saturated=any(value == _SATURATED for value in raw),
                    note=None if any(value is not None for value in raw) else _NO_COUNTERS_NOTE,
                )
            )
    return nics


def _read_ethernet(sysfs: Path) -> list[NicReading]:
    root = sysfs / "class" / "net"
    in_ports = _infiniband_devices(sysfs)
    nics: list[NicReading] = []
    for name in _names(root):
        base = root / name
        if name == "lo" or not (base / "device").exists():
            continue
        if _text(base / "type") == _ARPHRD_INFINIBAND:
            continue
        if _device_path(base / "device") in in_ports:
            continue  # the netdev of a RoCE port: its traffic is in the port counters
        tx = _counter(base / "statistics" / "tx_bytes")
        rx = _counter(base / "statistics" / "rx_bytes")
        nics.append(
            NicReading(
                name=name,
                kind=KIND_ETHERNET,
                link_layer="Ethernet",
                xmit_bytes=tx,
                rcv_bytes=rx,
                xmit_wait=None,
                saturated=False,
                note=None if tx is not None or rx is not None else _NO_COUNTERS_NOTE,
            )
        )
    return nics


def _read_cxi(sysfs: Path) -> list[NicReading]:
    return [
        NicReading(name, KIND_CXI, None, None, None, None, False, CXI_NOTE)
        for name in _names(sysfs / "class" / "cxi")
    ]


def read_nics(sysfs: Path) -> list[NicReading]:
    """Every NIC under `sysfs` with its counters: InfiniBand ports, then Ethernet, then cxi.

    A missing folder gives no NICs; an unreadable or non-numeric counter file is a missing counter.
    A netdev on the same PCI device as an InfiniBand device (a RoCE port) is left out, so one NIC
    is read once.
    """
    sysfs = Path(sysfs)
    return [*_read_infiniband(sysfs), *_read_ethernet(sysfs), *_read_cxi(sysfs)]


# --------------------------------------------------------------------------- #
# rates
# --------------------------------------------------------------------------- #
def _delta(before: int | None, after: int | None) -> tuple[int | None, bool]:
    """The difference of two readings of one counter, and whether it went backwards."""
    if before is None or after is None:
        return None, False
    if after < before:
        return None, True
    return after - before, False


def _gbps(delta: int | None, elapsed_s: float) -> float | None:
    return None if delta is None else round(delta * 8 / elapsed_s / 1e9, 4)


def _rate_of(first: NicReading, second: NicReading, elapsed_s: float) -> NicRate:
    notes: list[str] = [note for note in (first.note,) if note is not None]
    out = inn = wait = None
    if not math.isfinite(elapsed_s) or elapsed_s <= 0:
        notes.append(_NO_TIME_NOTE)
    elif first.saturated or second.saturated:
        notes.append(_SATURATED_NOTE)
    else:
        out_bytes, out_back = _delta(first.xmit_bytes, second.xmit_bytes)
        in_bytes, in_back = _delta(first.rcv_bytes, second.rcv_bytes)
        wait_ticks, wait_back = _delta(first.xmit_wait, second.xmit_wait)
        out, inn = _gbps(out_bytes, elapsed_s), _gbps(in_bytes, elapsed_s)
        wait = None if wait_ticks is None else round(wait_ticks / elapsed_s, 2)
        if out_back or in_back or wait_back:
            notes.append(_BACKWARDS_NOTE)
    return NicRate(first.name, first.kind, first.link_layer, out, inn, wait, tuple(notes))


def nic_rates(first: list[NicReading], second: list[NicReading], elapsed_s: float) -> list[NicRate]:
    """The rate of each NIC present in both readings, in the order of the first.

    `elapsed_s` is the time between the two readings. A NIC in only one of them is dropped.
    """
    later = {reading.name: reading for reading in second}
    return [
        _rate_of(reading, later[reading.name], elapsed_s)
        for reading in first
        if reading.name in later
    ]


# --------------------------------------------------------------------------- #
# the sample a node prints
# --------------------------------------------------------------------------- #
def take_sample(
    sysfs: Path,
    host: str,
    interval_s: float,
    sleep: Callable[[float], None] | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Read the counters, sleep `interval_s`, read again: the dict `crab traffic --sample` prints.

    `elapsed_s` is measured between the end of the first reading and the end of the second.
    """
    first = read_nics(sysfs)
    started = clock()
    (sleep or time.sleep)(interval_s)
    second = read_nics(sysfs)
    elapsed = clock() - started
    return {
        "sample_version": SAMPLE_VERSION,
        "host": host,
        "interval_s": interval_s,
        "elapsed_s": elapsed,
        "first": [nic.to_json() for nic in first],
        "second": [nic.to_json() for nic in second],
    }


def _optional_int(value: object) -> int | None | bool:
    """`value` as a counter: an int or None; False when it is neither."""
    if value is None:
        return None
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return False


def _reading_from_json(data: object) -> NicReading | None:
    if not isinstance(data, dict):
        return None
    name, kind = data.get("name"), data.get("kind")
    layer, note = data.get("link_layer"), data.get("note")
    counters = [_optional_int(data.get(key)) for key in ("xmit_bytes", "rcv_bytes", "xmit_wait")]
    if not isinstance(name, str) or not isinstance(kind, str) or any(c is False for c in counters):
        return None
    if not (layer is None or isinstance(layer, str)) or not (note is None or isinstance(note, str)):
        return None
    xmit_bytes, rcv_bytes, xmit_wait = counters
    return NicReading(
        name,
        kind,
        layer,
        xmit_bytes if isinstance(xmit_bytes, int) else None,
        rcv_bytes if isinstance(rcv_bytes, int) else None,
        xmit_wait if isinstance(xmit_wait, int) else None,
        data.get("saturated") is True,
        note,
    )


def _readings_from_json(data: object) -> list[NicReading] | None:
    if not isinstance(data, list):
        return None
    readings = [_reading_from_json(item) for item in data]
    return None if any(reading is None for reading in readings) else [r for r in readings if r]


def parse_sample(text: str) -> Sample | None:
    """The sample in one line of `crab traffic --sample` output, or None unless it is whole."""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    host, elapsed = data.get("host"), data.get("elapsed_s")
    if not isinstance(host, str) or not host:
        return None
    if isinstance(elapsed, bool) or not isinstance(elapsed, int | float):
        return None
    first, second = _readings_from_json(data.get("first")), _readings_from_json(data.get("second"))
    if first is None or second is None:
        return None
    return Sample(host, float(elapsed), first, second)
