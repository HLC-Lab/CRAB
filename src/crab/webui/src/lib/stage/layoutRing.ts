// The map of a machine whose groups are all joined to each other directly (a dragonfly): the groups
// stand on an ellipse, upright, spine side towards the middle, and every pair has its own chord
// through the open centre. Groups 1, 2, 3 ... run clockwise from the left. A chord is two cables of
// the scene, one from each of its groups, that meet half way: the painter, the hover and the traffic
// colours treat it like any other cable.

import type { Scene } from "@/lib/fabricSceneModel";
import { setCells, type Cells, type IslandCells, type LeafCells } from "./cells";
import { dropsOf, mirror, placeIsland, type Places } from "./layout";
import { placeCables, trunksOf, type CableIsland } from "./layoutCables";
import {
  SPINE_BAR_H,
  SPINE_H,
  TILE_H,
  TILE_W,
  fits,
  frontOf,
  islandSpecs,
  metricsOf,
  type Front,
  type IslandShape,
  type Metrics,
} from "./layoutShape";
import type { Bar, Rects, StageLayout } from "./types";

/** Fewer groups than this make no ring. */
const RING_FROM = 3;
/** Above this many groups the chords at rest are one calm fill. */
export const CALM_FROM = 41;
/** The height of the open middle, as a share of the map. */
const OPEN = 0.3;
/** How much the opening narrows towards the two ends: 0 is flat, 1 closes it. */
const PINCH = 0.66;
/** A group of many nodes may be this much deeper than the others, to stay narrow. */
const DEEPER = 1.55;
/** A group far smaller than the others still takes this share of the usual width. */
const LEAST = 0.7;
/** A side takes a second row when one row would fit tiles under this width, as a share of the map. */
const SECOND_ROW_BELOW = 8 / 3436;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export const isRing = (scene: Scene): boolean =>
  scene.mesh !== null &&
  !scene.grid &&
  scene.frames.length === 0 &&
  scene.islands.length >= RING_FROM;

/** One row of groups: its place in the ring and which way its groups face. */
interface Row {
  /** Islands, left to right. */
  ids: number[];
  upper: boolean;
  /** 0 next to the middle, 1 behind it. */
  back: number;
}

interface Slot {
  x: number;
  /** The frame's edge towards the middle. */
  inner: number;
  w: number;
  h: number;
  shape: IslandShape;
}

interface Sizes {
  margin: number;
  gap: number;
  title: number;
  mesh: number;
  leafTop: number;
}

interface Ring {
  width: number;
  height: number;
  slots: Slot[];
  sizes: Sizes;
  rows: Row[];
}

/** Half the opening at `t`, -1 at the left edge of the map and 1 at its right edge. */
const halfOpen = (height: number, t: number) =>
  ((OPEN * height) / 2) * Math.sqrt(Math.max(0, 1 - PINCH * t * t));

/** Groups 1 to `cut` above from left to right, the rest below from right to left. */
function rowsOfRing(n: number, cut: number, deep: number): Row[] {
  const upper = Array.from({ length: cut }, (_, i) => i);
  const lower = Array.from({ length: n - cut }, (_, i) => n - 1 - i);
  const rows: Row[] = [];
  for (const [ids, isUpper] of [
    [upper, true],
    [lower, false],
  ] as const) {
    for (let back = 0; back < deep; back++) {
      const own = ids.filter((_, k) => k % deep === back);
      if (own.length > 0) rows.push({ ids: own, upper: isUpper, back });
    }
  }
  return rows;
}

