// The shape of the islands: how many node columns a leaf has and how many leaf columns an island has,
// searched so that one row of islands fills the stage with the largest tiles. Everything comes from
// counts and the stage's aspect; no number belongs to one machine.

import { FORM_BOX, type Scene } from "@/lib/fabricSceneModel";

export const TILE_W = 16;
export const TILE_H = 10;

/** World sizes that differ between a large machine and a small cluster read node by node. */
export interface Metrics {
  /** Gap between tile columns, and the closer one inside a two-node tray. */
  gapX: number;
  gapIn: number;
  gapY: number;
  leafPad: number;
  swH: number;
  /** From the foot of the leaf switch to the first tile (or to the top of a hardware block). */
  swGap: number;
  /** From the top of a hardware block to its first tile. */
  blockTop: number;
  blockGap: number;
  /** Room under the blocks for their titles. */
  blockRoom: number;
  rowGap: number;
  colGap: number;
  /** Inside an island's frame, and the least width between its paddings. */
  pad: number;
  minInner: number;
}

const LARGE: Metrics = {
  gapX: 4.5,
  gapIn: 2.5,
  gapY: 3,
  leafPad: 3,
  swH: 8,
  swGap: 8,
  blockTop: 8,
  blockGap: 7,
  blockRoom: 12,
  rowGap: 9,
  colGap: 5,
  pad: 8,
  minInner: 40,
};

/** A small cluster: room for the cards, the trunk and the bus above each block. */
const SMALL: Metrics = {
  gapX: 6,
  gapIn: 4,
  gapY: 3,
  leafPad: 6,
  swH: 3.5,
  swGap: 14,
  blockTop: 9,
  blockGap: 8,
  blockRoom: 14,
  rowGap: 16,
  colGap: 12,
  pad: 8,
  minInner: 40,
};

/** Beside this many islands the frames lose their slack, so the tiles keep their size. */
const CROWDED = 40;

/** The world sizes for a scene: by its size and how many islands share the row. */
export function metricsOf(scene: Scene): Metrics {
  const base = scene.small ? SMALL : LARGE;
  return scene.islands.length > CROWDED ? { ...base, pad: 3, minInner: 20, colGap: 3 } : base;
}

export const SPINE_H = 12;
export const SPINE_PITCH_MIN = 9;
/** A long row of switches packs tighter: it must not set the width of its group. */
const SPINE_PITCH_PACKED = 4;
const PACKED_FROM = 24;
export const SPINE_BAR_H = 2;

export interface IslandSpec {
  /** Scene leaf indices, left to right. */
  leaves: number[];
  /** Nodes of each leaf by hardware block; a plain leaf is one block. */
  counts: number[][];
  spines: number;
  tray: number;
  /** Uplinks of one leaf, for the width of the cable trays. */
  up: number;
  /** Some leaf is drawn as hardware blocks: the free number is then rows, not node columns. */
  blocks: boolean;
  /** A joint over the leaves takes the spine row's place. */
  joint: boolean;
  /** The leaves have a switch box of their own over their nodes. */
  head: boolean;
  short: boolean;
}

export interface IslandShape {
  /** Node columns of a leaf, or the rows of the hardware blocks. */
  param: number;
  /** Share of a plain leaf's grid that stands empty. */
  waste: number;
  /** Leaf columns and rows of the island. */
  cols: number;
  rows: number;
  leafW: number;
  leafH: number;
  /** The cable tray left of each leaf column (0 with one row). */
  laneW: number;
  cellW: number;
  /** The frame's width. */
  width: number;
  /** The height of the leaves, rows and the gaps between them. */
  height: number;
  /** Height of each row of leaves: a row of small leaves takes less than a full one. */
  rowHs: number[];
}

export const widthOfGrid = (cols: number, tray: number, m: Metrics): number => {
  const inner = tray > 1 ? Math.floor(cols / tray) * (tray - 1) : 0;
  return cols * TILE_W + (cols - 1 - inner) * m.gapX + inner * m.gapIn;
};

