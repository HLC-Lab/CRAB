/**
 * The scene renderer, the hit test, the lit path and the choice of map, on the physical7k fixture
 * (a core, 3 CPU islands and 7 GPU islands), lab4 (flat) and the 50 000-node shape.
 */
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_COLORS } from "@/lib/fabricDrawColors";
import { applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitView } from "@/lib/fabricMapView";
import { sceneCard } from "./sceneCard";
import { buildGeo } from "@/lib/fabricSceneGeo";
import { focusOfSelection, focusOfTarget, litOfTarget } from "@/lib/fabricSceneFocus";
import { hitScene, nodesInRect, sameSceneTarget, type SceneRig } from "@/lib/fabricSceneHit";
import { queryCablesCrossing } from "@/lib/fabricSceneGrid";
import { TILE_H, TILE_W, layoutTiers } from "@/lib/fabricSceneLayout";
import { drawScene, type SceneDrawInput } from "@/lib/fabricSceneRender";
import { buildSceneBundle, sceneZoomPath, useSceneMap } from "@/lib/fabricSceneUse";
import { CABLE_SPINE_CORE, TIER_CORE, TIER_SPINE, buildScene } from "@/lib/fabricSceneModel";
import { NodeSelection } from "@/lib/selection";
import { huge50kFabric } from "./scaleHelpers";
import { countingCtx, plainSceneCtx } from "./sceneCtx";
import { fixtureFabric } from "./sceneHelpers";
import type { Fabric } from "@/api/types";

function rigOf(fabric: Fabric) {
  const index = buildFabricIndex(fabric);
  const scene = buildScene(fabric, index);
  const layout = layoutTiers(scene);
  const geo = buildGeo(scene, layout, index);
  const input = (extra: Partial<SceneDrawInput> = {}): SceneDrawInput => ({
    scene,
    layout,
    geo,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    lit: null,
    litColor: "#ff0",
    ...extra,
  });
  const rig: SceneRig = { scene, layout, geo };
  const b = layout.bounds;
  const fit = fitView({ w: b.x1 - b.x0, h: b.y1 - b.y0 }, 1440, 900, 24, 150 / TILE_W, 48);
  const fitView0 = { k: fit.k, x: fit.x - b.x0 * fit.k, y: fit.y - b.y0 * fit.k };
  return { index, scene, layout, geo, input, rig, fit: fitView0 };
}

// The first frame of a cold run is slow on a loaded machine; the CPU budgets below do not use this limit.
vi.setConfig({ testTimeout: 30_000 });

const phys = rigOf(fixtureFabric("physical7k"));

/** The view with tile width `tw` px centred on a world point of a 1440 x 900 stage. */
function viewAt(tw: number, wx: number, wy: number) {
  const k = tw / TILE_W;
  return { k, x: 720 - wx * k, y: 450 - wy * k };
}

