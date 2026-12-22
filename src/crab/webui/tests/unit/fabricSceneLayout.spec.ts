/**
 * The `tiers` layout of the scene: core band on top, spines of each island under it, leaf switches
 * and their node grids at the bottom. Positions are in world units (tile 16 x 10, pitch 22 x 13).
 */
import { describe, expect, it } from "vitest";
import {
  LAYOUTS,
  PITCH_X,
  PITCH_Y,
  SPINE_MIN_W,
  TILE_H,
  TILE_W,
  barSpan,
  layoutFor,
  layoutTiers,
} from "@/lib/fabricSceneLayout";
import { LANE, RUN_CLEAR } from "@/lib/fabricSceneLink";
import { huge50kFabric } from "./scaleHelpers";
import { dept16, dept64, fixtureFabric, sceneOf } from "./sceneHelpers";

const physScene = sceneOf(fixtureFabric("physical7k"));
const phys = layoutTiers(physScene);
const cellsScene = sceneOf(fixtureFabric("cells23"));

function switchId(scene: typeof physScene, label: string): number {
  for (let s = 0; s < scene.switches.n; s++) if (scene.labelOf(s) === label) return s;
  throw new Error(`no switch ${label}`);
}

function expectNoOverlap(
  n: number,
  x: Float32Array,
  y: Float32Array,
  w: (i: number) => number,
  h: (i: number) => number,
): void {
  // Sweep over x: any two rectangles that overlap in x must not overlap in y.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => x[a] - x[b]);
  const active: number[] = [];
  let bad = 0;
  for (const i of order) {
    for (let k = active.length - 1; k >= 0; k--) {
      const j = active[k];
      if (x[j] + w(j) <= x[i]) {
        active.splice(k, 1);
        continue;
      }
      if (y[i] < y[j] + h(j) && y[j] < y[i] + h(i)) bad += 1;
    }
    active.push(i);
  }
  expect(bad).toBe(0);
}

describe("the layout seam", () => {
  it("registers the tiers strategy for trees and flat clusters", () => {
    expect(Object.keys(LAYOUTS).sort()).toEqual(["flat", "tree"]);
    expect(layoutFor("tree")).toBe(layoutTiers);
    expect(layoutFor("flat")).toBe(layoutTiers);
  });

  it("leaves dragonfly, torus and unknown kinds to the existing map", () => {
    expect(layoutFor("dragonfly")).toBeNull();
    expect(layoutFor("torus")).toBeNull();
    expect(layoutFor("toString")).toBeNull();
    expect(layoutFor("")).toBeNull();
  });
});

