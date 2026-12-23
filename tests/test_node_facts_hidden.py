"""A cluster that hides node details from users (Slurm `PrivateData=nodes`).

`sinfo` and `scontrol show node` fail for a normal user with `Access/permission denied` on stderr
and nothing on stdout; `scontrol show topology` and the user's own jobs still work. Every Slurm
command goes through `fabric_synth.HiddenRunner`: nothing here talks to a real cluster.
`crab fabric`, `crab fabric --state`, `crab fabric --node` and the layout pick keep working as far
as the data allows and say plainly what is hidden. The three real captures (a four-GPU node: the
`crab probe --json` answer, the raw `nvidia-smi topo -m` text and the `crab traffic --json`
answer, hosts renamed) are parsed through the same readers the dashboard uses.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from crab.cli import contract
from crab.core.allocation.hostlist import expand_hostlist
from crab.core.allocation.node_detail import save_probe
from crab.core.allocation.node_facts import NodeFactsHidden
from crab.core.allocation.pick import pick_layout_nodes
from crab.core.execution.probe_gpu_links import parse_topo_matrix
from crab.core.execution.scheduler.slurm import SlurmScheduler
from crab.log import CrabLogger
from fabric_synth import DENIED_STDERR, SHAPES, HiddenRunner, OwnJob, denied
from settings_fixtures import slurm_settings

FIXTURES = Path(__file__).parent / "fixtures"
PROBE_CAPTURE = FIXTURES / "probe" / "four_gpu_six_nic_infiniband_h100.json"
TOPO_CAPTURE = FIXTURES / "probe" / "nvidia_topo_four_gpu_nv6_six_nic_ansi.txt"
TRAFFIC_CAPTURE = FIXTURES / "traffic" / "six_nic_idle.json"

SHAPE = SHAPES["hidden7k"]
SINFO_CMD = ["sinfo", "-a", "-h", "-e", "-o", "%N|%f|%G|%c|%m|%P|%T"]
NODE_CMD = ["sinfo", "-a", "-N", "-n", "node0001", "-h", "-o", "%N|%f|%G|%c|%m|%P|%T"]
HIDDEN_FABRIC_NOTE = (
    "This cluster hides node details from users (Slurm PrivateData=nodes): the map has the "
    "switch tree only. Partitions, GPUs and node states are unknown."
)
HIDDEN_STATE_NOTE = "Only the nodes of your own jobs have a state: this cluster hides the others."
FIXED_NOW = "2026-03-01T12:00:00Z"
JOB = OwnJob(id="1000001", name="crab_osu", nodes="node[0001-0002]")


def _scheduler(runner: Any) -> SlurmScheduler:
    return SlurmScheduler(CrabLogger(), "/", runner=runner)


def _answers(**by_command: str | Exception):
    """A runner that answers by the first word of the command, recording every call."""
    calls: list[list[str]] = []

    def run(cmd: list[str]) -> str:
        calls.append(list(cmd))
        answer = by_command[cmd[0]]
        if isinstance(answer, Exception):
            raise answer
        return answer

    run.calls = calls  # type: ignore[attr-defined]
    return run


# -- the typed denial at the scheduler --------------------------------------------------------


def test_the_node_facts_call_says_hidden_on_a_permission_denial() -> None:
    runner = HiddenRunner(SHAPE)

    with pytest.raises(NodeFactsHidden):
        _scheduler(runner).node_facts_text()


def test_the_per_node_call_says_hidden_on_a_permission_denial() -> None:
    runner = HiddenRunner(SHAPE)

    with pytest.raises(NodeFactsHidden):
        _scheduler(runner).node_line("node0001")


def test_the_usable_nodes_call_says_hidden_on_a_permission_denial() -> None:
    runner = HiddenRunner(SHAPE)

    with pytest.raises(NodeFactsHidden):
        _scheduler(runner).usable_nodes()


def test_the_hidden_error_is_still_a_subprocess_error() -> None:
    """Older handlers that catch `SubprocessError` keep working."""
    assert issubclass(NodeFactsHidden, subprocess.SubprocessError)


@pytest.mark.parametrize(
    "error",
    [
        subprocess.CalledProcessError(
            1, ["sinfo"], output="", stderr="slurm_load_node: Socket timed out"
        ),
        subprocess.CalledProcessError(1, ["sinfo"]),
        subprocess.CalledProcessError(1, ["sinfo"], output="", stderr=b"not text"),
        FileNotFoundError("sinfo"),
    ],
)
def test_any_other_failure_is_still_none(error: Exception) -> None:
    scheduler = _scheduler(_answers(sinfo=error))

    assert scheduler.node_facts_text() is None
    assert scheduler.node_line("node0001") is None


def test_the_denial_text_is_found_whatever_surrounds_it() -> None:
    error = subprocess.CalledProcessError(
        1, ["sinfo"], output="", stderr=f"sinfo: error: {DENIED_STDERR}\n"
    )

    with pytest.raises(NodeFactsHidden):
        _scheduler(_answers(sinfo=error)).node_facts_text()


def test_the_default_runner_keeps_stderr_for_the_denial_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []

    def fake_check_output(cmd: list[str], **kwargs: Any) -> str:
        calls.append(kwargs)
        raise subprocess.CalledProcessError(1, cmd, output="", stderr=DENIED_STDERR)

    monkeypatch.setattr(subprocess, "check_output", fake_check_output)

    with pytest.raises(NodeFactsHidden):
        SlurmScheduler(CrabLogger(), "/").node_facts_text()
    assert calls == [{"text": True, "stderr": subprocess.PIPE}]


# -- crab fabric --json ------------------------------------------------------------------------


def _fabric(data: dict[str, Any]) -> dict[str, Any]:
    fabric: dict[str, Any] = data["fabric"]
    return fabric


def test_the_fabric_is_built_from_the_switch_tree_alone() -> None:
    data = contract.gather_fabric(runner=HiddenRunner(SHAPE))

    fabric = _fabric(data)
    assert data["scheduler"] == "slurm"
    assert data["node_facts"] == "hidden"
    assert len(expand_hostlist(fabric["hosts"])) == 7612
    assert fabric["unplaced"] == ""
    assert fabric["source"] == "slurm-topology"
    assert fabric["layout_hint"] == "tree"
    by_level: dict[int, int] = {}
    for group in fabric["groups"]:
        by_level[group["level"]] = by_level.get(group["level"], 0) + 1
    assert by_level == {0: 161, 1: 10, 2: 1}
    sizes = sorted(group["count"] for group in fabric["groups"] if group["level"] == 0)
    assert sizes.count(72) == 90 and sizes.count(16) == 70 and sizes.count(12) == 1
    # the 12-host login leaf hangs straight under the top switch, one level up
    by_id = {group["id"]: group for group in fabric["groups"]}
    login = next(g for g in fabric["groups"] if g["level"] == 0 and g["count"] == 12)
    assert by_id[login["parent"]]["level"] == 2


def test_every_host_has_one_unknown_hardware_profile() -> None:
    fabric = _fabric(contract.gather_fabric(runner=HiddenRunner(SHAPE)))

    assert len(fabric["profiles"]) == 1
    profile = fabric["profiles"][0]
    assert len(expand_hostlist(profile["hosts"])) == 7612
    assert profile["source"] == "unknown"
    assert profile["partitions"] == [] and profile["features"] == []
    assert profile["gpus"] == 0 and profile["gpu_type"] is None
    assert profile["cpus"] is None and profile["memory_mb"] is None


def test_the_hidden_fabric_says_so_in_its_notes() -> None:
    fabric = _fabric(contract.gather_fabric(runner=HiddenRunner(SHAPE)))

    assert HIDDEN_FABRIC_NOTE in fabric["notes"]


def test_the_hidden_fabric_asks_for_the_topology_and_the_nodes_once_each() -> None:
    runner = HiddenRunner(SHAPE)

    contract.gather_fabric(runner=runner)

    assert sorted(runner.calls) == sorted(
        [["scontrol", "show", "topology"], SINFO_CMD, ["scontrol", "show", "config"]]
    )


@pytest.mark.parametrize("topology", [None, "", "SwitchName=x\n"])
def test_without_a_readable_tree_too_the_fabric_is_unavailable_and_names_both_causes(
    topology: str | None,
) -> None:
    def run(cmd: list[str]) -> str:
        if cmd[:3] == ["scontrol", "show", "topology"]:
            if topology is None:
                raise subprocess.CalledProcessError(1, cmd)
            return topology
        raise denied(cmd)

    data = contract.gather_fabric(runner=run)

    assert data["available"] is False
    assert "fabric" not in data
    note = data["note"]
    assert "PrivateData=nodes" in note and "switch tree" in note


def test_other_sinfo_failures_keep_the_old_unavailable_answer() -> None:
    def run(cmd: list[str]) -> str:
        if cmd[0] == "sinfo":
            raise subprocess.CalledProcessError(1, cmd, output="", stderr="Socket timed out")
        return "SwitchName=s Level=0 Nodes=node[01-02]\n"

    data = contract.gather_fabric(runner=run)

    assert data["available"] is False
    assert data["note"] == "sinfo is unavailable or printed no nodes."


# -- crab fabric --state --json ----------------------------------------------------------------


def test_the_state_covers_the_nodes_of_the_users_own_jobs_only() -> None:
    runner = HiddenRunner(SHAPE, own_jobs=[JOB, OwnJob("1000002", "sim", "node[0100,0105]")])

    data = contract.gather_fabric(runner=runner, state=True, user="alice", now=lambda: _moment())

    assert data.get("available") is not False
    assert data["states"] == {"allocated": "node[0001-0002,0100,0105]"}
    assert data["partial"] is True
    assert data["node_facts"] == "hidden"
    assert data["note"] == HIDDEN_STATE_NOTE
    assert data["fabric_version"] == 1
    assert data["taken_at"] == "2026-03-01T12:00:00Z"
    squeue = [call for call in runner.calls if call[0] == "squeue"]
    assert len(squeue) == 1 and squeue[0][-2:] == ["-u", "alice"]


def test_the_state_of_a_user_without_jobs_is_empty_but_still_partial() -> None:
    data = contract.gather_fabric(
        runner=HiddenRunner(SHAPE), state=True, user="alice", now=lambda: _moment()
    )

    assert data["states"] == {}
    assert data["partial"] is True and data["note"] == HIDDEN_STATE_NOTE
    assert data.get("available") is not False


def test_the_state_is_unavailable_when_squeue_fails_too() -> None:
    def run(cmd: list[str]) -> str:
        if cmd[0] == "squeue":
            raise subprocess.CalledProcessError(1, cmd)
        raise denied(cmd)

    data = contract.gather_fabric(runner=run, state=True, user="alice")

    assert data["available"] is False
    assert "PrivateData=nodes" in data["note"] and "squeue" in data["note"]


def test_a_readable_state_is_not_partial() -> None:
    from fabric_synth import sinfo_text

    runner = _answers(sinfo=sinfo_text(SHAPES["lab4"]))

    data = contract.gather_fabric(runner=runner, state=True, now=lambda: _moment())

    assert "partial" not in data and "node_facts" not in data


def _moment():
    from datetime import datetime, timezone

    return datetime(2026, 3, 1, 12, 0, 0, tzinfo=timezone.utc)


# -- crab fabric --node HOST --json ------------------------------------------------------------


class Srun:
    """A timed runner that answers like `srun` and records its calls."""

    def __init__(self, answer: str | Exception) -> None:
        self.answer = answer
        self.calls: list[tuple[list[str], float]] = []

    def __call__(self, cmd: list[str], timeout: float) -> str:
        self.calls.append((cmd, timeout))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def _node(runner: Any, srun: Srun | None, root: Path, **kwargs: Any) -> dict[str, Any]:
    return contract.gather_node_detail(
        "node0001",
        runner=runner,
        timed_runner=srun,
        data_dir=root,
        user="alice",
        now=lambda: _moment(),
        **kwargs,
    )


def test_a_hidden_node_with_an_own_job_takes_its_profile_from_the_live_probe(
    tmp_path: Path,
) -> None:
    runner = HiddenRunner(SHAPE, own_jobs=[JOB])
    srun = Srun(PROBE_CAPTURE.read_text())

    data = _node(runner, srun, tmp_path)

    assert data["available"] is True
    assert data["node_facts"] == "hidden"
    assert data["state"] == "allocated"
    assert data["job"] == {"id": "1000001", "name": "crab_osu", "user": "alice"}
    assert data["sources"] == {"profile": "probe-live", "probe": "probe-live"}
    assert data["profile"] == {
        "cpus": 160,
        "memory_mb": 527937120 // 1024,
        "gres": None,
        "gpus": 4,
        "gpu_type": "h100",
        "features": [],
        "partitions": [],
    }
    assert len(data["probe"]["gpus"]) == 4 and len(data["probe"]["nics"]) == 6
    assert data["probed_at"] == FIXED_NOW
    assert data["notes"][0] == (
        "This cluster hides node details from users: these facts come from the probe in your job."
    )
    assert len(srun.calls) == 1
    assert (tmp_path / "probes" / "node0001.json").is_file()


def test_a_hidden_node_without_a_job_or_a_cache_says_what_is_missing(tmp_path: Path) -> None:
    srun = Srun(AssertionError("srun must not run"))

    data = _node(HiddenRunner(SHAPE), srun, tmp_path)

    assert data["available"] is False
    assert data["node_facts"] == "hidden"
    assert data["notes"] == [
        "This cluster hides node details from users, and you have no running job on node0001 "
        "to probe it."
    ]
    assert srun.calls == []


def test_a_hidden_node_without_a_job_answers_from_the_cached_probe(tmp_path: Path) -> None:
    probe = json.loads(PROBE_CAPTURE.read_text())
    save_probe(tmp_path, "node0001", probe, "2026-02-27T09:15:00Z", None)
    srun = Srun(AssertionError("srun must not run"))

    data = _node(HiddenRunner(SHAPE), srun, tmp_path)

    assert data["available"] is True and data["node_facts"] == "hidden"
    assert data["state"] is None and data["job"] is None
    assert data["sources"] == {"profile": "probe-cache-host", "probe": "probe-cache-host"}
    assert data["profile"]["gpus"] == 4 and data["probed_at"] == "2026-02-27T09:15:00Z"
    assert any("cached probe" in note for note in data["notes"])


def test_a_failed_live_probe_with_no_cache_leaves_the_node_unavailable(tmp_path: Path) -> None:
    runner = HiddenRunner(SHAPE, own_jobs=[JOB])
    srun = Srun(subprocess.TimeoutExpired("srun", 60))

    data = _node(runner, srun, tmp_path)

    assert data["available"] is False and data["node_facts"] == "hidden"
    assert any("did not answer" in note for note in data["notes"])


def test_the_hidden_node_probe_without_cpu_or_gpu_facts_leaves_them_unknown(
    tmp_path: Path,
) -> None:
    probe = json.loads(PROBE_CAPTURE.read_text())
    for key in ("cpu", "memory", "gpu_info"):
        del probe["node"][key]
    runner = HiddenRunner(SHAPE, own_jobs=[JOB])

    data = _node(runner, Srun(json.dumps(probe)), tmp_path)

    assert data["profile"]["cpus"] is None and data["profile"]["memory_mb"] is None
    assert data["profile"]["gpus"] == 4 and data["profile"]["gpu_type"] is None


def test_the_profile_key_of_a_hidden_node_is_none() -> None:
    assert contract.node_profile_key("node0001", HiddenRunner(SHAPE)) is None


# -- the layout pick ---------------------------------------------------------------------------


def test_the_pick_says_it_cannot_pick_nodes_before_the_run() -> None:
    layout = {"groups": {"A": {"nodes": 2, "switch": "s1"}}}
    scheduler = _scheduler(HiddenRunner(SHAPE))

    pick = pick_layout_nodes(scheduler, slurm_settings(), {"numnodes": 2, "layout": layout})

    assert pick.met is False
    assert pick.unavailable == (
        "This cluster hides node details from users (Slurm PrivateData=nodes), so CRAB "
        "cannot pick nodes before the run."
    )
    assert pick.reasons == [pick.unavailable]


# -- the transport fix -------------------------------------------------------------------------


def test_connect_ssh_passes_a_username_only_when_the_profile_has_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pytest.importorskip("asyncssh")
    pytest.importorskip("fastapi", reason="web extra not installed")
    import asyncssh

    from crab.web.connections import transport
    from crab.web.store.profiles import Profile

    seen: list[dict[str, Any]] = []

    async def fake_connect(**opts: Any) -> Any:
        seen.append(opts)
        return object()

    monkeypatch.setattr(asyncssh, "connect", fake_connect)
    monkeypatch.setattr(transport, "SSHTransport", lambda conn: ("transport", conn))
    monkeypatch.setenv("SSH_AUTH_SOCK", "/nonexistent-agent")

    asyncio.run(
        transport.connect_ssh(
            Profile(name="a", host="login.example.org", auth="agent", hostkey_policy="insecure")
        )
    )
    asyncio.run(
        transport.connect_ssh(
            Profile(
                name="b",
                host="login.example.org",
                user="alice",
                auth="agent",
                hostkey_policy="insecure",
            )
        )
    )

    assert "username" not in seen[0]
    assert seen[1]["username"] == "alice"


# -- the real captures -------------------------------------------------------------------------


def test_the_nvidia_topology_capture_parses_with_its_ansi_codes_ignored() -> None:
    text = TOPO_CAPTURE.read_text()
    assert "\x1b[4m" in text  # the header line is underlined, as the tool prints it

    parsed = parse_topo_matrix(text)

    assert parsed is not None
    assert parsed["gpus"] == ["GPU0", "GPU1", "GPU2", "GPU3"]
    assert parsed["nics"] == ["NIC0", "NIC1", "NIC2", "NIC3", "NIC4", "NIC5"]
    matrix = parsed["matrix"]
    for gpu in parsed["gpus"]:
        for other in parsed["gpus"]:
            if other != gpu:
                assert matrix[gpu][other] == "NV6"
    own_nic = {"GPU0": "NIC0", "GPU1": "NIC1", "GPU2": "NIC4", "GPU3": "NIC5"}
    for gpu, nic in own_nic.items():
        assert matrix[gpu][nic] == "PXB"
    assert matrix["NIC2"]["NIC3"] == "PIX" and matrix["NIC3"]["NIC2"] == "PIX"
    assert parsed["nic_names"]["NIC2"] == "mlx5_2"
    assert parsed["numa_affinity"] == {"GPU0": "0", "GPU1": "1", "GPU2": "2", "GPU3": "3"}
    assert parsed["cpu_affinity"]["GPU0"] == "0-19,80-99"


def test_the_probe_capture_goes_through_the_node_detail_as_a_live_probe(tmp_path: Path) -> None:
    capture = json.loads(PROBE_CAPTURE.read_text())
    assert capture["node"]["cpu"]["sockets"] == 2
    assert capture["node"]["cpu"]["cores_per_socket"] == 40
    assert len(capture["node"]["gpus"]) == 4 and len(capture["node"]["nics"]) == 6

    data = _node(HiddenRunner(SHAPE, own_jobs=[JOB]), Srun(PROBE_CAPTURE.read_text()), tmp_path)

    assert data["probe"] == capture["node"]
    assert data["notes"][1:] == [f"The probe warned: {capture['warnings'][0]}"]


def test_the_traffic_capture_fits_the_traffic_model() -> None:
    pytest.importorskip("fastapi", reason="web extra not installed")
    from crab.web.models.traffic import TrafficAnswer

    answer = TrafficAnswer.model_validate(json.loads(TRAFFIC_CAPTURE.read_text()))

    assert answer.measured is True and answer.interval_s == 2.0
    host = answer.hosts["node0001"]
    assert host.job == "1000001"
    kinds = [(nic.name, nic.kind, nic.link_layer) for nic in host.nics]
    assert kinds[0] == ("mlx5_0:1", "infiniband", "InfiniBand")
    assert kinds[2] == ("mlx5_2:1", "infiniband", "Ethernet")
    assert kinds[-1] == ("enp1s0", "ethernet", "Ethernet")
    assert host.nics[-1].xmit_wait_per_s is None and host.nics[0].xmit_wait_per_s == 0.0


# -- the backend models ------------------------------------------------------------------------


def test_the_backend_models_keep_the_hidden_fields() -> None:
    pytest.importorskip("fastapi", reason="web extra not installed")
    from crab.web.models.fabric import FabricAnswer, FabricStateAnswer, NodeDetailAnswer

    fabric = contract.gather_fabric(runner=HiddenRunner(SHAPE))
    answer = FabricAnswer.model_validate({**fabric, "cached_at": FIXED_NOW, "from_cache": False})
    assert answer.node_facts == "hidden" and answer.fabric is not None
    assert answer.fabric.profiles[0].source == "unknown"

    state = contract.gather_fabric(
        runner=HiddenRunner(SHAPE, own_jobs=[JOB]), state=True, user="alice"
    )
    parsed = FabricStateAnswer.model_validate(state)
    assert parsed.partial is True and parsed.node_facts == "hidden"
    assert parsed.states == {"allocated": "node[0001-0002]"}

    visible = FabricStateAnswer.model_validate(
        {"schema": 2, "fabric_version": 1, "states": {"idle": "node1"}, "taken_at": FIXED_NOW}
    )
    assert visible.partial is False and visible.node_facts is None

    node = contract.gather_node_detail(
        "node0001",
        runner=HiddenRunner(SHAPE),
        data_dir=Path("/nonexistent-probe-cache"),
        user="alice",
    )
    assert NodeDetailAnswer.model_validate(node).node_facts == "hidden"
