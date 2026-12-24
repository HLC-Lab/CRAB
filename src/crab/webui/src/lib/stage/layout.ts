// The plain geometry of the map: core on top, one row of islands under it, each with its spine row
// and its leaves in a grid with a cable tray per column. A small cluster is the same thing with one
// switch and its hardware blocks. One row is what lets every core cable stay in its own island.
//
// With rails (the default for a large machine with a core) each core switch is a slim line across
// the whole width, so a cable goes straight up from its spine port to its own rail and crosses no
// other island's cables.

import {
  FORM_BOX,
  FORM_BUS,
  FORM_MESH,
  hasBoxCore,
  type Scene,
  type SceneIsland,
} from "@/lib/fabricSceneModel";
import { setCells, type Cells, type GridCells, type IslandCells, type LeafCells } from "./cells";
import { placeCables, trunksOf, type CableIsland, type CoreShape } from "./layoutCables";
import {
  SPINE_BAR_H,
  SPINE_H,
  SPINE_PITCH_MIN,
  TILE_H,
  TILE_W,
  awkwardness,
  columnX,
  raggedOf,
  fits,
  frontOf,
  islandSpecs,
  metricsOf,
  shortShape,
  widthOfGrid,
  type Front,
  type IslandShape,
  type IslandSpec,
  type Metrics,
} from "./layoutShape";
import { layoutGrid } from "./grid";
import { layoutDeep } from "./deep";
import { isRing, layoutRing } from "./layoutRing";
import type { Bar, Rect, Rects, StageLayout } from "./types";

export interface StageOptions {
  /** How the core is drawn; large machines default to rails, small ones to boxes. */
  core?: "rails" | "boxes";
}

/** The stage assumed until the page knows its own. */
const DEFAULT_ASPECT = 2;
/** The widest a tile is fitted, in css px: a card needs room, not blow-up. */
const FIT_TILE_PX = 150;
const FIT_TILE_PX_GROUPED = 176;

/** Height of one core rail, as a share of the lane it is picked in. */
const RAIL_FILL = 0.6;
/** Room between two groups of rails, in lanes. */
const RAIL_GROUP_GAP = 0.8;
/** How much tile size a fully awkward leaf shape (e times too wide or tall) has to make up. */
const SHAPE_WEIGHT = 0.15;
/** And how much a ragged last row of leaves has to make up: full rows win a near tie. */
const RAGGED_WEIGHT = 0.2;
/** The core band is at most this share of what stands under it (about a fifth of the stage). */
const BAND_SHARE = 0.28;

/** Fewer islands than this stay in one row under the bar. */
const WRAP_FROM = 6;
/** Two rows must make the tiles this much bigger: one row is the easier read. */
const WRAP_GAIN = 1.04;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const rects = (n: number): Rects => ({
  n,
  x: new Float32Array(n),
  y: new Float32Array(n),
  w: new Float32Array(n),
  h: new Float32Array(n),
});

function put(r: Rects, i: number, x: number, y: number, w: number, h: number): void {
  r.x[i] = x;
  r.y[i] = y;
  r.w[i] = w;
  r.h[i] = h;
}

/** The world sizes round the islands, for one choice of their shapes. */
interface Frame {
  gap: number;
  /** Left margin that names the core groups. */
  labelW: number;
  width: number;
  title: number;
  mesh: number;
  /** From the top of an island to its first row of leaves. */
  leafTop: number;
  islandH: number;
  /** Core lane height (rails) or switch height (boxes). */
  pitch: number;
  /** Boxes: the strip that names a group. */
  strip: number;
  boxGap: number;
  band: number;
  drop: number;
  height: number;
  /** Islands in the first row: all of them, or those over the mesh bar. */
  split: number;
  /** The height of each row's island frames. */
  rowH: number[];
  /** Bar mode: the middle line of the bar and its height. */
  barY: number;
  barH: number;
}

interface FrameInput {
  scene: Scene;
  rails: boolean;
  metrics: Metrics;
  specs: IslandSpec[];
  shapes: IslandShape[];
  /** One row, or two with the bar between. */
  rows: number;
}

/** Where to cut the islands into two rows: the cut with the narrowest wider row. */
function splitOf(shapes: IslandShape[], gap: number): number {
  const total = shapes.reduce((s, p) => s + p.width + gap, 0);
  let best = shapes.length;
  let widest = Infinity;
  let sum = 0;
  for (let k = 1; k < shapes.length; k++) {
    sum += shapes[k - 1].width + gap;
    const w = Math.max(sum, total - sum);
    if (w < widest) {
      widest = w;
      best = k;
    }
  }
  return best;
}

