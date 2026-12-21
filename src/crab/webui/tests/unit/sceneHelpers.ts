/**
 * Fabrics and checks for the scene specs (not a spec itself: vitest only collects `*.spec.ts`).
 *
 * `physical7k` and `lab4` are committed fixtures. `dept16` and `dept64` are small department
 * clusters built here: one leaf of 16 nodes with two GPU types, and four leaves of 16 nodes under one
 * top switch. The 50k fabric is the `huge50k` shape of `scaleHelpers.ts`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  CABLE_LEAF_CORE,
  CABLE_LEAF_SPINE,
  CABLE_SPINE_CORE,
  buildScene,
  type Scene,
} from "@/lib/fabricSceneModel";

export function fixtureFabric(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

/** A department cluster: `leavesN` leaves of `nodesPerLeaf` nodes; with more than one leaf, one top switch. */
export function deptFabric(nodesPerLeaf: number, leavesN: number): Fabric {
  const total = nodesPerLeaf * leavesN;
  const pad = (i: number) => String(i + 1).padStart(2, "0");
  const span = (a: number, b: number) => `gpu[${pad(a)}-${pad(b)}]`;
  const groups: Fabric["groups"] = [];
  for (let l = 0; l < leavesN; l++) {
    groups.push({
      id: `sw${l + 1}`,
      level: 0,
      parent: leavesN > 1 ? "top" : null,
      hosts: span(l * nodesPerLeaf, (l + 1) * nodesPerLeaf - 1),
      count: nodesPerLeaf,
      physical: 0,
    } as Fabric["groups"][number]);
  }
  const kinds: Array<Record<string, unknown>> = [
    {
      name: "department leaf",
      level: 0,
      switches: 1,
      up_links: { count: leavesN > 1 ? 4 : 0, gbps: 100 },
      node_links: { count: 1, gbps: 100 },
    },
  ];
  if (leavesN > 1) {
    groups.push({
      id: "top",
      level: 1,
      parent: null,
      hosts: span(0, total - 1),
      count: total,
      physical: 1,
    } as Fabric["groups"][number]);
    kinds.push({ name: "top", level: 1, switches: 1, model: "switch" });
  }
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "tree",
    levels: [{ index: 0, name: "leaf" }],
    groups,
    profiles: [],
    hosts: span(0, total - 1),
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    physical: { source: "synthetic", kinds },
    hash: `dept${total}`,
  } as unknown as Fabric;
}

export const dept16 = () => deptFabric(16, 1);
export const dept64 = () => deptFabric(16, 4);

export function sceneOf(fabric: Fabric): Scene {
  return buildScene(fabric, buildFabricIndex(fabric));
}

/** The invariants every scene keeps, whatever the topology. */
export function expectSceneInvariants(scene: Scene): void {
  const { switches: sw, cables, nodeCables, nodes } = scene;
  const upSeen = new Set<number>();
  const dnSeen = new Set<number>();
  const upCount = new Int32Array(sw.n);
  const dnCount = new Int32Array(sw.n);
  let badSlots = 0;
  let badEnds = 0;
  let notDerived = 0;
  for (let c = 0; c < cables.n; c++) {
    const a = cables.a[c];
    const b = cables.b[c];
    if (a < 0 || b < 0 || a >= sw.n || b >= sw.n || sw.tier[a] >= sw.tier[b]) badEnds += 1;
    if (cables.slotA[c] < 0 || cables.slotA[c] >= sw.up[a]) badSlots += 1;
    if (cables.slotB[c] < 0 || cables.slotB[c] >= sw.dn[b]) badSlots += 1;
    upSeen.add(a * 1_000_003 + cables.slotA[c]);
    dnSeen.add(b * 1_000_003 + cables.slotB[c]);
    upCount[a] += 1;
    dnCount[b] += 1;
    const kind = cables.kind[c];
    if (
      (kind === CABLE_LEAF_SPINE || kind === CABLE_SPINE_CORE || kind === CABLE_LEAF_CORE) &&
      cables.derived[c] !== 1
    ) {
      notDerived += 1;
    }
  }
  expect(badEnds).toBe(0);
  expect(badSlots).toBe(0);
  expect(notDerived).toBe(0);
  // No port carries two cables.
  expect(upSeen.size).toBe(cables.n);
  expect(dnSeen.size).toBe(cables.n);
  // Cables per switch stay within the port counts, and fill them.
  let badPorts = 0;
  for (let s = 0; s < sw.n; s++) {
    if (upCount[s] !== sw.up[s]) badPorts += 1;
    if (sw.tier[s] !== 0 && dnCount[s] !== sw.dn[s]) badPorts += 1;
  }
  expect(badPorts).toBe(0);
  // A node cable starts on a down port of its leaf switch and ends on a tile (counted, not asserted
  // per cable: 50 000 expect calls are slow).
  const nodeSlots = new Set<number>();
  let badNodeCables = 0;
  for (let c = 0; c < nodeCables.n; c++) {
    const s = nodeCables.sw[c];
    const node = nodeCables.node[c];
    if (sw.tier[s] !== 0) badNodeCables += 1;
    if (node < 0 || node >= nodes.n) badNodeCables += 1;
    if (nodeCables.slot[c] < 0 || nodeCables.slot[c] >= sw.dn[s]) badNodeCables += 1;
    if (scene.leaves[nodes.leaf[node]].switchId !== s) badNodeCables += 1;
    nodeSlots.add(s * 1_000_003 + nodeCables.slot[c]);
  }
  expect(badNodeCables).toBe(0);
  expect(nodeSlots.size).toBe(nodeCables.n);
  expect(scene.unwiredCores).toEqual([]);
}
