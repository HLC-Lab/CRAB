/**
 * A documented (`fabric_physical`) machine of any size for the frame budgets of the map: islands of
 * leaves of nodes under one core of five switch groups, shaped like the answer of `crab fabric --json`.
 * No 20 000-node JSON is committed. Not a spec: vitest only collects `*.spec.ts`.
 */
import type { Fabric } from "@/api/types";
import { span } from "./scaleHelpers";

export interface SynthShape {
  islands: number;
  leavesPerIsland: number;
  nodesPerLeaf: number;
}

/** 16 islands of 25 leaves of 50 nodes: 20 000 nodes. */
export const SYNTH_20K: SynthShape = { islands: 16, leavesPerIsland: 25, nodesPerLeaf: 50 };

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export function synthPhysicalFabric(shape: SynthShape = SYNTH_20K): Fabric {
  const { islands, leavesPerIsland, nodesPerLeaf } = shape;
  const perIsland = leavesPerIsland * nodesPerLeaf;
  const total = islands * perIsland;
  const groups: Fabric["groups"] = [];
  for (let i = 0; i < islands; i++) {
    for (let l = 0; l < leavesPerIsland; l++) {
      const first = i * perIsland + l * nodesPerLeaf;
      groups.push({
        id: `sw${pad(i * leavesPerIsland + l + 1, 4)}`,
        level: 0,
        parent: `isl${pad(i + 1, 2)}`,
        hosts: span(first, first + nodesPerLeaf - 1),
        count: nodesPerLeaf,
        physical: 0,
      } as Fabric["groups"][number]);
    }
  }
  for (let i = 0; i < islands; i++) {
    groups.push({
      id: `isl${pad(i + 1, 2)}`,
      level: 1,
      parent: "core",
      hosts: span(i * perIsland, (i + 1) * perIsland - 1),
      count: perIsland,
      physical: 1,
    } as Fabric["groups"][number]);
  }
  groups.push({
    id: "core",
    level: 2,
    parent: null,
    hosts: span(0, total - 1),
    count: total,
    physical: 2,
  } as Fabric["groups"][number]);
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "tree",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "level1" },
      { index: 2, name: "level2" },
    ],
    groups,
    profiles: [
      {
        id: "p0",
        hosts: span(0, total - 1),
        cpus: 32,
        memory_mb: 512000,
        gpus: 0,
        gpu_type: "",
        features: [],
        partitions: ["main"],
        source: "sinfo",
      },
    ],
    hosts: span(0, total - 1),
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    physical: {
      source: "synthetic",
      kinds: [
        {
          name: "leaf",
          level: 0,
          switches: 1,
          node_links: { count: 1, gbps: 200 },
          up_links: { count: 18, gbps: 400 },
        },
        {
          name: "island",
          level: 1,
          switches: 18,
          up_links: { count: 360, gbps: 400 },
          contention: "3:2",
        },
        { name: "core", level: 2, switches: 45, switch_groups: 5 },
      ],
    },
    hash: `synth${total}`,
  } as Fabric;
}
