/**
 * The scene model of the fat-tree map: switches, node tiles, cables on numbered port slots and the
 * adjacency, built from the fabric index. Pure: no canvas, no Vue.
 */
import { describe, expect, it } from "vitest";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  CABLE_LEAF_CORE,
  CABLE_LEAF_SPINE,
  CABLE_SPINE_CORE,
  TIER_CORE,
  TIER_LEAF,
  TIER_SPINE,
  buildScene,
} from "@/lib/fabricSceneModel";
import { huge50kFabric } from "./scaleHelpers";
import { dept16, dept64, expectSceneInvariants, fixtureFabric, sceneOf } from "./sceneHelpers";

const phys = sceneOf(fixtureFabric("physical7k"));

describe("the documented machine (physical7k)", () => {
  it("counts the switches, cables, switch pairs and island-to-core-group ribbons", () => {
    expect(phys.switches.n).toBe(316);
    expect(phys.cables.n).toBe(6065);
    expect(phys.pairs.n).toBe(2735);
    expect(phys.ribbons.n).toBe(55);
  });

  it("keeps every invariant: 0 bad slots, 0 unwired core switches, ports filled", () => {
    expectSceneInvariants(phys);
  });

  it("has a core band of 5 groups of 9 switches, and every core switch has a link", () => {
    expect(phys.hasCore).toBe(true);
    expect(phys.coreGroups).toBe(5);
    expect(phys.coreWidth).toBe(9);
    expect(phys.coreIds.length).toBe(45);
    expect(phys.unwiredCores).toEqual([]);
    for (const id of phys.coreIds) {
      expect(phys.switches.tier[id]).toBe(TIER_CORE);
      expect(phys.switches.dn[id]).toBeGreaterThan(0);
      expect(phys.switches.dn[id]).toBeLessThanOrEqual(53);
    }
  });

  it("gives the leaf, spine and core switches the documented port counts", () => {
    const sw = phys.switches;
    const leafOf = (id: string) => phys.leaves.find((l) => l.id === id)!;
    const cpuLeaf = leafOf("sw001").switchId;
    const gpuLeaf = leafOf("sw091").switchId;
    expect([sw.tier[cpuLeaf], sw.up[cpuLeaf], sw.dn[cpuLeaf]]).toEqual([TIER_LEAF, 18, 72]);
    expect([sw.tier[gpuLeaf], sw.up[gpuLeaf], sw.dn[gpuLeaf]]).toEqual([TIER_LEAF, 32, 16]);
    const spine = phys.islands[0].spines[0];
    expect([sw.tier[spine], sw.up[spine], sw.dn[spine]]).toEqual([TIER_SPINE, 20, 30]);
    // Four links from a spine to each of the five core groups.
    const perGroup = new Map<number, number>();
    for (let c = 0; c < phys.cables.n; c++) {
      if (phys.cables.a[c] !== spine) continue;
      const g = sw.group[phys.cables.b[c]];
      perGroup.set(g, (perGroup.get(g) ?? 0) + 1);
    }
    expect([...perGroup.values()]).toEqual([4, 4, 4, 4, 4]);
  });

  it("wires the login leaf that hangs straight under the core to every core group", () => {
    const login = phys.leaves.find((l) => l.id === "sw161")!;
    expect(login.switchId).toBeGreaterThanOrEqual(0);
    const kinds = new Set<number>();
    const groups = new Set<number>();
    for (let c = 0; c < phys.cables.n; c++) {
      if (phys.cables.a[c] !== login.switchId) continue;
      kinds.add(phys.cables.kind[c]);
      groups.add(phys.switches.group[phys.cables.b[c]]);
    }
    expect([...kinds]).toEqual([CABLE_LEAF_CORE]);
    expect(groups.size).toBe(5);
  });

  it("marks every switch cable derived and counts the node cables", () => {
    let spineCore = 0;
    let leafSpine = 0;
    for (let c = 0; c < phys.cables.n; c++) {
      if (phys.cables.kind[c] === CABLE_SPINE_CORE) spineCore += 1;
      if (phys.cables.kind[c] === CABLE_LEAF_SPINE) leafSpine += 1;
    }
    expect(spineCore).toBe(54 * 20 + 56 * 20);
    expect(leafSpine).toBe(90 * 18 + 70 * 32);
    expect(phys.nodeCables.n).toBe(7612);
    expect(phys.nodes.n).toBe(7612);
  });

  it("lays the nodes of a leaf in a column-major grid, 80 rows at most", () => {
    const leaf = phys.leaves.find((l) => l.id === "sw001")!;
    expect(leaf.rows).toBe(72);
    expect(leaf.cols).toBe(1);
    const gpu = phys.leaves.find((l) => l.id === "sw091")!;
    expect(gpu.rows).toBeLessThanOrEqual(80);
    const n0 = leaf.nodeStart;
    expect([phys.nodes.col[n0], phys.nodes.row[n0]]).toEqual([0, 0]);
    expect([phys.nodes.col[n0 + 5], phys.nodes.row[n0 + 5]]).toEqual([0, 5]);
    expect(phys.hostOf(n0)).toBe("node0001");
    expect(phys.hostOf(phys.nodes.n - 1)).toBe("node7612");
  });

  it("answers adjacency in both directions", () => {
    const spine = phys.islands[0].spines[0];
    const up = phys.adj.upList.subarray(phys.adj.upStart[spine], phys.adj.upStart[spine + 1]);
    const dn = phys.adj.dnList.subarray(phys.adj.dnStart[spine], phys.adj.dnStart[spine + 1]);
    expect(up.length).toBe(20);
    expect(dn.length).toBe(30);
    for (const c of up) expect(phys.cables.a[c]).toBe(spine);
    for (const c of dn) expect(phys.cables.b[c]).toBe(spine);
  });
});