function frameOf({ scene, rails, metrics, specs, shapes, rows }: FrameInput): Frame {
  const boxCore = hasBoxCore(scene);
  const n = shapes.length;
  const gap = n <= 12 ? 16 : Math.max(6, 16 * Math.sqrt(12 / n));
  const split = rows > 1 ? splitOf(shapes, gap) : n;
  const cuts = rows > 1 ? [shapes.slice(0, split), shapes.slice(split)] : [shapes];
  const row = Math.max(0, ...cuts.map((c) => c.reduce((s, p) => s + p.width + gap, -gap)));
  const G = scene.coreGroups;
  const C = scene.coreWidth;
  const labelW = rails ? clamp(0.03 * row, 40, 220) : 0;
  const coreMin = boxCore && !rails ? G * (C * SPINE_PITCH_MIN + 24) : 0;
  const width = Math.max(labelW + row, coreMin);

  const spined = specs.some((s) => s.spines > 0 || s.joint);
  const widest = Math.max(0, ...shapes.filter((_, i) => specs[i].spines > 0).map((s) => s.width));
  const mesh = spined ? clamp(0.06 * widest, scene.small ? 18 : 22, 60) : 0;
  const leafTop = metrics.pad + (spined ? SPINE_H + SPINE_BAR_H + mesh : 0);
  const titled = scene.hasCore || n > 1;
  const title = titled ? clamp(0.018 * width, metrics.blockRoom + 8, 100) : metrics.pad;
  const rowH = cuts.map((c) => leafTop + Math.max(0, ...c.map((p) => p.height)) + title);
  const islandH = Math.max(...rowH);

  let pitch = 0;
  let strip = 0;
  let boxGap = 0;
  let band = 0;
  let drop = 0;
  let barY = 0;
  let barH = 0;
  if (scene.hasCore && !boxCore) {
    // The mesh holds its caption between its two lines, where no trunk passes.
    barH = scene.mesh ? clamp(0.016 * width, 20, 70) : clamp(0.014 * islandH, 6, 36);
    drop = clamp(0.07 * islandH, 24, 0.08 * width + 40);
    barY = rows > 1 ? rowH[0] + drop + barH / 2 : (scene.mesh ? 0 : 4) + barH / 2;
    band = barY + barH / 2;
  } else if (scene.hasCore && rails) {
    const lanes = G * C + (G - 1) * RAIL_GROUP_GAP;
    pitch = clamp((BAND_SHARE * islandH) / lanes, 3, Math.max(10, 0.016 * islandH));
    band = lanes * pitch;
    drop = Math.max(10, 0.025 * islandH);
  } else if (scene.hasCore) {
    boxGap = clamp(0.012 * width, 8, 80);
    const per = ((width - (G - 1) * boxGap) / G - 16) / C;
    strip = clamp(0.012 * width, 8, 60);
    pitch = clamp(0.6 * per, 8, Math.max(8, 0.045 * islandH));
    band = strip + pitch + SPINE_BAR_H + 6;
    drop = clamp(0.16 * islandH, 30, 0.1 * width + 60);
  }
  return {
    gap,
    labelW,
    width,
    title,
    mesh,
    leafTop,
    islandH,
    pitch,
    strip,
    boxGap,
    band,
    drop,
    height: band + drop + rowH[rowH.length - 1],
    split,
    rowH,
    barY,
    barH,
  };
}