/** The ring at one size of the map, or null when the groups do not fit it. */
function ringAt(
  scene: Scene,
  fronts: Front[],
  metrics: Metrics,
  width: number,
  aspect: number,
  cut: number,
  deep: number,
): Ring | null {
  const height = width / aspect;
  const n = fronts.length;
  const margin = 0.004 * width;
  const gap = clamp(width * (n > 40 ? 0.0015 : 0.004), 4, 40);
  // A name of 11 px clear of the nodes, on a stage of 1000 px.
  const title = clamp(0.0155 * width, metrics.blockRoom + 8, 110);
  const mesh = clamp(height * 0.016, scene.small ? 14 : 18, 36);
  const leafTop = metrics.pad + SPINE_H + SPINE_BAR_H + mesh;
  const sizes: Sizes = { margin, gap, title, mesh, leafTop };
  // What a frame has beyond its leaves.
  const chrome = leafTop + title;
  const band = ((1 - OPEN) / 2) * height - margin;
  const each = (band - (deep - 1) * gap * 3) / deep;
  const narrow = fronts.map((f) => fits(f, each - chrome));
  if (narrow.some((s) => s === null)) return null;
  const usual = [...narrow].map((s) => s!.width).sort((a, b) => a - b)[Math.floor(n / 2)];
  const slots: Slot[] = new Array(n);
  const rows = rowsOfRing(n, cut, deep);
  for (const row of rows) {
    // Where a group stands says how much room it has, and its width says where it stands.
    let at = row.ids.map((_, k) => (k + 0.5) / row.ids.length);
    let shapes: IslandShape[] = [];
    let depths: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      shapes = [];
      depths = [];
      for (let k = 0; k < row.ids.length; k++) {
        const i = row.ids[k];
        let depth = each;
        let shape = narrow[i]!;
        if (deep === 1 && shape.width > 1.3 * usual) {
          // A big group takes the room behind it where the ellipse leaves some.
          const room = height / 2 - halfOpen(height, 2 * at[k] - 1) - margin;
          depth = Math.max(each, Math.min(room, each * DEEPER));
          shape = fits(fronts[i], depth - chrome)!;
        }
        const least = LEAST * usual;
        shapes.push(shape.width < least ? { ...shape, width: least } : shape);
        depths.push(depth);
      }
      const total = shapes.reduce((s, p) => s + p.width, 0);
      const free = width - 2 * margin - total;
      if (free < gap * (row.ids.length - 1)) return null;
      const spread = row.ids.length > 1 ? free / (row.ids.length - 1) : 0;
      let x = row.ids.length > 1 ? margin : (width - total) / 2;
      at = shapes.map((shape) => {
        const mid = (x + shape.width / 2) / width;
        x += shape.width + spread;
        return mid;
      });
    }
    row.ids.forEach((i, k) => {
      const shape = shapes[k];
      const t = 2 * at[k] - 1;
      // The row behind stands where the row in front ends.
      const off = halfOpen(height, t) + row.back * (each + gap * 3);
      slots[i] = {
        x: at[k] * width - shape.width / 2,
        inner: height / 2 + (row.upper ? -off : off),
        w: shape.width,
        h: depths[k],
        shape,
      };
    });
  }
  return { width, height, slots, sizes, rows };
}

/** The largest tiles: the smallest map that holds the ring, over the cuts that balance its sides. */
function choose(scene: Scene, fronts: Front[], metrics: Metrics, aspect: number): Ring {
  const n = fronts.length;
  const solve = (deep: number): Ring | null => {
    let best: Ring | null = null;
    let score = Infinity;
    // Every cut of a modest ring is tried; a large one only round half.
    const from = n <= 64 ? Math.max(1, Math.floor(n / 4)) : Math.floor(n / 2) - 3;
    const to = n <= 64 ? Math.min(n - 1, Math.ceil((3 * n) / 4)) : Math.ceil(n / 2) + 3;
    for (let cut = from; cut <= to; cut++) {
      let lo = 0;
      let hi = 400;
      while (hi < 1e7 && !ringAt(scene, fronts, metrics, hi, aspect, cut, deep)) hi *= 2;
      let got: Ring | null = null;
      for (let step = 0; step < 16; step++) {
        const w = (lo + hi) / 2;
        const ring = ringAt(scene, fronts, metrics, w, aspect, cut, deep);
        if (ring) [hi, got] = [w, ring];
        else lo = w;
      }
      got ??= ringAt(scene, fronts, metrics, hi, aspect, cut, deep);
      // A near tie goes to the more even number of groups a side.
      const odd = 1 + 0.02 * Math.abs((2 * cut) / n - 1);
      if (got && (!best || got.width * odd < score)) {
        best = got;
        score = got.width * odd;
      }
    }
    return best;
  };
  const one = solve(1);
  if (one && (n < CALM_FROM || TILE_W / one.width >= SECOND_ROW_BELOW)) return one;
  const two = solve(2);
  if (two && (!one || two.width < one.width)) return two;
  return one!;
}

/** A leaf of the ring is a full block of nodes: at least two a row, the last row half full or more. */
const cleanBlock = (param: number, counts: number[]): boolean => {
  const most = Math.max(...counts);
  return (
    param > 1 &&
    most % param === 0 &&
    most / param > 1 &&
    counts.every((c) => c % param === 0 || c % param >= param / 2)
  );
};

