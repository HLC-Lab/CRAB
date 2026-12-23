/** What a hover, a selection or a job lights, one byte a thing. */
import { describe, expect, it } from "vitest";
import { createLit, litOf, markChosen } from "@/lib/stage/lit";
import type { StageTarget } from "@/lib/stage/pick";
import { CHOSEN, KEPT, PATH, REST, SELF, type Lit } from "@/lib/stage/types";
import { CABLE_LEAF_SPINE, CABLE_SPINE_CORE } from "@/lib/fabricSceneModel";
import { bestOf } from "./scaleHelpers";
import { physical } from "./stageHelpers";

const { scene, layout } = physical();
const lit: Lit = createLit(scene);
const run = (what: StageTarget | number[] | null) => litOf(scene, layout, what, lit);

const count = (a: Uint8Array, value: number) => a.reduce((s, v) => s + (v === value ? 1 : 0), 0);
const hostsOfLeaf = (li: number) => {
  const l = scene.leaves[li];
  return Array.from(scene.nodes.host.slice(l.nodeStart, l.nodeEnd));
};
const litCables = (kind: number) => {
  let n = 0;
  for (let c = 0; c < scene.cables.n; c++) if (lit.cable[c] && scene.cables.kind[c] === kind) n++;
  return n;
};

describe("one thing under the pointer", () => {
  it("lights nothing for nothing", () => {
    expect(run(null).any).toBe(false);
    expect(count(lit.node, REST)).toBe(scene.nodes.n);
  });

  it("lights an island by its frame and core cables, and keeps the rest of it as at rest", () => {
    const island = scene.islands[0];
    run({ kind: "group", group: island.group });
    expect(lit.any).toBe(true);
    expect(lit.island[0]).toBe(SELF);
    expect(count(lit.island, SELF)).toBe(1);
    for (const s of island.spines) expect(lit.sw[s]).toBe(KEPT);
    expect(count(lit.node, KEPT)).toBe(2160);
    expect(count(lit.drop, KEPT)).toBe(2160);
    // 30 leaves x 18 uplinks stay as at rest; 18 spines x 20 core links light.
    const shine = (kind: number) =>
      lit.cable.filter((v, c) => v === PATH && scene.cables.kind[c] === kind).length;
    expect(shine(CABLE_LEAF_SPINE)).toBe(0);
    expect(shine(CABLE_SPINE_CORE)).toBe(360);
    // No core frame or switch turns the accent colour.
    expect(count(lit.core, KEPT)).toBe(5);
    expect(count(lit.sw, PATH)).toBe(0);
    expect(count(lit.sw, SELF)).toBe(0);
  });

  it("lights a leaf up to its spines and no further", () => {
    run({ kind: "leaf", group: scene.leaves[0].group });
    expect(count(lit.node, SELF)).toBe(72);
    expect(lit.sw[scene.leaves[0].switchId]).toBe(SELF);
    expect(litCables(CABLE_LEAF_SPINE)).toBe(18);
    expect(litCables(CABLE_SPINE_CORE)).toBe(0);
    for (const s of scene.islands[0].spines) expect(lit.sw[s]).toBe(PATH);
  });

  it("lights a node's drop, switch and uplinks", () => {
    run({ kind: "node", node: scene.nodes.host[5] });
    expect(count(lit.node, SELF)).toBe(1);
    expect(count(lit.drop, PATH)).toBe(1);
    expect(lit.sw[scene.leaves[0].switchId]).toBe(PATH);
    expect(litCables(CABLE_LEAF_SPINE)).toBe(18);
    expect(litCables(CABLE_SPINE_CORE)).toBe(0);
  });

  it("lights a lone leaf to the core", () => {
    const lone = scene.leaves[scene.leaves.length - 1];
    run({ kind: "leaf", group: lone.group });
    expect(count(lit.core, PATH)).toBe(5);
    expect(count(lit.sw, PATH)).toBe(5);
  });

  it("lights a spine's cables both ways", () => {
    const s = scene.islands[0].spines[0];
    run({ kind: "switch", sw: s });
    expect(lit.sw[s]).toBe(SELF);
    expect(litCables(CABLE_LEAF_SPINE)).toBe(30);
    expect(litCables(CABLE_SPINE_CORE)).toBe(20);
    expect(lit.island[0]).toBe(PATH);
  });

  it("lights a core switch's cables, spines and islands", () => {
    const s = scene.coreIds[0];
    run({ kind: "switch", sw: s });
    expect(lit.sw[s]).toBe(SELF);
    expect(lit.core[0]).toBe(PATH);
    let cables = 0;
    for (let c = 0; c < scene.cables.n; c++) if (scene.cables.b[c] === s) cables += 1;
    expect(count(lit.cable, PATH)).toBe(cables);
    expect(count(lit.island, PATH)).toBeGreaterThanOrEqual(10);
    expect(count(lit.node, SELF)).toBe(0);
  });

  it("lights a core group whole", () => {
    run({ kind: "cores", of: 1 });
    expect(lit.core[1]).toBe(SELF);
    for (let c = 0; c < 9; c++) expect(lit.sw[scene.coreIds[9 + c]]).toBe(SELF);
    expect(count(lit.cable, PATH)).toBe(
      layout.trunks.filter((t) => t.group === 1).reduce((s, t) => s + t.count, 0),
    );
  });
});