/** The shapes of the islands that fill a stage of this aspect with the largest tiles. */
function choose(
  scene: Scene,
  specs: IslandSpec[],
  metrics: Metrics,
  rails: boolean,
  aspect: number,
): { shapes: IslandShape[]; frame: Frame } {
  const known = new Map<string, Front>();
  const fronts = specs.map((s) => {
    const key = JSON.stringify([s.counts, s.spines, s.tray, s.up, s.blocks, s.head]);
    const front = known.get(key) ?? frontOf(s, metrics);
    known.set(key, front);
    return front;
  });
  // A short leaf copies the node columns of the largest full island with the same trays.
  const peerOf = specs.map((spec) => {
    if (!spec.short) return -1;
    let best = -1;
    specs.forEach((other, i) => {
      if (other.short || other.tray !== spec.tray || other.blocks || spec.blocks) return;
      if (other.counts[0][0] < spec.counts[0][0]) return;
      if (best < 0 || other.leaves.length > specs[best].leaves.length) best = i;
    });
    return best;
  });
  const heights = [...new Set(fronts.flatMap((f) => f.heights))].sort((a, b) => a - b);

  let best: { shapes: IslandShape[]; frame: Frame } | null = null;
  let bestScore = -1;
  for (const height of heights) {
    const shapes: IslandShape[] = [];
    for (let i = 0; i < specs.length; i++) {
      const peer = peerOf[i];
      const own = fits(fronts[i], height);
      if (own === null) break;
      if (peer < 0) {
        shapes.push(own);
        continue;
      }
      const like = fits(fronts[peer], height);
      const copy = like && shortShape(specs[i], { spec: specs[peer], shape: like }, metrics);
      shapes.push(copy && copy.height <= height ? copy : own);
    }
    if (shapes.length < specs.length) continue;
    let frame = frameOf({ scene, rails, metrics, specs, shapes, rows: 1 });
    let wrapped = 1;
    // Whether the links are known or only the tree, the groups wrap the same way.
    if (scene.hasCore && !hasBoxCore(scene) && specs.length >= WRAP_FROM) {
      const two = frameOf({ scene, rails, metrics, specs, shapes, rows: 2 });
      const gain =
        Math.min(aspect / two.width, 1 / two.height) /
        Math.min(aspect / frame.width, 1 / frame.height);
      if (gain > WRAP_GAIN) [frame, wrapped] = [two, gain];
    }
    // The bigger the fit the better; among equal fits the one that fills the other side more.
    const score = Math.min(aspect / frame.width, 1 / frame.height);
    const fill = (frame.width * frame.height) / Math.max(frame.width / aspect, frame.height) ** 2;
    // Bigger tiles are not worth awkward leaves: on a large machine a shape must earn them.
    let odd = 0;
    let ragged = 0;
    let weight = 0;
    shapes.forEach((shape, i) => {
      if (scene.small || specs[i].blocks || specs[i].short) return;
      const nodes = specs[i].counts.reduce((s, c) => s + c[0], 0);
      odd += nodes * awkwardness(shape);
      ragged += nodes * raggedOf(shape, specs[i].leaves.length);
      weight += nodes;
    });
    // A wrapped map pays its gain's threshold, so near ties stay in one row.
    const ranked =
      (score * (1 + 1e-3 * fill)) /
      (wrapped > 1 ? WRAP_GAIN : 1) /
      (1 + (SHAPE_WEIGHT * odd + RAGGED_WEIGHT * ragged) / Math.max(1, weight));
    if (ranked > bestScore) {
      bestScore = ranked;
      best = { shapes, frame };
    }
  }
  if (best === null) {
    const frame = frameOf({ scene, rails, metrics, specs: [], shapes: [], rows: 1 });
    return { shapes: [], frame };
  }
  return best;
}

/**
 * A fit that is limited by the width leaves height over: the core takes it, with higher rails (or
 * longer trunks to boxes), and stays within its quarter of the stage.
 */
function spend(frame: Frame, slack: number, rails: boolean, scene: Scene): void {
  if (slack <= 0) return;
  if (rails) {
    const lanes = scene.coreGroups * scene.coreWidth + (scene.coreGroups - 1) * RAIL_GROUP_GAP;
    const most = (0.24 * (frame.height + slack)) / lanes;
    const pitch = Math.max(frame.pitch, Math.min(frame.pitch + (0.6 * slack) / lanes, most));
    const grown = lanes * (pitch - frame.pitch);
    frame.pitch = pitch;
    frame.band += grown;
    frame.height += grown;
  } else if (frame.split >= scene.islands.length) {
    frame.drop += 0.5 * slack;
    frame.height += 0.5 * slack;
  }
}

interface Mirrored {
  sw: Rects;
  leafRects: Rects;
  islandRects: Rects;
  tileY: Float32Array;
  bars: Bar[];
  cables: StageLayout["cables"];
  drops: StageLayout["drops"];
}