export function layoutRing(scene: Scene, aspect: number): StageLayout {
  const wide = metricsOf(scene);
  // Depth is what a group of the ring is short of: its leaf rows stand close.
  const metrics = {
    ...wide,
    gapX: Math.min(wide.gapX, 4.5),
    gapY: Math.min(wide.gapY, 2.5),
    rowGap: Math.min(wide.rowGap, 5),
    colGap: Math.min(wide.colGap, 4),
    swGap: Math.min(wide.swGap, 5),
  };
  const specs = islandSpecs(scene);
  const known = new Map<string, Front>();
  const fronts = specs.map((s) => {
    const key = JSON.stringify([s.counts, s.spines, s.tray, s.up, s.blocks, s.head]);
    let front = known.get(key);
    if (!front) {
      const counts = s.counts.map((c) => c[0]);
      front = frontOf(s, metrics, s.blocks ? undefined : (p) => cleanBlock(p, counts));
      known.set(key, front);
    }
    return front;
  });
  const ring = choose(scene, fronts, metrics, aspect);
  const { width, height, slots, sizes, rows } = ring;
  const { switches: model, leaves, nodes } = scene;
  const n = scene.islands.length;
  const rects = (count: number): Rects => ({
    n: count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    w: new Float32Array(count),
    h: new Float32Array(count),
  });
  const sw = rects(model.n);
  const leafRects = rects(leaves.length);
  const islandRects = rects(n);
  const blockRects = rects(leaves.reduce((s, l) => s + l.blocks.length, 0));
  const tileX = new Float32Array(nodes.n);
  const tileY = new Float32Array(nodes.n);
  const bars: Bar[] = [];
  const leafCells: LeafCells[] = new Array(leaves.length);
  const blockAt: number[] = [];
  let blocks = 0;
  for (const leaf of leaves) {
    blockAt[leaf.index] = blocks;
    blocks += leaf.blocks.length;
  }
  const places: Places = {
    scene,
    metrics,
    rails: false,
    sw,
    leafRects,
    islandRects,
    blockRects,
    blockAt,
    tileX,
    tileY,
    bars,
    leafCells,
  };
  const upper = new Uint8Array(n);
  const behind = new Uint8Array(n);
  for (const row of rows) {
    for (const i of row.ids) {
      upper[i] = row.upper ? 1 : 0;
      behind[i] = row.back;
    }
  }
  // A group above the middle is placed like one below it, then turned about its own middle line.
  const axis = slots.map((s) => s.inner - s.h / 2);
  const cableIslands: CableIsland[] = [];
  const islandCells: IslandCells[] = [];
  for (const island of scene.islands) {
    const i = island.index;
    const slot = slots[i];
    const placed = placeIsland(places, island, specs[i], slot.shape, {
      x: slot.x,
      y: upper[i] ? slot.inner - slot.h : slot.inner,
      h: slot.h,
      flip: upper[i] ? axis[i] : NaN,
      leafTop: sizes.leafTop,
      mesh: sizes.mesh,
      title: sizes.title,
      gap: sizes.gap,
    });
    cableIslands.push(placed.cable);
    islandCells.push(placed.cell);
  }
  // The mesh is no box here: its chords stand for it.
  for (const id of scene.coreIds) {
    sw.x[id] = sw.y[id] = -1e7;
    sw.w[id] = sw.h[id] = 0;
  }
  const { drops, dropOfNode } = dropsOf(places, specs);
  const none = rects(scene.coreGroups);
  const cables = placeCables(scene, sw, cableIslands, {
    mode: "bar",
    cores: none,
    trunkEndY: [height / 2],
    bars: [],
  });
  mirror(scene, (i) => axis[i], upper, {
    sw,
    leafRects,
    islandRects,
    tileY,
    bars,
    cables,
    drops,
  });
  placeChords(scene, ring, upper, behind, cables);

  const layout: StageLayout = {
    bounds: { x: 0, y: 0, w: width, h: height },
    tileW: TILE_W,
    tileH: TILE_H,
    nodes: { x: tileX, y: tileY },
    switches: sw,
    leaves: leafRects,
    islands: islandRects,
    cores: none,
    blocks: blockRects,
    bars,
    trunks: trunksOf(scene),
    cables,
    drops,
    flipped: upper,
    headroom: 0,
    fitTilePx: 176,
    ring: { calm: n >= CALM_FROM, x: width / 2, y: height / 2 },
  };
  const cells: Cells = {
    tileW: TILE_W,
    tileH: TILE_H,
    gapX: metrics.gapX,
    gapIn: metrics.gapIn,
    gapY: metrics.gapY,
    islands: islandCells,
    leaves: leafCells,
    rows: rows.map((r) => r.ids),
    core: null,
    left: 0,
    right: width,
    top: 0,
    bottom: height,
    dropOfNode,
  };
  setCells(layout, cells);
  return layout;
}

