import pytest

from crab.core.allocation.hostlist import expand_hostlist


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