/** Turn the flagged islands upside down around the bar's middle line `y`, cables and all. */
export function mirror(
  scene: Scene,
  line: (island: number) => number,
  flipped: Uint8Array,
  m: Mirrored,
): void {
  const turn = (v: number, i: number) => 2 * line(i) - v;
  const box = (r: Rects, at: number, i: number) => (r.y[at] = turn(r.y[at] + r.h[at], i));
  scene.islands.forEach((island, i) => {
    if (!flipped[i]) return;
    box(m.islandRects, i, i);
    for (const l of island.leaves) box(m.leafRects, l, i);
  });
  for (let s = 0; s < scene.switches.n; s++) {
    const i = scene.switches.island[s];
    if (i >= 0 && flipped[i]) box(m.sw, s, i);
  }
  const { nodes, leaves, nodeCables, cables } = scene;
  for (let n = 0; n < nodes.n; n++) {
    const i = leaves[nodes.leaf[n]].island;
    if (flipped[i]) m.tileY[n] = turn(m.tileY[n] + TILE_H, i);
  }
  for (const bar of m.bars) {
    if (bar.kind === "spine" && flipped[bar.of]) bar.y = turn(bar.y + bar.h, bar.of);
  }
  const { lower, upper, laneY } = m.cables;
  for (let c = 0; c < cables.n; c++) {
    const i = cables.island[c];
    if (!flipped[i]) continue;
    for (const side of [lower, upper]) {
      side.trunkY[c] = turn(side.trunkY[c], i);
      side.pairY[c] = turn(side.pairY[c], i);
      side.portY[c] = turn(side.portY[c], i);
    }
    laneY[c] = turn(laneY[c], i);
  }
  for (let k = 0; k < nodeCables.n; k++) {
    const i = leaves[nodes.leaf[nodeCables.node[k]]].island;
    if (!flipped[i]) continue;
    m.drops.portY[k] = turn(m.drops.portY[k], i);
    m.drops.tileY[k] = turn(m.drops.tileY[k], i);
  }
}

/** Node cables: from a port of the leaf switch to the left side of the tile. */
export function dropsOf(
  { scene, metrics, sw, tileX, tileY, leafCells }: Places,
  specs: IslandSpec[],
): { drops: StageLayout["drops"]; dropOfNode: Int32Array } {
  const { switches: model, leaves, nodes } = scene;
  const { nodeCables } = scene;
  const drops = {
    portX: new Float32Array(nodeCables.n),
    portY: new Float32Array(nodeCables.n),
    laneX: new Float32Array(nodeCables.n),
    tileX: new Float32Array(nodeCables.n),
    tileY: new Float32Array(nodeCables.n),
  };
  const dropOfNode = new Int32Array(nodes.n).fill(-1);
  for (let k = 0; k < nodeCables.n; k++) {
    const s = nodeCables.sw[k];
    const n = nodeCables.node[k];
    dropOfNode[n] = k;
    const li = nodes.leaf[n];
    const grid = leafCells[li].grids.find((g) => n >= g.start && n < g.start + g.count)!;
    const ports = model.dn[s];
    // Ports go to the columns in turn, left to right, so no two drops cross.
    const at = n - grid.start;
    let slot = at;
    if (!grid.byColumn) {
      const col = at % grid.cols;
      const full = Math.floor(grid.count / grid.cols);
      slot = col * full + Math.min(col, grid.count % grid.cols) + Math.floor(at / grid.cols);
    }
    if (specs[leaves[li].island].blocks) {
      // Every node of a block leaves the switch from one port over it: the painter's turns then
      // draw the block's trunk, its bus and a lane down each column.
      const mid = grid.x0 + widthOfGrid(grid.cols, 1, metrics) / 2;
      slot = clamp(Math.floor(((mid - sw.x[s]) / sw.w[s]) * ports), 0, ports - 1);
    }
    const second = grid.tray > 1 && ((n - grid.start) % grid.cols) % grid.tray !== 0;
    drops.portX[k] = sw.x[s] + (sw.w[s] * (slot + 0.5)) / ports;
    drops.portY[k] = sw.y[s] + sw.h[s];
    drops.laneX[k] = tileX[n] - (second ? metrics.gapIn : metrics.gapX) / 2;
    drops.tileX[k] = tileX[n];
    drops.tileY[k] = tileY[n] + TILE_H / 2;
    // The two nodes of a tray share one card: one line comes down and reaches both.
    if (second) {
      drops.portX[k] = drops.portX[k - 1];
      drops.laneX[k] = drops.laneX[k - 1];
    }
  }
  return { drops, dropOfNode };
}