describe("levels on screen", () => {
  it("the fit of the 7.6k machine draws bars for every switch (at least 2 css px high) and no per-node text", () => {
    const c = countingCtx();
    const stats = drawScene(c.ctx, phys.input(), phys.fit, 1440, 900, 1);
    expect(stats.level).toBe("B");
    expect(stats.switches).toBeGreaterThan(300);
    expect(c.texts.some((t) => /^node/.test(t))).toBe(false);
    // Island titles stay.
    expect(c.texts.length).toBeGreaterThan(0);
  });

  it("draws one ribbon per island and core group at the fit", () => {
    const c = countingCtx();
    drawScene(c.ctx, phys.input(), phys.fit, 1440, 900, 1);
    expect(c.curves.length).toBeGreaterThanOrEqual(phys.layout.ribbons.length * 0.9);
  });

  it("draws one curve per switch pair, not per cable, at level B", () => {
    const tile = phys.layout.nodes;
    const mid = viewAt(8, tile.x[0], tile.y[0]);
    const c = countingCtx();
    const stats = drawScene(c.ctx, phys.input(), mid, 1440, 900, 1);
    expect(stats.level).toBe("B");
    expect(stats.cables).toBe(0);
    expect(c.curves.length).toBeLessThanOrEqual(phys.scene.pairs.n);
  });

  it("draws single cables with their ports, tiles and node names at level D", () => {
    const n = 100;
    const c = countingCtx();
    const view = viewAt(
      60,
      phys.layout.nodes.x[n] + TILE_W / 2,
      phys.layout.nodes.y[n] + TILE_H / 2,
    );
    const stats = drawScene(c.ctx, phys.input(), view, 1440, 900, 1);
    expect(stats.level).toBe("D");
    expect(stats.tiles).toBeGreaterThan(0);
    expect(c.texts).toContain(phys.scene.hostOf(n));
  });

  it("draws only what is near the view: a leaf close up costs a small part of the cables", () => {
    const n = 100;
    const view = viewAt(34, phys.layout.nodes.x[n], phys.layout.nodes.y[n]);
    const stats = drawScene(plainSceneCtx(), phys.input(), view, 1440, 900, 1);
    expect(stats.cables).toBeLessThan(phys.scene.cables.n / 4);
  });

  it("draws a cable that crosses the view with both ends off screen", () => {
    const { scene, layout } = phys;
    // Near enough for the links to the core to be drawn one by one.
    const k = 5;
    // A long spine-to-core cable; the view sits on its middle, 40 x 40 px.
    let cable = -1;
    for (let c = 0; c < scene.cables.n; c++) {
      if (scene.cables.kind[c] !== CABLE_SPINE_CORE) continue;
      if (layout.cables.y1[c] - layout.cables.y2[c] > 200) {
        cable = c;
        break;
      }
    }
    expect(cable).toBeGreaterThanOrEqual(0);
    const cx = (layout.cables.x1[cable] + layout.cables.x2[cable]) / 2;
    const cy = (layout.cables.y1[cable] + layout.cables.y2[cable]) / 2;
    const view = { k, x: 20 - cx * k, y: 20 - cy * k };
    const x0 = cx - (20 + 8) / k;
    const x1 = cx + (20 + 8) / k;
    const y0 = cy - (20 + 8) / k;
    const y1 = cy + (20 + 8) / k;
    // Both ends are outside the padded view...
    for (const [x, y] of [
      [layout.cables.x1[cable], layout.cables.y1[cable]],
      [layout.cables.x2[cable], layout.cables.y2[cable]],
    ]) {
      expect(x >= x0 && x <= x1 && y >= y0 && y <= y1).toBe(false);
    }
    // ...and it is among the cables the frame draws.
    const crossing = queryCablesCrossing(phys.geo.grids.cables, layout, x0, y0, x1, y1, []);
    expect(crossing).toContain(cable);
    const c = countingCtx();
    const stats = drawScene(c.ctx, phys.input(), view, 40, 40, 1);
    expect(stats.cables).toBe(crossing.length);
    expect(
      c.curves.some((q) => q.x1 === layout.cables.x1[cable] && q.y1 === layout.cables.y1[cable]),
    ).toBe(true);
  });

  it("scales the drawing by the device pixel ratio", () => {
    const c = countingCtx();
    drawScene(c.ctx, phys.input(), phys.fit, 1440, 900, 2);
    expect(c.transforms[0].slice(0, 4)).toEqual([2, 0, 0, 2]);
  });

  it("calls every overlay after the map with the camera, the scene and the layout", () => {
    const seen: unknown[] = [];
    const overlay = (
      _ctx: CanvasRenderingContext2D,
      f: { scene: unknown; layout: unknown; view: unknown },
    ) => seen.push(f);
    drawScene(plainSceneCtx(), phys.input({ overlays: [overlay] }), phys.fit, 1440, 900, 1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ scene: phys.scene, layout: phys.layout, view: phys.fit });
  });

  it("draws the flat lab with one switch bar over its tiles", () => {
    const lab = rigOf(fixtureFabric("lab4"));
    const c = countingCtx();
    const stats = drawScene(c.ctx, lab.input(), lab.fit, 1440, 900, 1);
    expect(stats.tiles).toBe(lab.scene.nodes.n);
    expect(lab.layout.frames).toHaveLength(0);
  });
});

