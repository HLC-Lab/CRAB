import json
import random
import re
import time
from pathlib import Path

import pytest

from crab.core.allocation.hostlist import compress_hostlist, expand_hostlist

_DIGITS = re.compile(r"^(.*?)(\d+)(\D*)$")


def _natural_key(host: str) -> tuple[str, str, int, int]:
    match = _DIGITS.match(host)
    if match is None:
        return (host, "", -1, 0)
    prefix, digits, suffix = match.groups()
    return (prefix, suffix, int(digits), len(digits))


def test_expand_single_name():
    assert expand_hostlist("gpu01") == ["gpu01"]


def test_expand_top_level_commas():
    assert expand_hostlist("gpu01,node002") == ["gpu01", "node002"]


def test_expand_range_keeps_zero_padding():
    assert expand_hostlist("node[001-003]") == ["node001", "node002", "node003"]


def test_expand_mixed_ranges_and_singles():
    assert expand_hostlist("node[001-003,007],gpu01,sw1[0100,0102]") == [
        "node001",
        "node002",
        "node003",
        "node007",
        "gpu01",
        "sw10100",
        "sw10102",
    ]


def test_expand_multiple_brackets():
    assert expand_hostlist("rack[1-2]node[01-02]") == [
        "rack1node01",
        "rack1node02",
        "rack2node01",
        "rack2node02",
    ]


def test_expand_range_with_step():
    assert expand_hostlist("node[001-005:2]") == ["node001", "node003", "node005"]


def test_expand_empty_string():
    assert expand_hostlist("") == []


def test_expand_order_is_preserved():
    assert expand_hostlist("b[2-3],a1") == ["b2", "b3", "a1"]


@pytest.mark.parametrize(
    "bad",
    [
        "node[003-001]",
        "node[001-005:0]",
        "node[001",
        "node001]",
        "node[]",
        "node[001-002],",
        "node[001-002][",
    ],
)
def test_expand_rejects_malformed(bad):
    with pytest.raises(ValueError):
        expand_hostlist(bad)


VECTORS = json.loads((Path(__file__).parent / "fixtures" / "hostlist_vectors.json").read_text())[
    "cases"
]


@pytest.mark.parametrize("case", VECTORS)
def test_vectors_compress(case):
    assert compress_hostlist(case["hosts"]) == case["text"]


@pytest.mark.parametrize("case", VECTORS)
def test_vectors_hosts_round_trip(case):
    expected = sorted(set(case["hosts"]), key=_natural_key)
    assert expand_hostlist(compress_hostlist(case["hosts"])) == expected


@pytest.mark.parametrize("case", VECTORS)
def test_vectors_text_round_trip(case):
    assert compress_hostlist(expand_hostlist(case["text"])) == case["text"]


def test_random_names_round_trip():
    rng = random.Random(12345)
    prefixes = ["node", "gpu", "a1b", "rack-x", "sw"]
    suffixes = ["", "-ib", "b"]
    styles = ["natural", "pad2", "pad3", "pad4"]
    hosts: list[str] = []
    for _ in range(2000):
        prefix = rng.choice(prefixes)
        value = rng.randrange(0, 120)
        style = rng.choice(styles)
        digits = str(value) if style == "natural" else str(value).zfill(int(style[3:]))
        hosts.append(prefix + digits + rng.choice(suffixes))
    expected = sorted(set(hosts), key=_natural_key)
    assert expand_hostlist(compress_hostlist(hosts)) == expected


@pytest.mark.parametrize("bad", ["", "node001,node002", "node[001]", "node001]"])
def test_compress_rejects_bad_names(bad):
    with pytest.raises(ValueError) as info:
        compress_hostlist(["ok01", bad])
    assert repr(bad) in str(info.value)


def test_compress_50k_names_is_fast():
    hosts = [f"node{i:05d}" for i in range(50_000)]
    start = time.perf_counter()
    result = compress_hostlist(hosts)
    elapsed = time.perf_counter() - start
    assert result == "node[00000-49999]"
    assert elapsed < 0.5


def test_compress_wide_range():
    hosts = [f"node{i:04d}" for i in range(1, 3457)]
    assert compress_hostlist(hosts) == "node[0001-3456]"
