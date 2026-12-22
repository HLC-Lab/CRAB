// The nodes the wiring diagram is checked and photographed on: the committed node answers, plus
// hand-made ones for the shapes they do not cover. Names are made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { NodeDetailAnswer } from "@/api/types";

export function read(name: string): NodeDetailAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

export function answer(
  topology: Record<string, unknown> | null,
  profile: Record<string, unknown> = {},
): NodeDetailAnswer {
  return {
    schema: 2,
    node_detail_version: 1,
    host: "node0001",
    available: true,
    profile: { cpus: 64, memory_mb: 262144, gpus: 0, gpu_type: null, ...profile },
    topology,
    probe: null,
    sources: { profile: "slurm", probe: topology === null ? null : "documented" },
  } as unknown as NodeDetailAnswer;
}

const cpu = {
  model: "AMD EPYC 7543",
  sockets: 2,
  cores_per_socket: 32,
  threads_per_core: 1,
  socket_cpulists: { "0": "0-31", "1": "32-63" },
};
const two = { numa: { "0": "0-31", "1": "32-63" }, physical: { "0": "0-31", "1": "32-63" }, cpu };
const ib = (dev: string, numa: number | null, more: Record<string, unknown> = {}) => ({
  dev,
  numa,
  rate_mbps: 200000,
  link_layer: "InfiniBand",
  ...more,
});

/** A dual-port card on one socket, an Ethernet card on the other, no GPUs, a disk on neither. */
export const dualPort = () =>
  answer({
    ...two,
    gpus: [],
    nics: [
      ib("mlx5_0:1", 0),
      ib("mlx5_0:2", 0),
      { dev: "eno1:1", numa: 1, rate_mbps: 25000, link_layer: "Ethernet" },
    ],
    disks: [{ name: "nvme0n1", size_gb: 960 }],
  });

/** A card with no switch to a GPU, a down port, a GPU nobody placed. */
export const loose = () =>
  answer({
    ...two,
    gpus: [{ numa: 0 }, { numa: null }],
    gpu_info: [
      { name: "NVIDIA A100", memory_mib: 40960 },
      { name: "NVIDIA A100", memory_mib: 40960 },
    ],
    nics: [ib("mlx5_0:1", 0, { state: "1: DOWN" }), ib("mlx5_1:1", 1), ib("mlx5_2:1", null)],
    disks: [{ name: "sda", size_gb: 480, numa: 1 }],
  });

/** A node the preset knows by Slurm's numbers only: GPUs, no wiring. */
export const slurmOnly = (gpus: number, cpus: number) =>
  answer(null, { cpus, gpus, gpu_type: gpus > 0 ? "quadro_rtx_6000" : null });

export const CASES: [string, NodeDetailAnswer, number | null][] = [
  ["documented GPU node", read("node-documented.json"), null],
  ["documented CPU node, shared card", read("node-documented-cpu.json"), 2],
  ["NVSwitch node", read("node-nvswitch.json"), null],
  ["probed GPU node", read("node-live.json"), null],
  ["probed CPU node", read("node-cpu.json"), null],
  ["hidden node", read("node-hidden.json"), null],
  ["dual-port card", dualPort(), null],
  ["down port and unplaced parts", loose(), null],
  ["lab4 node", slurmOnly(0, 32), null],
  ["dept31 GPU node", slurmOnly(2, 64), null],
];