describe("the documented machine (physical7k)", () => {
  it("puts the core on top, the spines under it, then the leaves, then the tiles", () => {
    const sw = phys.sw;
    const core = physScene.coreIds[0];
    const spine = physScene.islands[0].spines[0];
    const leaf = physScene.leaves[0].switchId;
    expect(sw.y[core]).toBeLessThan(sw.y[spine]);
    expect(sw.y[spine]).toBeLessThan(sw.y[leaf]);
    expect(phys.nodes.y[physScene.leaves[0].nodeStart]).toBeGreaterThan(sw.y[leaf] + sw.h[leaf]);
  });

  it("gives the core band what the stage has over, within reason", () => {
    const core = physScene.coreIds[0];
    const highest = Math.min(
      ...physScene.islands.flatMap((i) => i.spines).map((s) => phys.sw.y[s]),
    );
    expect(highest - (phys.sw.y[core] + phys.sw.h[core])).toBeGreaterThan(phys.metrics.gapTop);
    for (const aspect of [1, 2, 4]) {
      const made = layoutTiers(physScene, aspect);
      const { width, gapTop } = made.metrics;
      expect(gapTop).toBeGreaterThanOrEqual(Math.min(900, Math.max(60, 0.07 * width)) - 1e-6);
      expect(gapTop).toBeLessThanOrEqual(0.24 * width + 60);
    }
  });

  it("stacks the short islands beside the tall ones on one baseline", () => {
    const tops = phys.frames.map((f) => Math.round(f.y));
    const first = Math.min(...tops);
    expect(tops.slice(0, 4)).toEqual([first, first, first, first]);
    // No stacked island reaches below the tall ones.
    const floor = phys.frames[0].y + phys.frames[0].h;
    for (const f of phys.frames) expect(f.y + f.h).toBeLessThanOrEqual(floor + 1e-6);
    expect(phys.frames.some((f) => f.y > first + 1)).toBe(true);
  });

  it("leaves room for the title and the lanes between a row and the one under it", () => {
    const { frames, metrics, ribbons } = phys;
    const lanes = RUN_CLEAR + (physScene.coreGroups - 1) * LANE;
    const lower = frames.filter((f) => f.y > Math.min(...frames.map((g) => g.y)) + 1);
    expect(lower.length).toBeGreaterThan(0);
    for (const f of lower) {
      const above = frames.filter((g) => g.y < f.y && g.x < f.x + f.w && g.x + g.w > f.x);
      for (const g of above) expect(f.y - (g.y + g.h)).toBeGreaterThan(metrics.titleRoom + lanes);
    }
    // The titles above the core boxes are left free by the fit.
    expect(metrics.headroom).toBeGreaterThan(0);
    expect(ribbons.some((r) => r.route !== null)).toBe(true);
  });

  it("lays cells of one size in a tidy grid that follows the stage", () => {
    const columns = (aspect: number) =>
      new Set(layoutTiers(cellsScene, aspect).frames.map((f) => Math.round(f.x + f.w / 2))).size;
    expect(columns(3)).toBeGreaterThan(columns(1));
  });

  it("orders the spines of an island by core switch, then spine index", () => {
    const island = physScene.islands[0];
    const byX = [...island.spines.keys()].sort(
      (a, b) => phys.sw.x[island.spines[a]] - phys.sw.x[island.spines[b]],
    );
    const expected = [...island.spines.keys()].sort(
      (a, b) => (a % physScene.coreWidth) - (b % physScene.coreWidth) || a - b,
    );
    expect(byX).toEqual(expected);
    expect(expected.slice(0, 4)).toEqual([0, 9, 1, 10]);
  });

  it("draws every spine as a real glyph, at least a visible bar wide", () => {
    for (const island of physScene.islands) {
      for (const s of island.spines) expect(phys.sw.w[s]).toBeGreaterThanOrEqual(SPINE_MIN_W);
    }
    expect(SPINE_MIN_W).toBeGreaterThanOrEqual(6);
  });

  it("overlaps no two switches and no two tiles", () => {
    const sw = phys.sw;
    expectNoOverlap(
      physScene.switches.n,
      sw.x,
      sw.y,
      (i) => sw.w[i],
      (i) => sw.h[i],
    );
    expectNoOverlap(
      physScene.nodes.n,
      phys.nodes.x,
      phys.nodes.y,
      () => TILE_W,
      () => TILE_H,
    );
  });

  it("frames every island, sized to its content, with the core boxes above", () => {
    expect(phys.frames.length).toBe(physScene.islands.length);
    expect(phys.coreBoxes.length).toBe(5);
    for (const frame of phys.frames) {
      const island = physScene.islands[frame.island];
      // The frame holds its spines and every tile of its leaves, and no more than a margin around them.
      let top = Infinity;
      let bottom = -Infinity;
      for (const s of island.spines) top = Math.min(top, phys.sw.y[s]);
      for (const l of island.leaves) {
        const leaf = physScene.leaves[l];
        if (leaf.switchId >= 0) top = Math.min(top, phys.sw.y[leaf.switchId]);
        for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++)
          bottom = Math.max(bottom, phys.nodes.y[n] + TILE_H);
      }
      expect(frame.y).toBeLessThanOrEqual(top);
      expect(frame.y + frame.h).toBeGreaterThanOrEqual(bottom);
      expect(top - frame.y).toBeLessThanOrEqual(24);
      expect(frame.y + frame.h - bottom).toBeLessThanOrEqual(24);
    }
  });

  it("gives a short island (GPU leaves of 16 nodes) a shorter frame than a tall one", () => {
    const cpu = phys.frames[0];
    const gpu = phys.frames[3];
    expect(gpu.h).toBeLessThan(cpu.h);
  });

  it("places named switches and tiles at stable positions", () => {
    const at = (label: string) => {
      const s = switchId(physScene, label);
      return [phys.sw.x[s], phys.sw.y[s], phys.sw.w[s]].map((v) => Math.round(v * 100) / 100);
    };
    expect(at("core 1.1")).toEqual(SNAP.core11);
    expect(at("spine01 spine 1")).toEqual(SNAP.spine1);
    expect(at("sw001")).toEqual(SNAP.sw001);
    const t = physScene.leaves[0].nodeStart;
    expect([phys.nodes.x[t], phys.nodes.y[t]].map((v) => Math.round(v * 100) / 100)).toEqual(
      SNAP.tile0,
    );
    expect(phys.metrics.width).toBeCloseTo(SNAP.width, 1);
  });

  it("gives every cable end a position on a glyph and keeps bounds around everything", () => {
    const { cables, bounds } = phys;
    for (let c = 0; c < physScene.cables.n; c += 37) {
      expect(cables.x1[c]).toBeGreaterThanOrEqual(bounds.x0);
      expect(cables.x2[c]).toBeLessThanOrEqual(bounds.x1);
      expect(cables.y1[c]).toBeGreaterThan(cables.y2[c]);
    }
    expect(phys.ribbons.length).toBe(physScene.ribbons.n);
  });
});

