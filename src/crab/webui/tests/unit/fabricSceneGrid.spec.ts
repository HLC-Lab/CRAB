/**
 * The uniform grid over tiles, switches and cable boxes (culling and hit testing), the segment test
 * and the camera clamp. Pure: no canvas.
 */
import { linkSpan } from "@/lib/fabricSceneLink";
import { describe, expect, it } from "vitest";
import { clampCamera, type TileSet } from "@/lib/fabricSceneCamera";
import {
  RectGrid,
  buildSceneGrids,
  queryCablesCrossing,
  segmentHitsRect,
} from "@/lib/fabricSceneGrid";
import { TILE_H, TILE_W, layoutTiers } from "@/lib/fabricSceneLayout";
import { seeded } from "./scaleHelpers";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

const scene = sceneOf(fixtureFabric("physical7k"));
const layout = layoutTiers(scene);
const grids = buildSceneGrids(layout);

function brute(
  minX: Float32Array,
  minY: Float32Array,
  maxX: Float32Array,
  maxY: Float32Array,
  r: [number, number, number, number],
): number[] {
  const out: number[] = [];
  for (let i = 0; i < minX.length; i++) {
    if (maxX[i] >= r[0] && minX[i] <= r[2] && maxY[i] >= r[1] && minY[i] <= r[3]) out.push(i);
  }
  return out;
}

function randomRects(count: number, seed: number): Array<[number, number, number, number]> {
  const rand = seeded(seed);
  const b = layout.bounds;
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const out: Array<[number, number, number, number]> = [];
  for (let i = 0; i < count; i++) {
    const rw = rand() * w * (rand() < 0.2 ? 0.8 : 0.05) + 1;
    const rh = rand() * h * (rand() < 0.2 ? 0.8 : 0.05) + 1;
    const x = b.x0 - 50 + rand() * (w + 100);
    const y = b.y0 - 50 + rand() * (h + 100);
    out.push([x, y, x + rw, y + rh]);
  }
  return out;
}

describe("the rectangle grid", () => {
  it("returns exactly the brute-force answer on random rectangles (tiles)", () => {
    const { x, y } = layout.nodes;
    const maxX = x.map((v) => v + TILE_W);
    const maxY = y.map((v) => v + TILE_H);
    for (const r of randomRects(200, 11)) {
      const got = grids.tiles.query(r[0], r[1], r[2], r[3], []).sort((a, b) => a - b);
      expect(got).toEqual(brute(x, y, maxX, maxY, r));
    }
  });

  it("returns exactly the brute-force answer on random rectangles (switches)", () => {
    const { x, y, w, h } = layout.sw;
    const maxX = x.map((v, i) => v + w[i]);
    const maxY = y.map((v, i) => v + h[i]);
    for (const r of randomRects(200, 12)) {
      const got = grids.switches.query(r[0], r[1], r[2], r[3], []).sort((a, b) => a - b);
      expect(got).toEqual(brute(x, y, maxX, maxY, r));
    }
  });

  it("returns exactly the brute-force answer on random rectangles (cable boxes)", () => {
    const c = layout.cables;
    // A routed cable reaches its gutter too.
    const span = Array.from(c.x1, (v, i) => linkSpan(v, c.x2[i], layout.cableRoute[i]));
    const minX = Float32Array.from(span, (s) => s[0]);
    const maxX = Float32Array.from(span, (s) => s[1]);
    const minY = c.y1.map((v, i) => Math.min(v, c.y2[i]));
    const maxY = c.y1.map((v, i) => Math.max(v, c.y2[i]));
    for (const r of randomRects(200, 13)) {
      const got = grids.cables.query(r[0], r[1], r[2], r[3], []).sort((a, b) => a - b);
      expect(got).toEqual(brute(minX, minY, maxX, maxY, r));
    }
  });

  it("returns each item once, even when it spans many cells", () => {
    const b = layout.bounds;
    const got = grids.cables.query(b.x0, b.y0, b.x1, b.y1, []);
    expect(got.length).toBe(scene.cables.n);
    expect(new Set(got).size).toBe(got.length);
  });

  it("returns nothing outside the world and handles an empty grid", () => {
    expect(grids.tiles.query(-1e6, -1e6, -9e5, -9e5, [])).toEqual([]);
    const empty = new RectGrid(
      new Float32Array(0),
      new Float32Array(0),
      new Float32Array(0),
      new Float32Array(0),
    );
    expect(empty.query(0, 0, 10, 10, [])).toEqual([]);
  });

  it("returns a cable that crosses the view with both ends outside it", () => {
    // The longest cable: from a leaf far below to a core switch far above.
    const c = layout.cables;
    let longest = 0;
    let best = 0;
    for (let i = 0; i < scene.cables.n; i++) {
      // A routed cable leaves the straight line between its ends.
      if (layout.cableRoute[i] !== null) continue;
      const len = Math.hypot(c.x2[i] - c.x1[i], c.y2[i] - c.y1[i]);
      if (len > longest) {
        longest = len;
        best = i;
      }
    }
    const mx = (c.x1[best] + c.x2[best]) / 2;
    const my = (c.y1[best] + c.y2[best]) / 2;
    const view: [number, number, number, number] = [mx - 1, my - 1, mx + 1, my + 1];
    expect(segmentHitsRect(c.x1[best], c.y1[best], c.x2[best], c.y2[best], ...view)).toBe(true);
    // Neither end is in the view.
    expect(
      c.x1[best] >= view[0] &&
        c.x1[best] <= view[2] &&
        c.y1[best] >= view[1] &&
        c.y1[best] <= view[3],
    ).toBe(false);
    const hits = queryCablesCrossing(grids.cables, layout, view[0], view[1], view[2], view[3], []);
    expect(hits).toContain(best);
    // Every hit really crosses the view (a chord test, not only a box test).
    for (const i of hits) {
      if (layout.cableRoute[i] !== null) continue;
      expect(segmentHitsRect(c.x1[i], c.y1[i], c.x2[i], c.y2[i], ...view)).toBe(true);
    }
  });
});