/** The x of column `c` in a grid, from the first tile. */
export const columnX = (c: number, tray: number, m: Metrics): number => {
  if (tray === 1) return c * (TILE_W + m.gapX);
  const pair = Math.floor(c / tray);
  return pair * (tray * TILE_W + (tray - 1) * m.gapIn + m.gapX) + (c % tray) * (TILE_W + m.gapIn);
};

const rowsOf = (count: number, cols: number): number => Math.max(1, Math.ceil(count / cols));

const pitchOf = (spines: number): number =>
  spines > PACKED_FROM ? SPINE_PITCH_PACKED : SPINE_PITCH_MIN;

function leafSize(spec: IslandSpec, param: number, m: Metrics) {
  let w = 0;
  let body = 0;
  const bodies: number[] = [];
  for (const blocks of spec.counts) {
    if (spec.blocks) {
      let width = (blocks.length - 1) * m.blockGap;
      for (const n of blocks) {
        width += widthOfGrid(Math.ceil(n / param), 1, m);
        const rows = Math.min(param, n);
        body = Math.max(body, m.blockTop + rows * TILE_H + (rows - 1) * m.gapY + m.blockRoom);
      }
      w = Math.max(w, width);
    } else {
      const rows = rowsOf(blocks[0], param);
      w = Math.max(w, widthOfGrid(param, spec.tray, m));
      const tall = rows * TILE_H + (rows - 1) * m.gapY;
      bodies.push(tall);
      body = Math.max(body, tall);
    }
  }
  const head = spec.head ? m.swH + m.swGap : 0;
  const heads = spec.counts.map((_, i) => head + (spec.blocks ? body : bodies[i]));
  return { w: w + 2 * m.leafPad, h: head + body, heights: heads };
}

function shapeOf(
  spec: IslandSpec,
  param: number,
  cols: number,
  leaf: { w: number; h: number; heights: number[] },
  m: Metrics,
): IslandShape {
  const rows = Math.ceil(spec.leaves.length / cols);
  const laneW = rows > 1 ? Math.max(4, Math.min(12, 3 + spec.up * (rows - 1) * 0.08)) : 0;
  const cellW = laneW + leaf.w + m.colGap;
  const inner = Math.max(cols * cellW, spec.spines * pitchOf(spec.spines), m.minInner);
  const most = Math.max(...spec.counts.map((c) => c[0]));
  const rowHs = Array.from({ length: rows }, (_, r) =>
    Math.max(...leaf.heights.slice(r * cols, (r + 1) * cols)),
  );
  return {
    param,
    waste: spec.blocks ? 0 : (param * rowsOf(most, param) - most) / most,
    cols,
    rows,
    leafW: leaf.w,
    leafH: leaf.h,
    laneW,
    cellW,
    width: inner + 2 * m.pad,
    height: rowHs.reduce((s, h) => s + h, (rows - 1) * m.rowGap),
    rowHs,
  };
}

/** The choices of the free number: node columns in whole trays, or rows of hardware blocks. */
function params(spec: IslandSpec): number[] {
  const most = Math.max(...spec.counts.map((c) => (spec.blocks ? Math.max(...c) : c[0])), 1);
  const step = spec.blocks ? 1 : spec.tray;
  const out: number[] = [];
  for (let p = step; p < most + step; p += step) out.push(p);
  return out;
}

/** The shapes of one island, by height, each entry narrower than every one before it. */
export interface Front {
  heights: number[];
  shapes: IslandShape[];
}

/**
 * How far a leaf is from the compact, full block that reads as one switch's nodes, a little taller
 * than wide: a wide leaf also means fewer leaves side by side and longer cable trays, and a grid
 * with empty cells looks like missing nodes.
 */
export const awkwardness = (s: IslandShape): number =>
  Math.abs(Math.log(s.leafW / s.leafH / 0.75)) + 5 * s.waste;

/** How much width a ragged last row of leaves is worth: equal leaves read best in full rows. */
const RAGGED_COST = 0.6;
/** The share of an island's last row of leaves that stands empty. */
export const raggedOf = (s: IslandShape, leaves: number): number =>
  (s.cols * s.rows - leaves) / s.cols;

