"""`crab probe`: describe this node's GPUs and NICs as a preset `topology` block (ADR-043).

The block is built from Linux sysfs alone. A live read (no `--sysfs`, no `--node-file`) also counts
the GPUs `nvidia-smi` sees, only to warn, and adds the GPU models, memory, link matrix and NVLink
speeds to the `--json` node (`gpu_info`, `gpu_links`, `nvlink`; the block does not use them). Run it on a compute node inside an allocation (a login
node has other hardware), review what it prints and paste the block into a preset override.
`--json` also prints the raw node data, which `--node-file` reads back to rebuild the block
elsewhere.

`--missing` and `--submit` are about the whole cluster instead (`crab.cli.probe_kinds`), and run
on a login node.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from crab.cli import contract, probe_kinds
from crab.core.allocation import node_detail
from crab.core.execution.node_check import (
    NVIDIA_SMI_TIMEOUT_S,
    Used,
    allowed_cores,
    check_node,
    visible_gpu_count,
)
from crab.core.execution.probe_gpu_links import (
    parse_gpu_query,
    parse_nvlink_status,
    parse_topo_matrix,
)
from crab.core.execution.probe_sysfs import DEFAULT_CPUINFO, DEFAULT_SYSFS, collect_node
from crab.core.execution.probe_topology import build_topology
from crab.core.execution.topology import Topology, parse_topology


def _load_node(path: str) -> dict[str, Any]:
    """The node dict from a file saved with `crab probe --json` (or a bare node dict)."""
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError) as error:
        raise ValueError(f"cannot read {path}: {error}") from error
    node = data.get("node", data) if isinstance(data, dict) else None
    if not isinstance(node, dict) or not {"gpus", "nics", "numa_cpulists"} <= set(node):
        raise ValueError(f"{path}: not a node saved by `crab probe --json`")
    return node


def _human(result: dict[str, Any]) -> None:
    node, block = result["node"], result["topology"]
    print(f"Node {node['hostname']}")
    print(f"GPUs ({len(block['gpus'])}):")
    for index, gpu in enumerate(block["gpus"]):
        print(
            f"  {index}  {block['gpu_vendor']}  numa {gpu.get('numa', '?')}  {gpu.get('pci', '?')}"
        )
    print(f"NIC ports ({len(block['nics'])}):")
    for nic in block["nics"]:
        near = f"gpu {nic['near_gpu']} {nic['dist']}" if "near_gpu" in nic else "no GPU distance"
        rate = f"{nic['rate_mbps'] // 1000} Gb/s" if "rate_mbps" in nic else "rate ?"
        print(
            f"  {nic['dev']:<12} numa {nic.get('numa', '?')}  card {nic.get('card', '?'):<6} {rate:<9} {near}"
        )
    for warning in result["warnings"]:
        print(f"warning: {warning}")
    print("\ntopology block (review it, then put it in a preset):")
    print(json.dumps(block, indent=2))


def _live_warnings(
    host: str, environ: Mapping[str, str], gpus_in_block: int, vendor: str, visible: int | None
) -> list[str]:
    """Doubts that only a live read can raise: a login node, and `nvidia-smi` seeing other GPUs than sysfs.

    `SLURMD_NODENAME` is set by slurmd for the tasks it starts, to the short hostname. It is a doubt,
    not a verdict: probing over ssh into an allocated node, or outside Slurm, also leaves it unset.
    """
    warnings: list[str] = []
    named = environ.get("SLURMD_NODENAME", "")
    if not named or named.split(".")[0] != host.split(".")[0]:
        warnings.append(
            f"no Slurm task seen on {host} (SLURMD_NODENAME is not set to this host): on a login node "
            "this describes the login node, not a compute node; run it inside an allocation, "
            "for example with srun"
        )
    if vendor == "nvidia" and visible is not None and visible != gpus_in_block:
        if visible < gpus_in_block:
            warnings.append(
                f"{visible} of the {gpus_in_block} GPUs sysfs lists are visible to this process "
                "(a Slurm job sees only the GPUs it was given): probe on a whole-node allocation "
                "to get every GPU"
            )
        else:
            warnings.append(
                f"nvidia-smi sees {visible} GPUs but sysfs listed {gpus_in_block}: "
                "the block is missing some"
            )
    return warnings


def _run_nvidia_smi(arguments: list[str]) -> str | None:
    """Stdout of `nvidia-smi <arguments>`; None without the tool or on a failing exit.

    Raises `subprocess.TimeoutExpired` when it does not answer in time. AMD (`rocm-smi --showtopo`)
    would be read here too; it is not yet.
    """
    exe = shutil.which("nvidia-smi")
    if exe is None:
        return None
    try:
        done = subprocess.run(
            [exe, *arguments],
            capture_output=True,
            text=True,
            timeout=NVIDIA_SMI_TIMEOUT_S,
            check=False,
        )
    except OSError:
        return None
    return done.stdout if done.returncode == 0 else None


def _add_gpu_details(node: dict[str, Any]) -> list[str]:
    """Add `gpu_info`, `gpu_links` and `nvlink` to a live node from `nvidia-smi`; return the warnings.

    Each key stays out when the tool is missing or its text does not parse. A timeout leaves them out
    and gives one warning.
    """
    query = "--query-gpu=index,name,memory.total,pci.bus_id"
    try:
        listing = _run_nvidia_smi([query, "--format=csv,noheader,nounits"])
        matrix = _run_nvidia_smi(["topo", "-m"])
        status = _run_nvidia_smi(["nvlink", "-s"])
    except subprocess.TimeoutExpired:
        return [
            f"nvidia-smi gave no answer in {NVIDIA_SMI_TIMEOUT_S} s: the GPU models, memory and "
            "links are left out of the node data"
        ]
    gpu_info = parse_gpu_query(listing) if listing else []
    gpu_links = parse_topo_matrix(matrix) if matrix else None
    if gpu_info:
        node["gpu_info"] = gpu_info
    if gpu_links:
        node["gpu_links"] = gpu_links
    nvlink = parse_nvlink_status(status) if status else []
    if nvlink:
        node["nvlink"] = nvlink
    return []


def _read_node(args: argparse.Namespace) -> dict[str, Any]:
    if args.node_file:
        return _load_node(args.node_file)
    if not Path(args.sysfs).is_dir():
        raise ValueError(f"no sysfs at {args.sysfs}: crab probe reads Linux sysfs")
    # The CPU model is the running machine's: a copy of another node's sysfs must not take it.
    cpuinfo = DEFAULT_CPUINFO if args.sysfs == DEFAULT_SYSFS else None
    return collect_node(Path(args.sysfs), cpuinfo=cpuinfo)


def _expected_topology(args: argparse.Namespace) -> Topology:
    """The topology to check against: a preset's, or a block (or `--json` document) from a file."""
    if args.topology_file:
        try:
            data = json.loads(Path(args.topology_file).read_text())
        except (OSError, ValueError) as error:
            raise ValueError(f"cannot read {args.topology_file}: {error}") from error
        block = data.get("topology", data) if isinstance(data, dict) else data
        return parse_topology(block, f"file {args.topology_file}")
    if not args.preset:
        raise ValueError("--check needs a preset (-p) or a topology file (--topology-file)")
    from crab import paths
    from crab.cli.presets import load_all_presets

    presets = load_all_presets(Path(paths.crab_home()))
    if args.preset not in presets:
        raise ValueError(f"no preset {args.preset!r}; try one of: {', '.join(sorted(presets))}")
    body = presets[args.preset]
    if "topology" not in body:
        raise ValueError(
            f"preset {args.preset!r} has no topology (crab probe prints one for a node)"
        )
    return parse_topology(body["topology"], f"preset {args.preset!r}")