describe("small and flat clusters", () => {
  it("builds a flat cluster (lab4) with no switch, no cable and no core band", () => {
    const scene = sceneOf(fixtureFabric("lab4"));
    expect(scene.flat).toBe(true);
    expect(scene.switches.n).toBe(0);
    expect(scene.cables.n).toBe(0);
    expect(scene.nodeCables.n).toBe(0);
    expect(scene.hasCore).toBe(false);
    expect(scene.nodes.n).toBe(4);
    expect(scene.small).toBe(true);
    expectSceneInvariants(scene);
  });

  it("draws one switch bar for a department leaf with no core (dept16)", () => {
    const scene = sceneOf(dept16());
    expect(scene.hasCore).toBe(false);
    expect(scene.switches.n).toBe(1);
    expect(scene.cables.n).toBe(0);
    expect(scene.nodeCables.n).toBe(16);
    expect(scene.leaves[0].rows).toBe(3);
    expect(scene.leaves[0].cols).toBe(6);
    expectSceneInvariants(scene);
  });

  it("wires four leaves to one core switch (dept64)", () => {
    const scene = sceneOf(dept64());
    expect(scene.hasCore).toBe(true);
    expect(scene.coreIds.length).toBe(1);
    expect(scene.switches.n).toBe(5);
    expect(scene.cables.n).toBe(16);
    expect(scene.pairs.n).toBe(4);
    expect(scene.islands.length).toBe(4);
    expectSceneInvariants(scene);
  });

  it("builds an empty scene for a fabric with no groups", () => {
    const fabric = { ...dept16(), groups: [], hosts: "" };
    const scene = sceneOf(fabric);
    expect(scene.switches.n).toBe(0);
    expect(scene.nodes.n).toBe(0);
  });
});