/**
 * Every pair's chord. Its two ends have their own place along their group's inner edge, in the order
 * the partners stand, so chords do not cross where they leave. Two groups of one side are joined by a
 * bow that goes deeper the farther they are apart, two groups of opposite sides by a line that is
 * straighter the farther they are apart: the chords spread over the whole opening.
 */
function placeChords(
  scene: Scene,
  ring: Ring,
  upper: Uint8Array,
  behind: Uint8Array,
  cables: StageLayout["cables"],
): void {
  const { slots, width, height, sizes } = ring;
  const n = slots.length;
  const pad = 4;
  const endX: Float64Array[] = slots.map((slot, i) => {
    const down = upper[i] ? 1 : -1;
    const mid = slot.x + slot.w / 2;
    const order: { j: number; angle: number; far: number }[] = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dx = slots[j].x + slots[j].w / 2 - mid;
      const dy = (slots[j].inner - slot.inner) * down;
      order.push({ j, angle: Math.atan2(dx, dy), far: Math.hypot(dx, dy) });
    }
    order.sort((a, b) => a.angle - b.angle || (a.angle < 0 ? b.far - a.far : a.far - b.far));
    // A group of the back row reaches the middle through the gap before it: its ends stay together.
    const span = behind[i] ? Math.min(slot.w - 2 * pad, 3 * sizes.gap) : slot.w - 2 * pad;
    const out = new Float64Array(n);
    order.forEach(({ j }, k) => {
      out[j] = mid - span / 2 + (span * (k + 0.5)) / order.length;
    });
    return out;
  });

  const { island, partner } = scene.cables;
  const { lower, upper: top, laneTrunkX, lanePortX, laneY, trunk } = cables;
  const bend = new Float32Array(scene.cables.n * 4);
  for (let c = 0; c < scene.cables.n; c++) {
    const i = island[c];
    const j = partner[c];
    if (i < 0 || j < 0) continue;
    // The curve is worked out from the lower numbered group, so both halves are of one curve.
    const [p, q] = i < j ? [i, j] : [j, i];
    const ax = endX[p][q];
    const bx = endX[q][p];
    const ay = slots[p].inner;
    const by = slots[q].inner;
    const inA = upper[p] ? 1 : -1;
    const inB = upper[q] ? 1 : -1;
    const across = Math.abs(bx - ax) / width;
    let reachA: number;
    let reachB: number;
    if (upper[p] === upper[q]) {
      const half = halfOpen(height, (ax + bx) / width - 1);
      const open = 2 * half;
      const deep = Math.max(Math.min(14, 0.1 * open), open * (0.04 + 0.86 * across ** 0.85));
      // The middle of a cubic goes three quarters as far as its handles.
      // It turns back before the groups of the other side.
      const room = 0.7 * half - inA * ((ay + by) / 2 - height / 2);
      reachA = reachB = Math.min(deep, Math.max(10, room)) / 0.75;
    } else {
      reachA = reachB = Math.abs(by - ay) * Math.max(0.24, 0.52 - 0.4 * across);
    }
    // Out of the back row: down past the row in front before it bends.
    const past = height * ((1 - OPEN) / 4);
    if (behind[p]) reachA += past;
    if (behind[q]) reachB += past;
    const y1 = ay + inA * reachA;
    const y2 = by + inB * reachB;
    // Half of the cubic (de Casteljau at its middle), from this cable's own group.
    const own = i === p;
    const [x0, y0, hy, x3, y3, ky] = own ? [ax, ay, y1, bx, by, y2] : [bx, by, y2, ax, ay, y1];
    const q0x = x0;
    const q0y = (y0 + hy) / 2;
    const q1x = (x0 + x3) / 2;
    const q1y = (hy + ky) / 2;
    const q2y = (ky + y3) / 2;
    const r0x = (q0x + q1x) / 2;
    const r0y = (q0y + q1y) / 2;
    const midX = (x0 + x3) / 2;
    const midY = (r0y + (q1y + q2y) / 2) / 2;
    lower.trunkX[c] = lower.pairX[c] = lower.portX[c] = x0;
    lower.trunkY[c] = lower.pairY[c] = lower.portY[c] = y0;
    top.trunkX[c] = top.pairX[c] = top.portX[c] = midX;
    top.trunkY[c] = top.pairY[c] = top.portY[c] = midY;
    bend.set([r0x - midX, r0y - midY, q0x - x0, q0y - y0], c * 4);
    laneTrunkX[c] = lanePortX[c] = laneY[c] = NaN;
    trunk[c] = -1;
  }
  cables.bend = bend;
}