def _check(args: argparse.Namespace) -> None:
    """`--check`: does this node match the topology? Exits 1 and names each thing that does not."""
    try:
        topology = _expected_topology(args)
        node = _read_node(args)
    except ValueError as error:
        print(f"crab: {error}", file=sys.stderr)
        sys.exit(1)
    live = not args.node_file
    used = Used(frozenset(n.dev for n in topology.nics), bool(topology.gpus), frozenset())
    visible = visible_gpu_count() if live and topology.gpus else None
    problems = check_node(node, topology, used, visible, allowed_cores() if live else None)

    def human(result: dict[str, Any]) -> None:
        if result["ok"]:
            print(
                f"ok: this node matches the topology ({len(topology.nics)} NIC ports, {len(topology.gpus)} GPUs)"
            )
        for problem in result["problems"]:
            print(f"problem: {problem}")

    contract.emit({"ok": not problems, "problems": problems}, args.json, human)
    if problems:
        sys.exit(1)


def _save(node: dict[str, Any], result: dict[str, Any]) -> None:
    """`--save`: keep the answer in the probe cache the dashboard's node detail reads.

    The file is `<data root>/probes/<short host name>.json`. The hardware profile key (one `sinfo`
    call) lets the node detail use this probe for other nodes of the same hardware; without
    `sinfo` the key is left out. A failed write is reported on stderr and does not fail the probe;
    a host name that is not a plain name (it would name a file outside the cache) exits 1.
    """
    host = node_detail.short_name(node["hostname"])
    moment = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        path = node_detail.save_probe(
            contract.data_root(), host, result, moment, contract.node_profile_key(host)
        )
    except ValueError as error:
        print(f"crab: could not save the probe: {error}", file=sys.stderr)
        sys.exit(1)
    except OSError as error:
        print(f"crab: could not save the probe: {error}", file=sys.stderr)
        return
    print(f"crab: saved the probe to {path}", file=sys.stderr)