describe("the wiring rules", () => {
  it("shifts leftover spine uplinks to the next core switch of the group", () => {
    // One island of 3 spines with 23 uplinks each, a core of 2 groups of 3 switches: 23 = 2 x 11 + 1 leftover link.
    const base = dept64();
    const leaves = base.groups.slice(0, 4).map((g) => ({ ...g, parent: "isl" }));
    const island = {
      id: "isl",
      level: 1,
      parent: "core",
      hosts: base.hosts,
      count: 64,
      physical: 1,
    };
    const core = { id: "core", level: 2, parent: null, hosts: base.hosts, count: 64, physical: 2 };
    const fabric = {
      ...base,
      groups: [...leaves, island, core],
      physical: {
        source: "synthetic",
        kinds: [
          { name: "leaf", level: 0, switches: 1, up_links: { count: 6, gbps: 100 } },
          { name: "island", level: 1, switches: 3, up_links: { count: 69, gbps: 100 } },
          { name: "core", level: 2, switches: 6, switch_groups: 2 },
        ],
      },
    } as unknown as typeof base;
    const scene = sceneOf(fabric);
    expectSceneInvariants(scene);
    expect(scene.coreGroups).toBe(2);
    expect(scene.coreWidth).toBe(3);
    // 3 spines x 23 uplinks, all placed.
    let spineCore = 0;
    for (let c = 0; c < scene.cables.n; c++)
      if (scene.cables.kind[c] === CABLE_SPINE_CORE) spineCore += 1;
    expect(spineCore).toBe(69);
    // Spine 0 sends 11 links to core switch (group 1, switch 1) and its leftover link to switch 2.
    const spine0 = scene.islands[0].spines[0];
    const toCore = (c: number) => {
      let n = 0;
      for (let k = 0; k < scene.cables.n; k++) {
        if (scene.cables.a[k] === spine0 && scene.cables.b[k] === scene.coreIds[c]) n += 1;
      }
      return n;
    };
    expect([toCore(0), toCore(1)]).toEqual([11, 1]);
  });

  it("reports a core switch that no link reaches, and never drops the link silently", () => {
    // 2 spines and a core of 1 group of 5 switches: spines j=0,1 reach switches 0 and 1 only.
    const base = dept64();
    const leaves = base.groups.slice(0, 4).map((g) => ({ ...g, parent: "isl" }));
    const island = {
      id: "isl",
      level: 1,
      parent: "core",
      hosts: base.hosts,
      count: 64,
      physical: 1,
    };
    const core = { id: "core", level: 2, parent: null, hosts: base.hosts, count: 64, physical: 2 };
    const fabric = {
      ...base,
      groups: [...leaves, island, core],
      physical: {
        source: "synthetic",
        kinds: [
          { name: "leaf", level: 0, switches: 1, up_links: { count: 4, gbps: 100 } },
          { name: "island", level: 1, switches: 2, up_links: { count: 8, gbps: 100 } },
          { name: "core", level: 2, switches: 5, switch_groups: 1 },
        ],
      },
    } as unknown as typeof base;
    const scene = sceneOf(fabric);
    expect(scene.unwiredCores.length).toBe(3);
    expect(scene.notes.some((n) => /core switch/.test(n))).toBe(true);
    let spineCore = 0;
    for (let c = 0; c < scene.cables.n; c++)
      if (scene.cables.kind[c] === CABLE_SPINE_CORE) spineCore += 1;
    expect(spineCore).toBe(8);
  });

  it("leaves a topology it does not know (dragonfly) to the caller", () => {
    const scene = sceneOf(fixtureFabric("dfly"));
    expect(scene.kind).toBe("dragonfly");
  });
});

describe("50 000 nodes", () => {
  const fabric = huge50kFabric();
  const index = buildFabricIndex(fabric);

  it("builds the scene with every invariant", () => {
    const scene = buildScene(fabric, index);
    expect(scene.nodes.n).toBe(50_000);
    expect(scene.switches.n).toBe(5000 + 250 + 1);
    expect(scene.small).toBe(false);
    expectSceneInvariants(scene);
  });

  it("builds in under 150 ms, with the 3x margin of a shared CI machine", () => {
    let best = Infinity;
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      buildScene(fabric, index);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(450);
  });
});