describe("a job's nodes", () => {
  it("stays in its leaf switch when it all sits there", () => {
    run(hostsOfLeaf(0).slice(0, 4));
    expect(count(lit.node, SELF)).toBe(4);
    expect(count(lit.cable, PATH)).toBe(0);
    expect(lit.sw[scene.leaves[0].switchId]).toBe(PATH);
  });

  it("uses every spine between two leaves of an island, and no core", () => {
    run([...hostsOfLeaf(0).slice(0, 4), ...hostsOfLeaf(1).slice(0, 4)]);
    expect(litCables(CABLE_LEAF_SPINE)).toBe(36);
    expect(litCables(CABLE_SPINE_CORE)).toBe(0);
    for (const s of scene.islands[0].spines) expect(lit.sw[s]).toBe(PATH);
  });

  it("climbs to the core switches two of its islands reach", () => {
    const other = scene.islands[1].leaves[0];
    run([...hostsOfLeaf(0).slice(0, 4), ...hostsOfLeaf(other).slice(0, 4)]);
    expect(litCables(CABLE_LEAF_SPINE)).toBe(36);
    // Both islands reach all 45 core switches.
    expect(litCables(CABLE_SPINE_CORE)).toBe(720);
    expect(count(lit.core, PATH)).toBe(5);
    expect(lit.island[0]).toBe(PATH);
    expect(lit.island[1]).toBe(PATH);
    expect(lit.island[2]).toBe(REST);
  });

  it("takes only the lone leaf's own core switches to reach it", () => {
    const lone = scene.leaves.length - 1;
    run([...hostsOfLeaf(0).slice(0, 2), ...hostsOfLeaf(lone).slice(0, 2)]);
    const reached = new Set<number>();
    for (let c = 0; c < scene.cables.n; c++) {
      if (scene.cables.a[c] === scene.leaves[lone].switchId) reached.add(scene.cables.b[c]);
    }
    let elsewhere = 0;
    for (let c = 0; c < scene.cables.n; c++) {
      if (lit.cable[c] && scene.cables.group[c] >= 0 && !reached.has(scene.cables.b[c]))
        elsewhere++;
    }
    expect(elsewhere).toBe(0);
    expect(litCables(CABLE_SPINE_CORE)).toBeGreaterThan(0);
    // Only the spines that reach one of them carry the leaf's traffic.
    expect(litCables(CABLE_LEAF_SPINE)).toBeLessThan(18 * 2);
  });

  it("marks the selected nodes on top", () => {
    run(hostsOfLeaf(0));
    const mask = new Uint8Array(scene.index.hosts.length);
    mask[scene.nodes.host[0]] = 1;
    markChosen(scene, lit, mask);
    expect(lit.node[0]).toBe(CHOSEN);
    expect(lit.node[1]).toBe(SELF);
  });
});

// Under vitest every imported constant is read through its module object, about four times the cost
// of the bundled code (0.15 ms for the whole machine there), so the ceiling here is 1 ms.
it("lights anything on 7 600 nodes well within a frame", () => {
  const all = Array.from(scene.nodes.host);
  const targets: (StageTarget | number[])[] = [
    { kind: "group", group: scene.islands[0].group },
    { kind: "cores", of: 0 },
    { kind: "leaf", group: scene.leaves[0].group },
    { kind: "node", node: scene.nodes.host[0] },
    { kind: "switch", sw: scene.coreIds[0] },
    all.filter((_, i) => i % 9 === 0),
  ];
  for (const t of targets) {
    const ms = bestOf(5, () => {
      for (let k = 0; k < 100; k++) run(t);
    });
    expect(ms / 100).toBeLessThan(1);
  }
});
