"""Node facts from one grouped `sinfo` call: state buckets, GRES, profiles and the scheduler call."""

import subprocess
import time
from collections.abc import Callable

import pytest

from crab.core.allocation.node_facts import (
    STATE_BUCKETS,
    NodeFacts,
    parse_sinfo_facts,
    state_bucket,
)
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.log import CrabLogger


@pytest.mark.parametrize(
    ("raw", "bucket"),
    [
        ("idle", "idle"),
        ("IDLE", "idle"),
        ("mixed", "mixed"),
        ("mix", "mixed"),
        ("allocated", "allocated"),
        ("alloc", "allocated"),
        ("completing", "allocated"),
        ("comp", "allocated"),
        ("reserved", "reserved"),
        ("resv", "reserved"),
        ("maint", "reserved"),
        ("planned", "idle"),
        ("plnd", "idle"),
        ("idle-", "idle"),
        ("mixed-", "mixed"),
        ("idle?", "idle"),
        ("drained", "drained"),
        ("drain", "drained"),
        ("draining", "drained"),
        ("drng", "drained"),
        ("down", "down"),
        ("fail", "down"),
        ("failing", "down"),
        ("inval", "down"),
        ("unknown", "down"),
        ("unk", "down"),
        ("no_respond", "down"),
        ("powered_down", "off"),
        ("power_down", "off"),
        ("powering_down", "off"),
        ("powering_up", "off"),
        ("something_new", "other"),
        ("", "other"),
    ],
)
def test_state_bucket_maps_each_raw_state(raw: str, bucket: str) -> None:
    assert state_bucket(raw) == bucket


@pytest.mark.parametrize(
    ("raw", "bucket"),
    [
        ("idle*", "down"),
        ("mixed*", "down"),
        ("drained*", "down"),
        ("idle~", "off"),
        ("mixed~", "off"),
        ("allocated#", "allocated"),
        ("idle!", "idle"),
        ("idle%", "idle"),
        ("mixed$", "mixed"),
        ("idle@", "idle"),
        ("idle^", "idle"),
        ("idle-", "idle"),
        ("idle+", "idle"),
        ("idle+drain", "drained"),
        ("mixed+drain", "drained"),
        ("allocated+drain", "drained"),
        ("idle+drain*", "down"),
    ],
)
def test_state_bucket_handles_flags_and_compounds(raw: str, bucket: str) -> None:
    assert state_bucket(raw) == bucket


def test_state_buckets_are_in_display_order() -> None:
    assert STATE_BUCKETS == (
        "idle",
        "mixed",
        "allocated",
        "reserved",
        "drained",
        "down",
        "off",
        "other",
    )


def test_one_profile_per_host_with_partitions_merged_and_sorted() -> None:
    text = (
        "node[01-02]|gpu,a100|gpu:a100:4|64|256000|debug|idle\n"
        "node[01-02]|gpu,a100|gpu:a100:4|64|256000|batch*|idle\n"
    )
    facts = parse_sinfo_facts(text)
    assert len(facts.profiles) == 1
    profile = facts.profiles[0]
    assert profile.id == "p0"
    assert profile.hosts == "node[01-02]"
    assert profile.partitions == ("batch", "debug")
    assert profile.source == "sinfo"
    assert facts.states == {"idle": "node[01-02]"}


def test_first_line_hardware_wins_for_a_host_on_two_partitions() -> None:
    text = "node01|a|gpu:a100:4|64|256000|batch|idle\nnode01|b|gpu:a100:8|32|1000|debug|mixed\n"
    facts = parse_sinfo_facts(text)
    assert len(facts.profiles) == 1
    profile = facts.profiles[0]
    assert (profile.features, profile.gpus, profile.cpus, profile.memory_mb) == (
        ("a",),
        4,
        64,
        256000,
    )
    assert profile.partitions == ("batch", "debug")
    assert facts.states == {"idle": "node01"}


@pytest.mark.parametrize(
    ("gres", "gpus", "gpu_type"),
    [
        ("gpu:4", 4, None),
        ("gpu:a100:4", 4, "a100"),
        ("gpu:nvidia_a100-sxm4-64gb:4(S:0-1)", 4, "nvidia_a100-sxm4-64gb"),
        ("gpu:a100:4(IDX:0-3)", 4, "a100"),
        ("gpu:a100:2,gpu:a100:2", 4, "a100"),
        ("gpu:a100:4(S:0,1),gpu:a100:4(S:2,3)", 8, "a100"),
        ("gpu:2,gpu:h100:2", 4, "h100"),
        ("nvme:1", 0, None),
        ("nvme:1,gpu:a100:2", 2, "a100"),
        ("(null)", 0, None),
        ("", 0, None),
    ],
)
def test_gres_forms(gres: str, gpus: int, gpu_type: str | None) -> None:
    facts = parse_sinfo_facts(f"node01|(null)|{gres}|64|256000|batch|idle\n")
    assert len(facts.profiles) == 1
    assert (facts.profiles[0].gpus, facts.profiles[0].gpu_type) == (gpus, gpu_type)


@pytest.mark.parametrize(
    ("cpus", "memory", "want_cpus", "want_memory"),
    [
        ("32", "512000", 32, 512000),
        ("32+", "512000+", 32, 512000),
        ("many", "lots", None, None),
        ("", "", None, None),
    ],
)
def test_cpus_and_memory(
    cpus: str, memory: str, want_cpus: int | None, want_memory: int | None
) -> None:
    facts = parse_sinfo_facts(f"node01|(null)|(null)|{cpus}|{memory}|batch|idle\n")
    profile = facts.profiles[0]
    assert (profile.cpus, profile.memory_mb) == (want_cpus, want_memory)