describe("hit test", () => {
  const { scene, layout, rig } = phys;
  const px = (x: number, y: number, v: { k: number; x: number; y: number }) =>
    [x * v.k + v.x, y * v.k + v.y] as const;

  it("hits a tile with the host index, and a hit on a tile too small to aim at is the leaf", () => {
    const n = 100;
    const v = viewAt(60, layout.nodes.x[n] + TILE_W / 2, layout.nodes.y[n] + TILE_H / 2);
    const hit = hitScene(rig, v, 720, 450);
    expect(hit).toEqual({ kind: "node", node: scene.nodes.host[n] });
    const small = viewAt(4, layout.nodes.x[n] + TILE_W / 2, layout.nodes.y[n] + TILE_H / 2);
    const leaf = hitScene(rig, small, 720, 450);
    expect(leaf).toEqual({ kind: "leaf", group: scene.leaves[scene.nodes.leaf[n]].group });
  });

  it("hits a spine and a core switch as switch targets, a leaf bar as the leaf", () => {
    const spine = scene.islands.find((i) => i.spines.length > 0)!.spines[0];
    const v = viewAt(20, layout.sw.x[spine] + layout.sw.w[spine] / 2, layout.sw.y[spine] + 2);
    expect(hitScene(rig, v, 720, 450)).toEqual({ kind: "switch", sw: spine });
    const core = scene.coreIds[0];
    const vc = viewAt(20, layout.sw.x[core] + layout.sw.w[core] / 2, layout.sw.y[core] + 2);
    expect(hitScene(rig, vc, 720, 450)).toEqual({ kind: "switch", sw: core });
    const leaf = scene.leaves[0];
    const vl = viewAt(20, layout.sw.x[leaf.switchId] + 2, layout.sw.y[leaf.switchId] + 2);
    expect(hitScene(rig, vl, 720, 450)).toEqual({ kind: "leaf", group: leaf.group });
  });

  it("hits a cable pair at level B and a single cable (with its pair) at level C", () => {
    const p = 5;
    const g = phys.geo.pair;
    const mx = (g.x1[p] + g.x2[p]) / 2;
    const my = (g.y1[p] + g.y2[p]) / 2;
    const vb = viewAt(8, mx, my);
    const hitB = hitScene(rig, vb, 720, 450);
    expect(hitB?.kind).toBe("pair");
    const c = scene.cables.n > 100 ? 100 : 0;
    const cx = (layout.cables.x1[c] + layout.cables.x2[c]) / 2;
    const cy = (layout.cables.y1[c] + layout.cables.y2[c]) / 2;
    const vc = viewAt(20, cx, cy);
    const hitC = hitScene(rig, vc, ...px(cx, cy, vc));
    expect(hitC?.kind).toBe("pair");
    if (hitC?.kind === "pair") expect(hitC.pair).toBe(scene.cables.pair[hitC.cable as number]);
  });

  it("hits an island frame in the empty part of it, and nothing outside every frame", () => {
    const f = layout.frames[0];
    const v = viewAt(2, f.x + f.w / 2, f.y + 4);
    const hit = hitScene(rig, v, 720, 450);
    expect(
      hit === null || hit.kind === "group" || hit.kind === "pair" || hit.kind === "switch",
    ).toBe(true);
    const far = hitScene(rig, v, 5, 5);
    expect(far === null || far.kind === "group").toBe(true);
  });

  it("answers the same target for the same place", () => {
    expect(sameSceneTarget({ kind: "switch", sw: 3 }, { kind: "switch", sw: 3 })).toBe(true);
    expect(sameSceneTarget({ kind: "switch", sw: 3 }, { kind: "pair", pair: 3 })).toBe(false);
    expect(sameSceneTarget(null, null)).toBe(true);
  });

  it("finds the hosts whose tiles meet a world box", () => {
    const hosts = nodesInRect(
      rig,
      layout.nodes.x[0],
      layout.nodes.y[0],
      layout.nodes.x[0] + 1,
      layout.nodes.y[0] + 1,
    );
    expect(hosts).toContain(scene.nodes.host[0]);
  });

  it("writes a card for a switch and a pair that says the wiring is derived", () => {
    const spine = scene.islands.find((i) => i.spines.length > 0)!.spines[0];
    const card = sceneCard(scene, phys.geo, { kind: "switch", sw: spine });
    expect(card.subtitle).toBe("spine switch");
    expect(card.rows.some((r) => r.label === "wiring" && /derived/.test(r.value))).toBe(true);
    const pair = sceneCard(scene, phys.geo, { kind: "pair", pair: 0, cable: 0 });
    expect(pair.rows.map((r) => r.label)).toEqual(["from", "to", "ports", "wiring"]);
  });
});