describe("small clusters", () => {
  it("caps the height of a one-switch cluster's bar on screen, hanging from its foot", () => {
    const layout = layoutTiers(sceneOf(dept16()));
    const foot = layout.sw.y[0] + layout.sw.h[0];
    const k = 20;
    const [y, h] = barSpan(layout, 0, k);
    expect(h * k).toBeCloseTo(layout.metrics.barCapPx);
    expect(y + h).toBeCloseTo(foot);
    // Far out the bar is its own size, and a large machine has no cap.
    expect(barSpan(layout, 0, 0.5)).toEqual([layout.sw.y[0], layout.sw.h[0]]);
    expect(barSpan(phys, 0, k)).toEqual([phys.sw.y[0], phys.sw.h[0]]);
    expect(layout.metrics.headroom).toBe(0);
  });

  it("draws no frame and no core band for lab4", () => {
    const scene = sceneOf(fixtureFabric("lab4"));
    const layout = layoutTiers(scene);
    expect(layout.frames).toEqual([]);
    expect(layout.coreBoxes).toEqual([]);
    expect(scene.hasCore).toBe(false);
    expect(layout.nodes.x.length).toBe(4);
  });

  it("draws no frame and no core band for dept16, one switch bar and a 3-row grid", () => {
    const scene = sceneOf(dept16());
    const layout = layoutTiers(scene);
    expect(layout.frames).toEqual([]);
    expect(layout.coreBoxes).toEqual([]);
    expect(layout.sw.x.length).toBe(1);
    const ys = new Set(Array.from(layout.nodes.y));
    expect(ys.size).toBe(3);
    const xs = new Set(Array.from(layout.nodes.x));
    expect(xs.size).toBe(6);
    // Column-major: the first three nodes share a column.
    expect(layout.nodes.x[0]).toBe(layout.nodes.x[2]);
    expect(layout.nodes.y[1] - layout.nodes.y[0]).toBe(PITCH_Y);
    expect(layout.nodes.x[3] - layout.nodes.x[0]).toBe(PITCH_X);
  });

  it("frames the four leaves of dept64 under one core switch (several islands)", () => {
    const scene = sceneOf(dept64());
    const layout = layoutTiers(scene);
    expect(layout.frames.length).toBe(4);
    expect(layout.coreBoxes).toEqual([]);
    expect(layout.sw.x.length).toBe(5);
  });

  it("uses a 3-row node grid up to 160 nodes and up to 80 rows above", () => {
    const small = sceneOf(dept64());
    expect(Math.max(...small.leaves.map((l) => l.rows))).toBe(3);
    const big = physScene;
    expect(Math.max(...big.leaves.map((l) => l.rows))).toBeLessThanOrEqual(80);
    expect(Math.max(...big.leaves.map((l) => l.rows))).toBeGreaterThan(3);
  });
});

describe("a large machine", () => {
  it("lays 50 000 nodes out without overlap of the switches", () => {
    const scene = sceneOf(huge50kFabric());
    const t0 = performance.now();
    const layout = layoutTiers(scene);
    const ms = performance.now() - t0;
    expect(layout.nodes.x.length).toBe(50_000);
    expect(ms).toBeLessThan(450);
    const sw = layout.sw;
    expectNoOverlap(
      scene.switches.n,
      sw.x,
      sw.y,
      (i) => sw.w[i],
      (i) => sw.h[i],
    );
  });
});

/** Positions on physical7k (x, y, glyph width), rounded to 0.01 world units. */
const SNAP = {
  core11: [17.27, 0, 65.76],
  spine1: [18.17, 848.91, 37.99],
  sw001: [14, 930.99, 22],
  tile0: [20, 945.49],
  width: 4034,
};
