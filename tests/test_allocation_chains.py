"""Which chained apps (start "sN") run on another app's nodes (ADR-032).

Indices are positions in the runner's app order; "sN" names position N.
"""

import pytest

from crab.core.allocation.chains import resolve_chains


def test_time_started_apps_are_all_heads():
    assert resolve_chains(["0", "5.0", "0"]) == {}


def test_chained_app_uses_its_predecessors_nodes():
    assert resolve_chains(["0", "s0"]) == {1: 0}


def test_chain_is_transitive():
    assert resolve_chains(["0", "s0", "s1", "s2"]) == {1: 0, 2: 0, 3: 0}


def test_chain_follows_app_order_not_list_order():
    # app 0 waits for app 2, which waits for app 1 (a head)
    assert resolve_chains(["s2", "0", "s1"]) == {0: 1, 2: 1}


def test_a_chain_always_follows_start_without_partition_overrides():
    assert resolve_chains(["0", "s0", "s1"]) == {1: 0, 2: 0}


def test_two_apps_reusing_the_same_nodes_at_once_is_an_error():
    with pytest.raises(ValueError, match=r"apps 1 and 2 both start after app 0"):
        resolve_chains(["0", "s0", "s0"])
    with pytest.raises(ValueError, match=r"apps 2 and 3 both start after app 1"):
        resolve_chains(["0", "s0", "s1", "s1"])


def test_start_naming_no_app_is_an_error():
    with pytest.raises(ValueError, match=r"app 1: start 's5' names no app"):
        resolve_chains(["0", "s5"])
    with pytest.raises(ValueError, match=r"app 1: start 'sx' names no app"):
        resolve_chains(["0", "sx"])


def test_start_cycle_is_an_error():
    with pytest.raises(ValueError, match=r"cycle: app 0 -> app 1 -> app 0"):
        resolve_chains(["s1", "s0"])
    with pytest.raises(ValueError, match=r"cycle: app 0 -> app 0"):
        resolve_chains(["s0"])