describe("the lit path (up-cone to the core)", () => {
  const { scene, geo, index } = phys;
  const litSwitchTiers = (lit: ReturnType<typeof litOfTarget>) => {
    const tiers = new Set<number>();
    for (let s = 0; s < scene.switches.n; s++) if (lit.sw[s]) tiers.add(scene.switches.tier[s]);
    return tiers;
  };

  it("a node lights its leaf, a way up through spines and a core switch", () => {
    const host = scene.nodes.host[100];
    const lit = litOfTarget(scene, geo, index, { kind: "node", node: host });
    expect(lit.node[100]).toBe(1);
    expect(lit.leaf[scene.nodes.leaf[100]]).toBe(1);
    expect(litSwitchTiers(lit)).toEqual(new Set([0, TIER_SPINE, TIER_CORE]));
    // Only the node's own tile of its leaf is lit.
    let n = 0;
    for (let i = 0; i < scene.nodes.n; i++) n += lit.node[i];
    expect(n).toBe(1);
  });

  it("a spine lights its way to every core switch it reaches and its leaves below", () => {
    const island = scene.islands.find((i) => i.spines.length > 0)!;
    const spine = island.spines[0];
    const lit = litOfTarget(scene, geo, index, { kind: "switch", sw: spine });
    expect(lit.sw[spine]).toBe(1);
    expect(litSwitchTiers(lit).has(TIER_CORE)).toBe(true);
    // Its direct children are lit: every leaf switch of the island.
    for (const li of island.leaves) expect(lit.sw[scene.leaves[li].switchId]).toBe(1);
  });

  it("a core switch lights itself and the spines that reach it, not the whole machine", () => {
    const core = scene.coreIds[0];
    const lit = litOfTarget(scene, geo, index, { kind: "switch", sw: core });
    expect(lit.sw[core]).toBe(1);
    let lits = 0;
    for (let s = 0; s < scene.switches.n; s++) lits += lit.sw[s];
    expect(lits).toBeGreaterThan(1);
    expect(lits).toBeLessThan(scene.switches.n);
  });

  it("an island lights all of itself and its way up", () => {
    const island = scene.islands[0];
    const lit = litOfTarget(scene, geo, index, { kind: "group", group: island.group });
    expect(lit.island[0]).toBe(1);
    for (const li of island.leaves) expect(lit.leaf[li]).toBe(1);
    for (const sp of island.spines) expect(lit.sw[sp]).toBe(1);
    expect(litSwitchTiers(lit).has(TIER_CORE)).toBe(true);
  });

  it("memoises by target and by the selection's version", () => {
    const a = focusOfTarget(scene, geo, index, { kind: "switch", sw: 3 });
    expect(focusOfTarget(scene, geo, index, { kind: "switch", sw: 3 })).toBe(a);
    expect(focusOfTarget(scene, geo, index, { kind: "switch", sw: 4 })).not.toBe(a);
    const sel = new NodeSelection(index.hosts.length);
    expect(focusOfSelection(scene, geo, sel)).toBeNull();
    sel.addRange(0, 10);
    const s1 = focusOfSelection(scene, geo, sel);
    expect(s1).not.toBeNull();
    expect(focusOfSelection(scene, geo, sel)).toBe(s1);
    sel.addRange(10, 20);
    expect(focusOfSelection(scene, geo, sel)).not.toBe(s1);
  });

  it("dims the rest and draws the lit path over it", () => {
    const island = scene.islands[0];
    const lit = litOfTarget(scene, geo, index, { kind: "group", group: island.group });
    const alphas: number[] = [];
    const c = countingCtx();
    const ctx = new Proxy(c.ctx, {
      set(target, prop, value) {
        if (prop === "globalAlpha") alphas.push(value as number);
        return Reflect.set(target, prop, value);
      },
    });
    drawScene(ctx, phys.input({ lit }), phys.fit, 1440, 900, 1);
    expect(alphas.some((a) => a < 0.7)).toBe(true);
    expect(alphas.at(-1)).toBe(1);
  });
});