def _cluster_usage_error(args: argparse.Namespace) -> str | None:
    """Why the `--missing` / `--submit` flags do not go together, or None."""
    submit = getattr(args, "submit", False)
    cluster = submit or getattr(args, "missing", False)
    if not submit and (getattr(args, "kind", None) or getattr(args, "dry_run", False)):
        return "--kind and --dry-run need --submit"
    if cluster and (args.check or args.node_file or args.save or args.sysfs != DEFAULT_SYSFS):
        return "--missing and --submit cannot be used with --check, --save, --node-file or --sysfs"
    if submit and not args.preset:
        return "--submit needs a preset (-p): its account and partition rules"
    return None


def _cluster(args: argparse.Namespace) -> None:
    """`--missing` and `--submit`; exits 1 on an error answer."""
    if args.submit:
        answer = probe_kinds.submit_probes(args.preset, args.kind, args.dry_run)
        human = probe_kinds.submit_human
    else:
        answer = probe_kinds.gather_probe_kinds(preset=args.preset)
        human = probe_kinds.missing_human
    contract.emit(answer, args.json, human)
    if "error" in answer:
        sys.exit(1)


def handle_probe(args: argparse.Namespace) -> None:
    usage = _cluster_usage_error(args)
    if usage:
        print(f"crab: {usage}", file=sys.stderr)
        sys.exit(2)
    if getattr(args, "missing", False) or getattr(args, "submit", False):
        _cluster(args)
        return
    if getattr(args, "save", False) and (args.check or args.node_file):
        print(
            "crab: --save keeps a live probe of this node: it cannot be used with --check "
            "or --node-file",
            file=sys.stderr,
        )
        sys.exit(2)
    if args.check:
        _check(args)
        return
    try:
        node = _read_node(args)
        block, warnings = build_topology(node, datetime.date.today().isoformat())
    except ValueError as error:
        print(f"crab: {error}", file=sys.stderr)
        sys.exit(1)
    if not args.node_file and args.sysfs == DEFAULT_SYSFS:
        visible = visible_gpu_count() if block["gpu_vendor"] == "nvidia" else None
        if block["gpu_vendor"] == "nvidia":
            warnings += _add_gpu_details(node)
        warnings += _live_warnings(
            node["hostname"], os.environ, len(block["gpus"]), block["gpu_vendor"], visible
        )
    result = {"node": node, "topology": block, "warnings": warnings}
    if getattr(args, "save", False):
        _save(node, result)
    contract.emit(result, args.json, _human)


def register(subparsers: Any) -> None:
    parser = subparsers.add_parser(
        "probe", help="Describe this node's GPUs and NICs as a preset topology block"
    )
    parser.add_argument(
        "--sysfs", default=DEFAULT_SYSFS, help=f"sysfs root to read (default {DEFAULT_SYSFS})."
    )
    parser.add_argument(
        "--node-file",
        help="Rebuild the block from a file saved with `crab probe --json` instead of reading sysfs.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check this node against a topology instead of describing it; exit 1 on any mismatch.",
    )
    parser.add_argument(
        "-p",
        "--preset",
        help=(
            "With --check: the preset whose topology to check against. With --missing and "
            "--submit: the preset whose account and partition rules apply."
        ),
    )
    cluster = parser.add_mutually_exclusive_group()
    cluster.add_argument(
        "--missing",
        action="store_true",
        help="List the cluster's hardware kinds and which of them have a saved measurement.",
    )
    cluster.add_argument(
        "--submit",
        action="store_true",
        help=(
            "Submit one job (1 node, 2 minutes) per hardware kind without a measurement; each "
            "runs `crab probe --save`. Needs -p."
        ),
    )
    parser.add_argument(
        "--kind",
        action="append",
        metavar="ID",
        help="With --submit: measure this kind (an id from --missing); may be repeated.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="With --submit: print the job scripts and the node minutes, submit nothing.",
    )
    parser.add_argument(
        "--topology-file",
        help="With --check: a topology block, or a `crab probe --json` file, to check against.",
    )
    parser.add_argument(
        "--save",
        action="store_true",
        help=(
            "Also keep the answer in the probe cache (<data>/probes/<host>.json), where the "
            "dashboard's node detail finds it. Only for a live probe of this node: not with "
            "--check, and not with --node-file (it would file another node's data under this "
            "host name)."
        ),
    )
    parser.add_argument(
        "--json", action="store_true", help="Emit machine-readable JSON instead of text."
    )
    parser.set_defaults(func=handle_probe)
