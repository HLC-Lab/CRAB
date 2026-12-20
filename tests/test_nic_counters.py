"""NIC counters read from a sysfs root, and the rates between two readings.

The sysfs trees are built under `tmp_path` in the layouts the kernel documents (InfiniBand ports
under `class/infiniband/<dev>/ports/<p>/counters`, network interfaces under `class/net/<if>`); no
real `/sys` is read. The expected Gb/s are worked out by hand in each test, never recomputed by
the code under test.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from crab.core.execution.nic_counters import (
    NicReading,
    nic_rates,
    parse_sample,
    read_nics,
    take_sample,
)


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text + "\n")


def ib_port(
    sysfs: Path,
    dev: str,
    port: str,
    xmit: int,
    rcv: int,
    wait: int,
    link_layer: str = "InfiniBand",
) -> None:
    base = sysfs / "class" / "infiniband" / dev / "ports" / port
    _write(base / "link_layer", link_layer)
    _write(base / "counters" / "port_xmit_data", str(xmit))
    _write(base / "counters" / "port_rcv_data", str(rcv))
    _write(base / "counters" / "port_xmit_wait", str(wait))


def net_if(
    sysfs: Path, name: str, tx: int, rx: int, physical: bool = True, arphrd: str | None = None
) -> None:
    base = sysfs / "class" / "net" / name
    _write(base / "statistics" / "tx_bytes", str(tx))
    _write(base / "statistics" / "rx_bytes", str(rx))
    if physical:
        (base / "device").mkdir()
    if arphrd is not None:
        _write(base / "type", arphrd)


def reading(
    name: str = "mlx5_0:1",
    kind: str = "infiniband",
    xmit_bytes: int | None = 0,
    rcv_bytes: int | None = 0,
    xmit_wait: int | None = 0,
    saturated: bool = False,
    note: str | None = None,
) -> NicReading:
    return NicReading(name, kind, "InfiniBand", xmit_bytes, rcv_bytes, xmit_wait, saturated, note)


# --------------------------------------------------------------------------- #
# reading counters
# --------------------------------------------------------------------------- #
def test_infiniband_data_counters_are_four_byte_words(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", xmit=1000, rcv=250, wait=77)

    (nic,) = read_nics(tmp_path)

    assert nic.name == "mlx5_0:1"
    assert nic.kind == "infiniband"
    assert nic.link_layer == "InfiniBand"
    assert nic.xmit_bytes == 4000
    assert nic.rcv_bytes == 1000
    assert nic.xmit_wait == 77  # clock ticks, not words
    assert not nic.saturated
    assert nic.note is None


def test_ports_come_in_natural_order(tmp_path: Path) -> None:
    for dev in ("mlx5_10", "mlx5_2", "mlx5_0"):
        ib_port(tmp_path, dev, "1", 1, 1, 1)
    ib_port(tmp_path, "mlx5_0", "2", 1, 1, 1)

    assert [nic.name for nic in read_nics(tmp_path)] == [
        "mlx5_0:1",
        "mlx5_0:2",
        "mlx5_2:1",
        "mlx5_10:1",
    ]


def test_a_roce_port_says_its_link_layer(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_1", "1", 1, 1, 1, link_layer="Ethernet")

    (nic,) = read_nics(tmp_path)

    assert nic.kind == "infiniband"
    assert nic.link_layer == "Ethernet"


def test_ethernet_interfaces_read_byte_counters_and_skip_virtual_ones(tmp_path: Path) -> None:
    net_if(tmp_path, "eth0", tx=5000, rx=9000)
    net_if(tmp_path, "lo", tx=1, rx=1, physical=False)
    net_if(tmp_path, "docker0", tx=1, rx=1, physical=False)
    net_if(tmp_path, "veth1", tx=1, rx=1, physical=False)

    (nic,) = read_nics(tmp_path)

    assert (nic.name, nic.kind, nic.link_layer) == ("eth0", "ethernet", "Ethernet")
    assert (nic.xmit_bytes, nic.rcv_bytes, nic.xmit_wait) == (5000, 9000, None)


def test_lo_is_skipped_even_when_it_has_a_device_link(tmp_path: Path) -> None:
    net_if(tmp_path, "lo", tx=1, rx=1, physical=True)

    assert read_nics(tmp_path) == []


def test_an_ipoib_interface_is_not_counted_twice(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", 10, 10, 0)
    net_if(tmp_path, "ib0", tx=40, rx=40, arphrd="32")

    assert [nic.name for nic in read_nics(tmp_path)] == ["mlx5_0:1"]


def test_cxi_devices_are_listed_without_counters(tmp_path: Path) -> None:
    (tmp_path / "class" / "cxi" / "cxi0").mkdir(parents=True)
    (tmp_path / "class" / "cxi" / "cxi1").mkdir(parents=True)

    first, second = read_nics(tmp_path)

    assert (first.name, first.kind) == ("cxi0", "cxi")
    assert second.name == "cxi1"
    assert (first.xmit_bytes, first.rcv_bytes, first.xmit_wait) == (None, None, None)
    assert first.note is not None and "not verified" in first.note


def pci_device(sysfs: Path, address: str) -> Path:
    path = sysfs / "devices" / "pci0000:00" / address
    path.mkdir(parents=True, exist_ok=True)
    return path


def link_device(sysfs: Path, class_dir: str, name: str, device: Path) -> None:
    """Point `class/<class_dir>/<name>/device` at a PCI device, as the kernel does."""
    base = sysfs / "class" / class_dir / name
    base.mkdir(parents=True, exist_ok=True)
    (base / "device").symlink_to(device)


def test_a_roce_port_and_its_netdev_are_one_nic_not_two(tmp_path: Path) -> None:
    pci = pci_device(tmp_path, "0000:01:00.0")
    ib_port(tmp_path, "mlx5_0", "1", 10, 10, 0, link_layer="Ethernet")
    link_device(tmp_path, "infiniband", "mlx5_0", pci)
    net_if(tmp_path, "eth2", tx=40, rx=40, physical=False)
    link_device(tmp_path, "net", "eth2", pci)

    assert [nic.name for nic in read_nics(tmp_path)] == ["mlx5_0:1"]


def test_a_netdev_on_another_pci_device_is_still_read(tmp_path: Path) -> None:
    roce = pci_device(tmp_path, "0000:01:00.0")
    other = pci_device(tmp_path, "0000:02:00.0")
    ib_port(tmp_path, "mlx5_0", "1", 10, 10, 0, link_layer="Ethernet")
    link_device(tmp_path, "infiniband", "mlx5_0", roce)
    net_if(tmp_path, "eth2", tx=40, rx=40, physical=False)
    link_device(tmp_path, "net", "eth2", roce)
    net_if(tmp_path, "eth0", tx=5, rx=6, physical=False)
    link_device(tmp_path, "net", "eth0", other)

    assert [nic.name for nic in read_nics(tmp_path)] == ["mlx5_0:1", "eth0"]


def test_a_netdev_is_kept_when_the_infiniband_device_has_no_device_link(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", 10, 10, 0)
    net_if(tmp_path, "eth0", tx=5, rx=6)  # its `device` is its own folder

    assert [nic.name for nic in read_nics(tmp_path)] == ["mlx5_0:1", "eth0"]


def test_omni_path_counters_are_not_converted(tmp_path: Path) -> None:
    ib_port(tmp_path, "hfi1_0", "1", xmit=1000, rcv=250, wait=77)

    (nic,) = read_nics(tmp_path)

    assert nic.name == "hfi1_0:1"
    assert (nic.xmit_bytes, nic.rcv_bytes, nic.xmit_wait) == (None, None, None)
    assert nic.note is not None and "Omni-Path counters are not converted" in nic.note

    (rate,) = nic_rates([nic], [nic], 1.0)
    assert (rate.gbps_out, rate.gbps_in, rate.xmit_wait_per_s) == (None, None, None)
    assert any("Omni-Path" in note for note in rate.notes)


def test_the_32_bit_saturation_value_marks_the_reading(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", xmit=4294967295, rcv=10, wait=0)

    (nic,) = read_nics(tmp_path)

    assert nic.saturated


def test_a_port_without_counters_is_listed_with_a_note(tmp_path: Path) -> None:
    (tmp_path / "class" / "infiniband" / "mlx5_0" / "ports" / "1").mkdir(parents=True)

    (nic,) = read_nics(tmp_path)

    assert nic.xmit_bytes is None and nic.rcv_bytes is None and nic.xmit_wait is None
    assert nic.note is not None and "counters" in nic.note


def test_unreadable_counter_text_is_a_missing_counter(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", 1, 1, 1)
    _write(tmp_path / "class/infiniband/mlx5_0/ports/1/counters/port_rcv_data", "not a number")

    (nic,) = read_nics(tmp_path)

    assert nic.rcv_bytes is None
    assert nic.xmit_bytes == 4


def test_an_empty_sysfs_has_no_nics(tmp_path: Path) -> None:
    assert read_nics(tmp_path) == []
    assert read_nics(tmp_path / "does-not-exist") == []


# --------------------------------------------------------------------------- #
# rates
# --------------------------------------------------------------------------- #
def test_two_readings_give_gbps_and_a_wait_rate() -> None:
    # 2.5e9 bytes in 2 s out = 1.25e9 B/s = 10 Gb/s; 1.0e9 bytes in = 4 Gb/s; 600 ticks / 2 s.
    first = reading(xmit_bytes=1_000_000_000, rcv_bytes=500_000_000, xmit_wait=100)
    second = reading(xmit_bytes=3_500_000_000, rcv_bytes=1_500_000_000, xmit_wait=700)

    (rate,) = nic_rates([first], [second], 2.0)

    assert rate.name == "mlx5_0:1"
    assert rate.kind == "infiniband"
    assert rate.link_layer == "InfiniBand"
    assert rate.gbps_out == pytest.approx(10.0)
    assert rate.gbps_in == pytest.approx(4.0)
    assert rate.xmit_wait_per_s == pytest.approx(300.0)
    assert rate.notes == ()


def test_an_idle_nic_has_rate_zero_not_null() -> None:
    (rate,) = nic_rates([reading(xmit_bytes=7)], [reading(xmit_bytes=7)], 2.0)

    assert rate.gbps_out == 0
    assert rate.gbps_in == 0
    assert rate.xmit_wait_per_s == 0


def test_a_counter_that_went_backwards_has_no_rate_and_a_note() -> None:
    first = reading(xmit_bytes=9_000, rcv_bytes=0, xmit_wait=0)
    second = reading(xmit_bytes=1_000, rcv_bytes=1_250_000_000, xmit_wait=0)

    (rate,) = nic_rates([first], [second], 1.0)

    assert rate.gbps_out is None
    assert rate.gbps_in == pytest.approx(10.0)  # the other counters still count
    assert rate.xmit_wait_per_s == 0
    assert any("backwards" in note for note in rate.notes)


def test_a_saturated_legacy_counter_gives_no_rates_and_a_note() -> None:
    first = reading(saturated=True)
    second = reading(xmit_bytes=10**9, saturated=True)

    (rate,) = nic_rates([first], [second], 1.0)

    assert (rate.gbps_out, rate.gbps_in, rate.xmit_wait_per_s) == (None, None, None)
    assert any("4294967295" in note for note in rate.notes)


def test_a_nic_without_a_counter_has_a_null_rate_and_no_made_up_note() -> None:
    # An Ethernet interface has no port_xmit_wait.
    first = reading("eth0", "ethernet", 0, 0, None)
    second = reading("eth0", "ethernet", 1_250_000_000, 0, None)

    (rate,) = nic_rates([first], [second], 1.0)

    assert rate.gbps_out == pytest.approx(10.0)
    assert rate.xmit_wait_per_s is None
    assert rate.notes == ()


def test_a_cxi_nic_keeps_the_reading_note() -> None:
    cxi = reading("cxi0", "cxi", None, None, None, note="format not verified")

    (rate,) = nic_rates([cxi], [cxi], 1.0)

    assert (rate.gbps_out, rate.gbps_in, rate.xmit_wait_per_s) == (None, None, None)
    assert rate.notes == ("format not verified",)


def test_a_nic_present_in_one_reading_only_is_dropped() -> None:
    both = reading("mlx5_0:1")
    gone = reading("mlx5_1:1")

    rates = nic_rates([both, gone], [both], 1.0)

    assert [rate.name for rate in rates] == ["mlx5_0:1"]


@pytest.mark.parametrize("elapsed", [0.0, -1.0, float("nan"), float("inf")])
def test_no_usable_elapsed_time_gives_no_rates(elapsed: float) -> None:
    (rate,) = nic_rates([reading()], [reading(xmit_bytes=10**9)], elapsed)

    assert (rate.gbps_out, rate.gbps_in, rate.xmit_wait_per_s) == (None, None, None)
    assert rate.notes


# --------------------------------------------------------------------------- #
# the sample a node prints
# --------------------------------------------------------------------------- #
def test_a_sample_reads_twice_around_the_sleep(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", xmit=100, rcv=50, wait=1)
    slept: list[float] = []
    clock = iter([10.0, 12.5])

    def sleep(seconds: float) -> None:
        slept.append(seconds)
        ib_port(tmp_path, "mlx5_0", "1", xmit=300, rcv=90, wait=9)

    sample = take_sample(tmp_path, "node0001", 2.0, sleep=sleep, clock=lambda: next(clock))

    assert slept == [2.0]
    assert sample["host"] == "node0001"
    assert sample["interval_s"] == 2.0
    assert sample["elapsed_s"] == 2.5
    assert sample["first"][0]["xmit_bytes"] == 400
    assert sample["second"][0]["xmit_bytes"] == 1200


def test_a_sample_line_parses_back_into_readings(tmp_path: Path) -> None:
    ib_port(tmp_path, "mlx5_0", "1", xmit=1, rcv=2, wait=3)
    sample = take_sample(
        tmp_path, "node0001", 0.5, sleep=lambda _: None, clock=iter([0.0, 1.0]).__next__
    )

    parsed = parse_sample(json.dumps(sample))

    assert parsed is not None
    assert parsed.host == "node0001"
    assert parsed.elapsed_s == 1.0
    assert parsed.first == parsed.second == read_nics(tmp_path)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "not json",
        "[1, 2]",
        '{"host": "n1"}',
        '{"host": "", "elapsed_s": 1, "first": [], "second": []}',
        '{"host": "n1", "elapsed_s": "x", "first": [], "second": []}',
        '{"host": "n1", "elapsed_s": 1, "first": [{"name": 3}], "second": []}',
        '{"host": "n1", "elapsed_s": 1, "first": "x", "second": []}',
    ],
)
def test_a_damaged_sample_line_is_none(text: str) -> None:
    assert parse_sample(text) is None