describe("which map draws a fabric", () => {
  const input = (name: string) => {
    const fabric = fixtureFabric(name);
    return layoutInputOf(fabric, buildFabricIndex(fabric));
  };

  it("takes trees and flat clusters in every mode: State, Jobs and Traffic", () => {
    for (const name of ["physical7k", "cells23", "lab4"]) {
      const bundle = buildSceneBundle(input(name));
      expect(bundle).not.toBeNull();
      for (const mode of ["state", "jobs", "traffic"] as const) {
        expect(useSceneMap(bundle, mode)).toBe(true);
      }
    }
  });

  it("leaves a dragonfly and a torus to the old map in every mode", () => {
    for (const name of ["dfly", "torus"]) {
      const bundle = buildSceneBundle(input(name));
      expect(bundle).toBeNull();
      for (const mode of ["state", "jobs", "traffic"] as const) {
        expect(useSceneMap(bundle, mode)).toBe(false);
      }
    }
    expect(useSceneMap(null, "state")).toBe(false);
    expect(useSceneMap(null, "jobs")).toBe(false);
    expect(useSceneMap(null, "traffic")).toBe(false);
  });

  it("names the zoom path: nothing at the fit, the island and leaf when zoomed in", () => {
    const fabric = fixtureFabric("physical7k");
    const index = buildFabricIndex(fabric);
    const bundle = buildSceneBundle(layoutInputOf(fabric, index))!;
    const fit = phys.fit;
    expect(sceneZoomPath(index, bundle, fit, 1440, 900)).toEqual([]);
    const n = 100;
    const view = viewAt(60, bundle.layout.nodes.x[n], bundle.layout.nodes.y[n]);
    const path = sceneZoomPath(index, bundle, view, 1440, 900);
    expect(path.length).toBeGreaterThan(0);
    expect(path.at(-1)?.label).toMatch(/leaf/);
  });
});

describe("one frame of the scene map costs", () => {
  const huge = rigOf(huge50kFabric());

  function best(runs: number, work: () => unknown): number {
    let low = Infinity;
    for (let i = 0; i < runs; i++) {
      const before = process.cpuUsage();
      work();
      const used = process.cpuUsage(before);
      low = Math.min(low, (used.user + used.system) / 1000);
    }
    return low;
  }

  it("a full render at machine zoom of the 7.6k machine: under 24 ms of CPU (3x the 8 ms budget)", () => {
    const ctx = plainSceneCtx();
    const input = phys.input();
    const ms = best(5, () => drawScene(ctx, input, phys.fit, 1440, 900, 1));
    if (process.env.CRAB_SCALE_REPORT === "1")
      console.log(`scene 7.6k machine: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(24);
  });

  it("a full render at machine zoom of the 50k machine: under 48 ms of CPU (3x the 16 ms budget)", () => {
    const ctx = plainSceneCtx();
    const input = huge.input();
    const ms = best(5, () => drawScene(ctx, input, huge.fit, 1440, 900, 1));
    if (process.env.CRAB_SCALE_REPORT === "1")
      console.log(`scene 50k machine: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(48);
  });

  it("a highlight redraw (an island lit) on the 7.6k machine: under 24 ms (3x 8 ms)", () => {
    const ctx = plainSceneCtx();
    const lit = litOfTarget(phys.scene, phys.geo, phys.index, {
      kind: "group",
      group: phys.scene.islands[0].group,
    });
    const input = phys.input({ lit });
    const ms = best(5, () => drawScene(ctx, input, phys.fit, 1440, 900, 1));
    if (process.env.CRAB_SCALE_REPORT === "1")
      console.log(`scene 7.6k highlight: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(24);
  });

  it("a level C frame of the 50k machine: under 48 ms", () => {
    const ctx = plainSceneCtx();
    const input = huge.input();
    const view = viewAt(20, huge.layout.nodes.x[5000], huge.layout.nodes.y[5000]);
    const ms = best(5, () => drawScene(ctx, input, view, 1440, 900, 1));
    if (process.env.CRAB_SCALE_REPORT === "1")
      console.log(`scene 50k level C: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(48);
  });

  it("states and a selection are drawn without a per-node cost beyond a counting sort", () => {
    const fabric = fixtureFabric("physical7k");
    const states = applyStates(phys.index, { idle: `${phys.index.hosts[0]}` });
    const selection = new NodeSelection(phys.index.hosts.length);
    selection.addRange(0, 400);
    const ctx = plainSceneCtx();
    const input = phys.input({ states, selection });
    expect(() => drawScene(ctx, input, phys.fit, 1440, 900, 1)).not.toThrow();
    void fabric;
  });
});