/** What placing islands writes into, shared by the flat and the nested layouts. */
export interface Places {
  scene: Scene;
  metrics: Metrics;
  rails: boolean;
  sw: Rects;
  leafRects: Rects;
  islandRects: Rects;
  blockRects: Rects;
  /** By leaf: its first hardware block in `blockRects`. */
  blockAt: number[];
  tileX: Float32Array;
  tileY: Float32Array;
  bars: Bar[];
  leafCells: LeafCells[];
}

export interface IslandPlace {
  x: number;
  y: number;
  h: number;
  /** The middle line an upside down island is mirrored about, NaN for none. */
  flip: number;
  /** From the top of the frame to its first row of leaves, and the room round them. */
  leafTop: number;
  mesh: number;
  title: number;
  gap: number;
}

/** One island at its place: its frame, spine row, bars, leaves and tiles. */
export function placeIsland(
  places: Places,
  island: SceneIsland,
  spec: IslandSpec,
  shape: IslandShape,
  at: IslandPlace,
): { cable: CableIsland; cell: IslandCells } {
  const { scene, metrics, rails, sw, leafRects, islandRects, blockRects, blockAt } = places;
  const { tileX, tileY, bars, leafCells } = places;
  const { switches: model, leaves } = scene;
  const { x, y: islandY, h: islandH, flip } = at;
  const frame = at;
  const width = shape.width;
  put(islandRects, island.index, x, islandY, width, islandH);
  const inner = width - 2 * metrics.pad;

  // Switch ids follow the order that crosses the fewest core cables; rails cross none, so there
  // the spines read by number.
  const spines = island.spines
    .filter((s) => s !== undefined)
    .sort((a, b) => (rails ? model.index[a] - model.index[b] : a - b));
  const spinePitch = spines.length > 0 ? inner / spines.length : 0;
  const spineY = islandY + metrics.pad;
  let spineX = x + metrics.pad;
  let spineW = inner;
  if (spines.length > 0) {
    const w = clamp(0.82 * spinePitch, Math.min(5, 0.8 * spinePitch), 4 * SPINE_H);
    spines.forEach((s, p) => {
      put(sw, s, x + metrics.pad + p * spinePitch + (spinePitch - w) / 2, spineY, w, SPINE_H);
    });
    spineX = sw.x[spines[0]];
    spineW = sw.x[spines[spines.length - 1]] + w - spineX;
    // As wide as the island, not only the spines: every leaf's trunk ends on it from below.
    bars.push({
      kind: "spine",
      of: island.index,
      x: x + metrics.pad,
      y: spineY + SPINE_H,
      w: inner,
      h: SPINE_BAR_H,
    });
  }

  // The bars: the leaves' when they reach no box, and the one links to the top leave from.
  const barAt = (s: number, y: number, h: number) => put(sw, s, x + metrics.pad, y, inner, h);
  if (island.bus >= 0) {
    const y = spines.length > 0 ? spineY + SPINE_H : spineY + SPINE_H / 2;
    barAt(island.bus, y, SPINE_BAR_H);
    if (spines.length === 0) {
      bars.push({
        kind: "spine",
        of: island.index,
        x: x + metrics.pad,
        y,
        w: inner,
        h: SPINE_BAR_H,
      });
    }
  }
  if (island.exit >= 0 && island.exit !== island.bus && model.form[island.exit] === FORM_BUS) {
    const y = spineY - 2 * SPINE_BAR_H - 1;
    barAt(island.exit, y, SPINE_BAR_H);
    bars.push({
      kind: "spine",
      of: island.index,
      x: x + metrics.pad,
      y,
      w: inner,
      h: SPINE_BAR_H,
    });
  }
  // Several switches in one leaf group meet on the bar under them.
  const own = island.leaves.length === 1 ? leaves[island.leaves[0]].switchId : -1;
  if (own >= 0 && model.form[own] === FORM_BUS) barAt(own, spineY + SPINE_H, SPINE_BAR_H);

  const cellX = x + metrics.pad + (inner - shape.cols * shape.cellW) / 2;
  const rowY0 = islandY + frame.leafTop;
  const rowY = rowY0 - metrics.rowGap / 2;
  const tops = [rowY0];
  for (const h of shape.rowHs) tops.push(tops[tops.length - 1] + h + metrics.rowGap);
  const rowTop = tops.slice(0, -1).map((t) => t - metrics.rowGap / 2);
  const areaTop = spines.length > 0 ? (spineY + SPINE_H + SPINE_BAR_H + rowY0) / 2 : islandY;

  spec.leaves.forEach((li, k) => {
    const leaf = leaves[li];
    const col = k % shape.cols;
    const at = Math.floor(k / shape.cols);
    const lastInCol = k + shape.cols >= spec.leaves.length;
    const left = cellX + col * shape.cellW + metrics.colGap / 2 + shape.laneW;
    const top = tops[at];
    const headed = leaf.switchId >= 0 && model.form[leaf.switchId] === FORM_BOX;

    const cellLeft = col === 0 ? x : cellX + col * shape.cellW;
    const cellRight = col === shape.cols - 1 ? x + width : cellX + (col + 1) * shape.cellW;
    const cellTop = at === 0 ? areaTop : rowTop[at];
    const cellFoot = lastInCol ? islandY + islandH : (rowTop[at + 1] ?? rowY + islandH);
    put(leafRects, li, cellLeft, cellTop, cellRight - cellLeft, cellFoot - cellTop);

    if (headed) put(sw, leaf.switchId, left, top, shape.leafW, metrics.swH);
    const under = top + (spec.head ? metrics.swH + metrics.swGap : 0);

    const grids: GridCells[] = [];
    if (spec.blocks) {
      const sizes = leaf.blocks.length > 0 ? leaf.blocks : [null];
      const counts = spec.counts[k];
      const cols = counts.map((n) => Math.ceil(n / shape.param));
      const total = cols.reduce(
        (s, c) => s + widthOfGrid(c, 1, metrics) + metrics.blockGap,
        -metrics.blockGap,
      );
      let bx = left + (shape.leafW - total) / 2;
      const y0 = under + metrics.blockTop;
      sizes.forEach((block, b) => {
        const count = counts[b];
        const start = block === null ? leaf.nodeStart : block.nodeStart;
        const rows = Math.ceil(count / cols[b]);
        grids.push({
          x0: bx,
          y0,
          w: widthOfGrid(cols[b], 1, metrics),
          cols: cols[b],
          rows,
          start,
          count,
          byColumn: true,
          tray: 1,
        });
        for (let i = 0; i < count; i++) {
          tileX[start + i] = bx + columnX(Math.floor(i / rows), 1, metrics);
          tileY[start + i] = y0 + (i % rows) * (TILE_H + metrics.gapY);
        }
        const w = widthOfGrid(cols[b], 1, metrics);
        if (block !== null) {
          const h = metrics.blockTop + rows * (TILE_H + metrics.gapY) - metrics.gapY + 2;
          put(blockRects, blockAt[li] + block.index, bx - 3, under, w + 5, h);
        }
        bx += w + metrics.blockGap;
      });
      leafCells[li] = { grids, tilesTop: y0 - metrics.gapY / 2 };
    } else {
      const cols = shape.param;
      const count = leaf.nodeEnd - leaf.nodeStart;
      const x0 = left + (shape.leafW - widthOfGrid(cols, spec.tray, metrics)) / 2;
      for (let i = 0; i < count; i++) {
        tileX[leaf.nodeStart + i] = x0 + columnX(i % cols, spec.tray, metrics);
        tileY[leaf.nodeStart + i] = under + Math.floor(i / cols) * (TILE_H + metrics.gapY);
      }
      grids.push({
        x0,
        y0: under,
        w: widthOfGrid(cols, spec.tray, metrics),
        cols,
        rows: Math.ceil(count / cols),
        start: leaf.nodeStart,
        count,
        byColumn: false,
        tray: spec.tray,
      });
      leafCells[li] = { grids, tilesTop: under - metrics.gapY / 2 };
    }
  });

  const cable: CableIsland = {
    spineX,
    spineW,
    spines,
    leaves: spec.leaves,
    cols: shape.cols,
    laneX: cellX + metrics.colGap / 2,
    cellW: shape.cellW,
    laneW: shape.laneW,
    laneTop: rowY0 - Math.min(5, frame.mesh / 2),
  };
  const cell: IslandCells = {
    x1: x + width + frame.gap / 2,
    leaves: spec.leaves,
    cellX,
    cellW: shape.cellW,
    rowTop,
    foot: islandY + islandH,
    flip,
    cols: shape.cols,
    leafTop: areaTop,
    spineX: x + metrics.pad,
    spinePitch,
    spines,
  };
  return { cable, cell };
}