describe("segment against rectangle", () => {
  it("handles inside, crossing, touching and missing segments", () => {
    const rect: [number, number, number, number] = [0, 0, 10, 10];
    expect(segmentHitsRect(2, 2, 3, 3, ...rect)).toBe(true); // inside
    expect(segmentHitsRect(-5, 5, 15, 5, ...rect)).toBe(true); // crosses
    expect(segmentHitsRect(-5, -5, 15, 15, ...rect)).toBe(true); // diagonal through
    expect(segmentHitsRect(10, 10, 20, 20, ...rect)).toBe(true); // touches a corner
    expect(segmentHitsRect(-5, 11, 15, 11, ...rect)).toBe(false); // passes above
    expect(segmentHitsRect(-5, 5, -1, 5, ...rect)).toBe(false); // stops short
    expect(segmentHitsRect(-5, 12, 12, -5, ...rect)).toBe(true); // diagonal clipping the corner region
    expect(segmentHitsRect(-5, 8, 8, 21, ...rect)).toBe(false); // box overlaps the rectangle, the segment does not
    expect(segmentHitsRect(5, 5, 5, 5, ...rect)).toBe(true); // a point
    expect(segmentHitsRect(50, 50, 50, 50, ...rect)).toBe(false);
  });
});

describe("clampCamera", () => {
  const tiles: TileSet = {
    x: layout.nodes.x,
    y: layout.nodes.y,
    w: TILE_W,
    h: TILE_H,
    grid: grids.tiles,
  };
  const vw = 1200;
  const vh = 800;
  const b = layout.bounds;

  function tilesInView(v: { x: number; y: number; k: number }): number {
    const r = [(0 - v.x) / v.k, (0 - v.y) / v.k, (vw - v.x) / v.k, (vh - v.y) / v.k];
    return grids.tiles.query(r[0], r[1], r[2], r[3], []).length;
  }

  it("leaves a sane view as it is", () => {
    const view = { x: 100, y: 50, k: 0.12 };
    expect(clampCamera(view, tiles, vw, vh)).toEqual(view);
  });

  it("brings back a view panned far away from the machine", () => {
    for (const view of [
      { x: 1e6, y: 0, k: 1 },
      { x: -1e6, y: 0, k: 1 },
      { x: 0, y: 1e6, k: 0.5 },
      { x: 0, y: -1e6, k: 0.5 },
      { x: -3 * (b.x1 - b.x0), y: -3 * (b.y1 - b.y0), k: 2 },
    ]) {
      const fixed = clampCamera(view, tiles, vw, vh);
      expect(tilesInView(fixed)).toBeGreaterThan(0);
    }
  });

  it("never loses every tile: random views at random zooms keep one on screen", () => {
    const rand = seeded(5);
    for (let i = 0; i < 300; i++) {
      const k = Math.exp(Math.log(0.01) + rand() * Math.log(140 / 0.01));
      const view = { k, x: (rand() - 0.5) * 6e5, y: (rand() - 0.5) * 6e5 };
      const fixed = clampCamera(view, tiles, vw, vh);
      expect(tilesInView(fixed)).toBeGreaterThan(0);
      // Idempotent.
      expect(clampCamera(fixed, tiles, vw, vh)).toEqual(fixed);
    }
  });

  it("limits the zoom", () => {
    const fixed = clampCamera({ x: 0, y: 0, k: 1e6 }, tiles, vw, vh, { minK: 0.01, maxK: 140 });
    expect(fixed.k).toBe(140);
    expect(clampCamera({ x: 0, y: 0, k: 1e-9 }, tiles, vw, vh, { minK: 0.01, maxK: 140 }).k).toBe(
      0.01,
    );
  });

  it("works with no grid and with no tiles", () => {
    const noGrid: TileSet = { x: layout.nodes.x, y: layout.nodes.y, w: TILE_W, h: TILE_H };
    expect(tilesInView(clampCamera({ x: 1e7, y: 1e7, k: 1 }, noGrid, vw, vh))).toBeGreaterThan(0);
    const none: TileSet = { x: new Float32Array(0), y: new Float32Array(0), w: TILE_W, h: TILE_H };
    expect(clampCamera({ x: 5, y: 5, k: 1 }, none, vw, vh)).toEqual({ x: 5, y: 5, k: 1 });
  });
});