@pytest.mark.parametrize(
    ("features", "want"),
    [
        ("(null)", ()),
        ("", ()),
        ("gpu,a100", ("a100", "gpu")),
        ("a100,gpu,a100", ("a100", "gpu")),
    ],
)
def test_features(features: str, want: tuple[str, ...]) -> None:
    facts = parse_sinfo_facts(f"node01|{features}|(null)|64|256000|batch|idle\n")
    assert facts.profiles[0].features == want


def test_unknown_extra_columns_are_tolerated() -> None:
    facts = parse_sinfo_facts("node01|gpu|gpu:4|64|256000|batch|idle|extra|more\n")
    assert len(facts.profiles) == 1
    assert facts.profiles[0].gpus == 4


def test_bad_lines_are_skipped_without_raising() -> None:
    text = (
        "\n"
        "   \n"
        "node01|gpu|gpu:4|64|256000|batch\n"
        "just text\n"
        "node[01|gpu|gpu:4|64|256000|batch|idle\n"
        "|gpu|gpu:4|64|256000|batch|idle\n"
        "node02|gpu|gpu:4|64|256000|batch|idle\n"
    )
    facts = parse_sinfo_facts(text)
    assert len(facts.profiles) == 1
    assert facts.profiles[0].hosts == "node02"
    assert facts.states == {"idle": "node02"}


def test_empty_text_gives_empty_facts() -> None:
    assert parse_sinfo_facts("") == NodeFacts(profiles=(), states={})


def test_profile_ids_follow_the_natural_order_of_the_first_host() -> None:
    text = (
        "node[0181-0200]|(null)|(null)|32|1000|batch|idle\n"
        "node[0001-0180]|gpu|gpu:4|64|2000|batch|idle\n"
        "gpu[2,10]|(null)|(null)|16|500|batch|idle\n"
    )
    facts = parse_sinfo_facts(text)
    assert [(p.id, p.hosts) for p in facts.profiles] == [
        ("p0", "gpu[2,10]"),
        ("p1", "node[0001-0180]"),
        ("p2", "node[0181-0200]"),
    ]


def test_hosts_with_equal_hardware_share_one_profile_even_across_lines() -> None:
    text = (
        "node[01-02]|gpu|gpu:4|64|2000|batch|idle\nnode[03-04]|gpu|gpu:4|64|2000|batch|allocated\n"
    )
    facts = parse_sinfo_facts(text)
    assert [p.hosts for p in facts.profiles] == ["node[01-04]"]
    assert facts.states == {"idle": "node[01-02]", "allocated": "node[03-04]"}


def test_profile_hosts_are_compressed() -> None:
    facts = parse_sinfo_facts("node[0001-0180]|gpu|gpu:4|64|2000|batch|idle\n")
    assert facts.profiles[0].hosts == "node[0001-0180]"


def test_states_put_every_host_in_one_bucket_and_drop_empty_buckets() -> None:
    text = (
        "node[01-03]|(null)|(null)|8|100|batch|idle\n"
        "node04|(null)|(null)|8|100|batch|mixed\n"
        "node05|(null)|(null)|8|100|batch|idle+drain\n"
        "node06|(null)|(null)|8|100|batch|down*\n"
        "node07|(null)|(null)|8|100|batch|idle~\n"
        "node08|(null)|(null)|8|100|batch|strange\n"
    )
    facts = parse_sinfo_facts(text)
    assert facts.states == {
        "idle": "node[01-03]",
        "mixed": "node04",
        "drained": "node05",
        "down": "node06",
        "off": "node07",
        "other": "node08",
    }
    assert list(facts.states) == [b for b in STATE_BUCKETS if b in facts.states]


def test_twenty_thousand_nodes_parse_within_a_second() -> None:
    lines = []
    for i in range(100):
        first, last = i * 200 + 1, (i + 1) * 200
        lines.append(
            f"c[{first:05d}-{last:05d}]|gpu|gpu:a100:4|64|256000|batch|{'idle' if i % 2 else 'mixed'}"
        )
    text = "\n".join(lines) + "\n"
    start = time.perf_counter()
    facts = parse_sinfo_facts(text)
    elapsed = time.perf_counter() - start
    assert elapsed < 1.0
    assert len(facts.profiles) == 1
    assert facts.profiles[0].hosts == "c[00001-20000]"
    assert set(facts.states) == {"idle", "mixed"}


class _FakeRunner:
    def __init__(self, answer: str | BaseException) -> None:
        self.answer = answer
        self.calls: list[list[str]] = []

    def __call__(self, cmd: list[str]) -> str:
        self.calls.append(list(cmd))
        if isinstance(self.answer, BaseException):
            raise self.answer
        return self.answer


def _scheduler(runner: Callable[[list[str]], str]) -> SlurmScheduler:
    return SlurmScheduler(CrabLogger(), "/", runner=runner)


def test_node_facts_text_returns_the_sinfo_text() -> None:
    runner = _FakeRunner("node01|gpu|gpu:4|64|2000|batch|idle\n")
    assert _scheduler(runner).node_facts_text() == "node01|gpu|gpu:4|64|2000|batch|idle\n"
    assert runner.calls == [["sinfo", "-a", "-h", "-e", "-o", "%N|%f|%G|%c|%m|%P|%T"]]


@pytest.mark.parametrize(
    "answer",
    [
        subprocess.CalledProcessError(1, "sinfo"),
        FileNotFoundError("sinfo"),
        "",
        "  \n \n",
    ],
)
def test_node_facts_text_is_none_when_unreadable(answer: str | BaseException) -> None:
    assert _scheduler(_FakeRunner(answer)).node_facts_text() is None