export function layoutStage(scene: Scene, aspect: number, options: StageOptions = {}): StageLayout {
  // A torus or a mesh is placed by its coordinates.
  if (scene.grid) return layoutGrid(scene, aspect);
  // A tree deeper than core, islands and leaves nests its frames.
  if (scene.frames.length > 0) return layoutDeep(scene, aspect);
  // Groups all joined to each other stand on a ring.
  if (isRing(scene))
    return layoutRing(scene, aspect > 0 && Number.isFinite(aspect) ? aspect : DEFAULT_ASPECT);
  const stage = aspect > 0 && Number.isFinite(aspect) ? aspect : DEFAULT_ASPECT;
  const metrics = metricsOf(scene);
  const boxCore = hasBoxCore(scene);
  const rails = boxCore && (options.core ?? (scene.small ? "boxes" : "rails")) === "rails";
  const specs = islandSpecs(scene);
  const { shapes, frame } = choose(scene, specs, metrics, rails, stage);
  if (scene.hasCore) spend(frame, frame.width / stage - frame.height, rails, scene);
  const { switches: model, leaves, nodes } = scene;

  const sw = rects(model.n);
  const leafRects = rects(leaves.length);
  const islandRects = rects(scene.islands.length);
  const coreRects = rects(scene.coreGroups);
  const blockRects = rects(leaves.reduce((s, l) => s + l.blocks.length, 0));
  const tileX = new Float32Array(nodes.n);
  const tileY = new Float32Array(nodes.n);
  const bars: Bar[] = [];

  // ---- the core band
  const G = scene.coreGroups;
  const C = scene.coreWidth;
  const islandY = frame.band + frame.drop;
  const wrapped = frame.split < scene.islands.length;
  // Under the bar every row starts at one y; the row over it is mirrored there afterwards.
  const rowOf = (i: number) => (wrapped && i >= frame.split ? 1 : 0);
  let core: CoreShape | null = null;
  const groupY: number[] = [];
  let groupW = 0;
  let swPitch = 0;
  if (boxCore) {
    const trunkEndY: number[] = [];
    const coreBars: Rect[] = [];
    if (rails) {
      const lane = frame.pitch;
      for (let g = 0; g < G; g++) {
        const top = (G - 1 - g) * (C + RAIL_GROUP_GAP) * lane;
        groupY[g] = top;
        put(coreRects, g, 0, top, frame.width, C * lane);
        for (let c = 0; c < C; c++) {
          const y = top + c * lane + (lane * (1 - RAIL_FILL)) / 2;
          put(sw, scene.coreIds[g * C + c], 0, y, frame.width, lane * RAIL_FILL);
        }
        trunkEndY[g] = top + C * lane - (lane * (1 - RAIL_FILL)) / 2;
      }
    } else {
      groupW = (frame.width - (G - 1) * frame.boxGap) / G;
      swPitch = (groupW - 16) / C;
      const swW = Math.min(0.86 * swPitch, 12 * frame.pitch);
      const y = frame.strip;
      for (let g = 0; g < G; g++) {
        const x = g * (groupW + frame.boxGap);
        groupY[g] = 0;
        const first = x + 8 + (swPitch - swW) / 2;
        const span = (C - 1) * swPitch + swW;
        put(coreRects, g, first - 8, 0, span + 16, frame.band);
        for (let c = 0; c < C; c++) {
          put(sw, scene.coreIds[g * C + c], first + c * swPitch, y, swW, frame.pitch);
        }
        const bar = {
          x: first,
          y: y + frame.pitch,
          w: span,
          h: SPINE_BAR_H,
        };
        coreBars.push(bar);
        bars.push({ kind: "core", of: g, ...bar });
        trunkEndY[g] = bar.y;
      }
    }
    core = { mode: rails ? "rails" : "boxes", cores: coreRects, trunkEndY, bars: coreBars };
  }

  // ---- islands: spines, leaves, tiles
  const rows = [0, 1]
    .slice(0, wrapped ? 2 : 1)
    .map((r) => scene.islands.map((i) => i.index).filter((i) => rowOf(i) === r));
  const rowX = rows.map((list) => {
    const w = list.reduce((s, i) => s + shapes[i].width + frame.gap, -frame.gap);
    return frame.labelW + Math.max(0, frame.width - frame.labelW - w) / 2;
  });
  const cableIslands: CableIsland[] = [];
  const islandCells: IslandCells[] = [];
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
    rails,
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
  for (const island of scene.islands) {
    const shape = shapes[island.index];
    const width = shape.width;
    const alone = island.short && scene.hasMid;
    const r = rowOf(island.index);
    const islandH = alone ? frame.leafTop + shape.height + frame.title : frame.rowH[r];
    const x = rowX[r];
    const placed = placeIsland(places, island, specs[island.index], shape, {
      x,
      y: islandY,
      h: islandH,
      flip: wrapped && r === 0 ? frame.barY : NaN,
      leafTop: frame.leafTop,
      mesh: frame.mesh,
      title: frame.title,
      gap: frame.gap,
    });
    cableIslands.push(placed.cable);
    islandCells.push(placed.cell);
    rowX[r] = x + width + frame.gap;
  }

  // ---- a joint or the mesh bar: across the islands it joins
  if (scene.hasCore && !boxCore) {
    const id = scene.coreIds[0];
    const mids = scene.islands.map((i) => islandRects.x[i.index] + islandRects.w[i.index] / 2);
    const reach = 0.02 * frame.width;
    const x0 = Math.max(0, Math.min(...mids) - reach);
    const x1 = Math.min(frame.width, Math.max(...mids) + reach);
    const y = frame.barY - frame.barH / 2;
    put(sw, id, x0, y, x1 - x0, frame.barH);
    // What picks the bar: down to half way to the islands, and up to the other row or the top.
    const top = wrapped ? y - frame.drop / 2 : 0;
    put(coreRects, 0, x0, top, x1 - x0, y + frame.barH + frame.drop / 2 - top);
    const line =
      model.form[id] === FORM_MESH ? clamp(frame.barH / 8, 1.5, 7) : clamp(frame.barH / 4, 1.5, 9);
    // The mesh is two thin lines, a joint one: neither is a box.
    const at = model.form[id] === FORM_MESH ? [y, y + frame.barH - line] : [frame.barY - line / 2];
    for (const top of at) bars.push({ kind: "core", of: 0, x: x0, y: top, w: x1 - x0, h: line });
    core = { mode: "bar", cores: coreRects, trunkEndY: [y + frame.barH], bars: [] };
  }

  const { drops, dropOfNode } = dropsOf(places, specs);

  const cables = placeCables(scene, sw, cableIslands, core);
  const flipped = new Uint8Array(scene.islands.length);
  if (wrapped) {
    for (const i of rows[0]) flipped[i] = 1;
    mirror(scene, () => frame.barY, flipped, {
      sw,
      leafRects,
      islandRects,
      tileY,
      bars,
      cables,
      drops,
    });
  }

  // ---- bounds and the picker's grids
  const height = scene.hasCore ? frame.height : frame.rowH[0];

  const bounds: Rect = { x: 0, y: 0, w: Math.max(frame.width, 1), h: Math.max(height, 1) };
  const layout: StageLayout = {
    bounds,
    tileW: TILE_W,
    tileH: TILE_H,
    nodes: { x: tileX, y: tileY },
    switches: sw,
    leaves: leafRects,
    islands: islandRects,
    cores: coreRects,
    blocks: blockRects,
    bars,
    trunks: trunksOf(scene),
    cables,
    drops,
    flipped,
    headroom: 0,
    fitTilePx: scene.grouped ? FIT_TILE_PX_GROUPED : FIT_TILE_PX,
  };
  const cells: Cells = {
    tileW: TILE_W,
    tileH: TILE_H,
    gapX: metrics.gapX,
    gapIn: metrics.gapIn,
    gapY: metrics.gapY,
    islands: islandCells,
    leaves: leafCells,
    rows,
    core: core && {
      mode: core.mode,
      cut:
        core.mode === "bar"
          ? frame.barY + frame.barH / 2 + frame.drop / 2
          : frame.band + frame.drop / 2,
      from: wrapped ? frame.barY - frame.barH / 2 - frame.drop / 2 : 0,
      groupY,
      pitch: frame.pitch,
      groupX: 0,
      groupW: groupW + frame.boxGap,
      swX: 8,
      swPitch,
    },
    left: bounds.x,
    right: bounds.x + bounds.w,
    top: bounds.y,
    bottom: bounds.y + bounds.h,
    dropOfNode,
  };
  setCells(layout, cells);
  return layout;
}