/**
 * The width a shape costs: among shapes of one height a full grid wins over a somewhat narrower one
 * with holes, and near ties go to the compact leaf.
 */
const cost = (s: IslandShape, leaves: number): number =>
  s.width *
  (1 + 0.35 * Math.abs(Math.log(s.leafW / s.leafH / 0.75))) *
  (1 + 4 * s.waste) *
  (1 + RAGGED_COST * raggedOf(s, leaves));

export function frontOf(spec: IslandSpec, m: Metrics, keep?: (param: number) => boolean): Front {
  const all: IslandShape[] = [];
  const free = params(spec);
  // A wish for tidy leaves that no number meets leaves every number open.
  const kept = keep ? free.filter(keep) : free;
  for (const param of kept.length > 0 ? kept : free) {
    const leaf = leafSize(spec, param, m);
    for (let cols = 1; cols <= spec.leaves.length; cols++) {
      all.push(shapeOf(spec, param, cols, leaf, m));
    }
  }
  const n = spec.leaves.length;
  all.sort((a, b) => a.height - b.height || cost(a, n) - cost(b, n));
  const front: Front = { heights: [], shapes: [] };
  let best = Infinity;
  for (const shape of all) {
    const c = cost(shape, n);
    if (c < best - 1e-9) {
      best = c;
      front.heights.push(shape.height);
      front.shapes.push(shape);
    }
  }
  return front;
}

/** The narrowest shape no taller than `height`, or null when none is. */
export function fits(front: Front, height: number): IslandShape | null {
  let lo = 0;
  let hi = front.heights.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (front.heights[mid] <= height + 1e-9) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? null : front.shapes[lo - 1];
}

/** A short leaf beside full islands takes the node columns of its peers, so it reads like them. */
export function shortShape(
  spec: IslandSpec,
  peer: { spec: IslandSpec; shape: IslandShape } | null,
  m: Metrics,
): IslandShape | null {
  if (peer === null) return null;
  const count = spec.counts[0][0];
  const param = Math.min(peer.shape.param, Math.ceil(count / spec.tray) * spec.tray);
  return shapeOf(spec, param, 1, leafSize(spec, param, m), m);
}

/** Leaves this unlike in size stand largest first, so each row holds leaves of about one height. */
const UNEVEN = 0.5;

function bySize(scene: Scene, leaves: readonly number[]): number[] {
  const size = (l: number) => scene.leaves[l].nodeEnd - scene.leaves[l].nodeStart;
  const sizes = leaves.map(size);
  const uneven = Math.min(...sizes) < UNEVEN * Math.max(...sizes);
  return uneven ? leaves.slice().sort((a, b) => size(b) - size(a)) : leaves.slice();
}

/** The islands of a scene as the search sees them. */
export function islandSpecs(scene: Scene): IslandSpec[] {
  const kinds = scene.index.physical?.kinds ?? [];
  return scene.islands.map((island) => {
    const leaves = bySize(scene, island.leaves);
    const grouped = leaves.some((l) => scene.leaves[l].blocks.length > 0);
    const counts = leaves.map((l) => {
      const leaf = scene.leaves[l];
      return leaf.blocks.length > 0
        ? leaf.blocks.map((b) => b.nodeEnd - b.nodeStart)
        : [leaf.nodeEnd - leaf.nodeStart];
    });
    const shared = leaves.every((l) => kinds[scene.leaves[l].kind]?.node_links?.shared_by === 2);
    return {
      leaves,
      counts,
      spines: island.spines.length,
      joint: island.bus >= 0,
      head: leaves.some((l) => {
        const sw = scene.leaves[l].switchId;
        return sw >= 0 && scene.switches.form[sw] === FORM_BOX;
      }),
      tray: shared && !grouped ? 2 : 1,
      up: Math.max(0, ...leaves.map((l) => scene.leaves[l].up)),
      blocks: grouped,
      short: island.short,
    };
  });
}
