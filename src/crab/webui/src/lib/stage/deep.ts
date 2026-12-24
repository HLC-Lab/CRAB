// A tree deeper than core, islands and leaves, or uneven: nested titled frames. Each frame holds its
// switch row (boxes, one joint, or none) over its children; islands stand inside as on any machine.
// The top tier stands over everything. Picking goes down one frame at a time, as they grow on screen.

import {
  CABLE_LEAF_SPINE,
  FORM_BOX,
  hasBoxCore,
  type Scene,
  type SceneFrame,
} from "@/lib/fabricSceneModel";
import { setCells, type IslandCells, type LeafCells } from "./cells";
import type { StageView } from "./gl/types";
import { dropsOf, placeIsland, type Places } from "./layout";
import { placeCables, trunksOf, type CableIsland } from "./layoutCables";
import {
  SPINE_BAR_H,
  SPINE_H,
  SPINE_PITCH_MIN,
  TILE_H,
  TILE_W,
  fits,
  frontOf,
  islandSpecs,
  metricsOf,
  type IslandShape,
} from "./layoutShape";
import type { Bar, Rect, Rects, StageLayout } from "./types";
import type { StageTarget } from "./pick";

/** Between two things in a row, and round them inside their frame. */
const GAP = TILE_H * 1.1;
/** A frame's children are picked one by one once they are this big on screen, css px short side. */
const STEP_PX = 120;
/** The shape an island aims for: a little wider than tall. */
const ISLAND_ASPECT = 1.5;
/** The shape a frame's children are packed to. */
const FRAME_ASPECT = 1.8;

type Item = SceneFrame["items"][number];

interface Size {
  w: number;
  h: number;
}

interface Pack extends Size {
  /** Top left of each item, from the pack's own top left. */
  at: Array<{ x: number; y: number }>;
}

/** Items in rows of equal count, the count that shows them largest at this aspect. */
function pack(sizes: Size[], aspect: number): Pack {
  let best: Pack = { w: 0, h: 0, at: [] };
  let bestScale = -1;
  for (let per = 1; per <= sizes.length; per++) {
    const rows: Array<{ from: number; to: number; w: number; h: number }> = [];
    for (let from = 0; from < sizes.length; from += per) {
      const row = sizes.slice(from, from + per);
      rows.push({
        from,
        to: from + row.length,
        w: row.reduce((s, r) => s + r.w + GAP, -GAP),
        h: Math.max(...row.map((r) => r.h)),
      });
    }
    const w = Math.max(...rows.map((r) => r.w));
    const h = rows.reduce((s, r) => s + r.h + GAP, -GAP);
    const scale = Math.min(aspect / w, 1 / h);
    if (scale <= bestScale * (1 + 1e-9)) continue;
    bestScale = scale;
    const at: Pack["at"] = [];
    let y = 0;
    for (const row of rows) {
      let x = (w - row.w) / 2;
      for (let i = row.from; i < row.to; i++) {
        at[i] = { x, y };
        x += sizes[i].w + GAP;
      }
      y += row.h + GAP;
    }
    best = { w, h, at };
  }
  return best;
}

interface FrameSize extends Size {
  /** From the frame's top to its title's foot, to its switch row's foot, and to its children. */
  title: number;
  swTop: number;
  swH: number;
  inner: Pack;
  padX: number;
}

/** What the picker walks: the frames' boxes and the top tier's. */
export interface DeepCells {
  frames: Rects;
  /** Under this y the pointer is on the top tier; 0 without one. */
  coreFoot: number;
  /** The frames and islands that stand under the top. */
  top: Item[];
}

const DEEP = new WeakMap<StageLayout, DeepCells>();

export function deepCellsOf(layout: StageLayout): DeepCells {
  const cells = DEEP.get(layout);
  if (cells === undefined) throw new Error("this layout was not made by layoutDeep");
  return cells;
}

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

export function layoutDeep(scene: Scene, aspect: number): StageLayout {
  const stage = aspect > 0 && Number.isFinite(aspect) ? aspect : 2;
  const metrics = metricsOf(scene);
  const specs = islandSpecs(scene);
  const shapes = specs.map((spec): IslandShape => {
    const front = frontOf(spec, metrics);
    let best: IslandShape | null = null;
    let off = Infinity;
    for (const height of front.heights) {
      const shape = fits(front, height);
      if (shape === null) continue;
      const d = Math.abs(Math.log(shape.width / Math.max(1, shape.height) / ISLAND_ASPECT));
      if (d < off) [best, off] = [shape, d];
    }
    return best!;
  });
  const spined = specs.some((s) => s.spines > 0 || s.joint);
  const widest = Math.max(0, ...shapes.map((s) => s.width));
  const mesh = spined ? Math.max(18, Math.min(60, 0.06 * widest)) : 0;
  const leafTop = metrics.pad + (spined ? SPINE_H + SPINE_BAR_H + mesh : 0);
  // Room under an island's leaves for its name at the size it is read.
  const title = Math.max(metrics.blockRoom + 8, TILE_H * 2.4);
  const islandSize = (i: number): Size => ({
    w: shapes[i].width,
    h: leafTop + shapes[i].height + title,
  });

  const { frames, switches: model, leaves, nodes } = scene;
  const sizes: FrameSize[] = [];
  const sizeOf = (item: Item): Size =>
    "island" in item ? islandSize(item.island) : sizes[item.frame];
  // Children before parents: frames are listed parents first.
  for (let f = frames.length - 1; f >= 0; f--) {
    const frame = frames[f];
    const inner = pack(frame.items.map(sizeOf), FRAME_ASPECT);
    const row = frame.switches.length;
    const need = Math.max(inner.w, row * SPINE_PITCH_MIN);
    const head = Math.max(TILE_H * 1.6, 0.06 * inner.h);
    const swH = row > 0 ? Math.max(SPINE_H * 1.4, 0.035 * inner.h) : 0;
    const drop = row > 0 ? Math.max(GAP, 0.09 * inner.h) : 0;
    sizes[f] = {
      title: head,
      swTop: head,
      swH,
      inner,
      padX: GAP + (need - inner.w) / 2,
      w: need + 2 * GAP,
      h: head + swH + drop + inner.h + GAP,
    };
  }
  const under = topItems(scene);
  const main = pack(under.map(sizeOf), stage);
  const boxCore = hasBoxCore(scene);
  const G = scene.coreGroups;
  const C = scene.coreWidth;
  const width = Math.max(main.w, boxCore ? G * (C * SPINE_PITCH_MIN + 24) : 0);
  const coreH = scene.hasCore
    ? boxCore
      ? Math.max(SPINE_H * 1.6, 0.022 * main.h)
      : Math.max(SPINE_BAR_H * 2, 0.008 * main.h)
    : 0;
  const coreDrop = scene.hasCore ? Math.max(GAP * 2, 0.08 * main.h) : 0;
  const top = coreH + coreDrop;

  const sw = rects(model.n);
  const leafRects = rects(leaves.length);
  const islandRects = rects(scene.islands.length);
  const coreRects = rects(G);
  const frameRects = rects(frames.length);
  const blockRects = rects(leaves.reduce((s, l) => s + l.blocks.length, 0));
  const tileX = new Float32Array(nodes.n);
  const tileY = new Float32Array(nodes.n);
  const bars: Bar[] = [];
  const blockAt: number[] = [];
  let blocks = 0;
  for (const leaf of leaves) {
    blockAt[leaf.index] = blocks;
    blocks += leaf.blocks.length;
  }
  const leafCells: LeafCells[] = new Array(leaves.length);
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
  const cableIslands: CableIsland[] = new Array(scene.islands.length);
  const islandCells: IslandCells[] = new Array(scene.islands.length);

  const place = (item: Item, x: number, y: number): void => {
    if ("island" in item) {
      const i = item.island;
      const placed = placeIsland(places, scene.islands[i], specs[i], shapes[i], {
        x,
        y,
        h: islandSize(i).h,
        flip: NaN,
        leafTop,
        mesh,
        title,
        gap: GAP,
      });
      cableIslands[i] = placed.cable;
      islandCells[i] = placed.cell;
      return;
    }
    const frame = frames[item.frame];
    const size = sizes[item.frame];
    put(frameRects, item.frame, x, y, size.w, size.h);
    const row = frame.switches;
    const inner = size.w - 2 * GAP;
    if (row.length > 0 && model.form[row[0]] === FORM_BOX) {
      const pitch = inner / row.length;
      const w = Math.min(0.82 * pitch, Math.max(4 * SPINE_H, 2.2 * size.swH));
      row.forEach((s, j) => {
        put(sw, s, x + GAP + j * pitch + (pitch - w) / 2, y + size.swTop, w, size.swH);
      });
      const first = sw.x[row[0]];
      const span = sw.x[row[row.length - 1]] + w - first;
      // The boxes meet on a line under them: one row, one thing.
      bars.push({
        kind: "spine",
        of: firstIsland(scene, item.frame),
        x: first,
        y: y + size.swTop + size.swH,
        w: span,
        h: SPINE_BAR_H,
      });
    } else if (row.length > 0) {
      const joint = { x: x + GAP, y: y + size.swTop, w: inner, h: SPINE_BAR_H * 1.5 };
      put(sw, row[0], joint.x, joint.y, joint.w, joint.h);
      bars.push({ kind: "spine", of: firstIsland(scene, item.frame), ...joint });
    }
    const childTop = y + size.h - GAP - size.inner.h;
    frame.items.forEach((child, i) => {
      place(child, x + size.padX + size.inner.at[i].x, childTop + size.inner.at[i].y);
    });
  };
  under.forEach((item, i) => {
    place(item, (width - main.w) / 2 + main.at[i].x, top + main.at[i].y);
  });

  if (boxCore) {
    const boxGap = Math.max(8, 0.012 * width);
    const groupW = (width - (G - 1) * boxGap) / G;
    const pitch = groupW / C;
    const w = Math.min(0.86 * pitch, 6 * coreH);
    for (let g = 0; g < G; g++) {
      const x = g * (groupW + boxGap);
      for (let c = 0; c < C; c++) {
        put(sw, scene.coreIds[g * C + c], x + c * pitch + (pitch - w) / 2, 0, w, coreH);
      }
      const first = sw.x[scene.coreIds[g * C]];
      const span = sw.x[scene.coreIds[g * C + C - 1]] + w - first;
      put(coreRects, g, first - 8, -8, span + 16, coreH + 16);
      bars.push({ kind: "core", of: g, x: first, y: coreH, w: span, h: SPINE_BAR_H });
    }
  } else if (scene.hasCore) {
    const id = scene.coreIds[0];
    put(sw, id, 0, 0, width, coreH);
    put(coreRects, 0, 0, 0, width, coreH);
    bars.push({ kind: "core", of: 0, x: 0, y: coreH / 2, w: width, h: Math.max(2, coreH / 4) });
  }

  const { drops, dropOfNode } = dropsOf(places, specs);
  const cables = placeCables(scene, sw, cableIslands, null);
  routeLanes(scene, cables, islandRects, frameRects, under, top);
  const height = top + main.h;
  const bounds: Rect = { x: 0, y: boxCore ? -8 : 0, w: Math.max(width, 1), h: height + 8 };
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
    frames: frameRects,
    trunks: trunksOf(scene),
    cables,
    drops,
    flipped: new Uint8Array(scene.islands.length),
    headroom: 0,
    fitTilePx: 150,
  };
  setCells(layout, {
    tileW: TILE_W,
    tileH: TILE_H,
    gapX: metrics.gapX,
    gapIn: metrics.gapIn,
    gapY: metrics.gapY,
    islands: islandCells,
    leaves: leafCells,
    rows: [],
    core: null,
    left: bounds.x,
    right: bounds.x + bounds.w,
    top: bounds.y,
    bottom: bounds.y + bounds.h,
    dropOfNode,
  });
  DEEP.set(layout, {
    frames: frameRects,
    coreFoot: scene.hasCore ? coreH + coreDrop / 2 : 0,
    top: under,
  });
  return layout;
}

/**
 * A link to a thing in a later row of its frame goes down the gap beside it, not across what
 * stands above: the painter draws it to the gap, down the lane and into the switch.
 */
function routeLanes(
  scene: Scene,
  cables: StageLayout["cables"],
  islands: Rects,
  frames: Rects,
  under: Item[],
  topY: number,
): void {
  /** By switch: the lane's x and y, set for what stands below a first row. */
  const lanes = new Map<number, [number, number]>();
  const boxOf = (item: Item): [Rects, number] =>
    "island" in item ? [islands, item.island] : [frames, item.frame];
  const rows = (items: Item[], above: number) => {
    const first = Math.min(...items.map((item) => boxOf(item)[0].y[boxOf(item)[1]]));
    // The lanes that cross nothing: beside and between the things of the first row.
    const gaps: number[] = [];
    for (const item of items) {
      const [r, i] = boxOf(item);
      if (r.y[i] <= first + 1) gaps.push(r.x[i] - GAP / 2, r.x[i] + r.w[i] + GAP / 2);
    }
    for (const item of items) {
      const [r, i] = boxOf(item);
      if (r.y[i] <= first + 1) continue;
      const mid = r.x[i] + r.w[i] / 2;
      const x = gaps.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
      const lane: [number, number] = [x, Math.max(above, first - GAP / 2)];
      const own =
        "frame" in item
          ? scene.frames[item.frame].switches
          : [...scene.islands[item.island].spines, scene.islands[item.island].bus];
      const exit = "island" in item ? scene.islands[item.island].exit : -1;
      for (const s of [...own, exit]) if (s >= 0) lanes.set(s, lane);
    }
  };
  rows(under, topY - GAP);
  for (const frame of scene.frames) rows(frame.items, frames.y[frame.index]);
  for (let c = 0; c < scene.cables.n; c++) {
    if (scene.cables.kind[c] === CABLE_LEAF_SPINE) continue;
    const lane = lanes.get(scene.cables.a[c]);
    if (lane === undefined) continue;
    cables.laneTrunkX[c] = cables.lanePortX[c] = lane[0];
    cables.upper.trunkX[c] = cables.upper.pairX[c] = cables.upper.portX[c] = lane[0];
    cables.laneY[c] = lane[1];
  }
}

/** What stands under the top tier: the frames without a parent and the islands in none. */
function topItems(scene: Scene): Item[] {
  const held = new Set<number>();
  for (const frame of scene.frames) {
    for (const item of frame.items) if ("island" in item) held.add(item.island);
  }
  const items: Item[] = scene.frames.filter((f) => f.parent < 0).map((f) => ({ frame: f.index }));
  for (const island of scene.islands) {
    if (!held.has(island.index)) items.push({ island: island.index });
  }
  return items;
}

/** The first island inside a frame: its bars light with it. */
function firstIsland(scene: Scene, f: number): number {
  const item = scene.frames[f].items[0];
  return "island" in item ? item.island : firstIsland(scene, item.frame);
}

/** The thing under a world point down to an island, which the caller then reads as usual. */
export type DeepHit = { target: StageTarget } | { island: number } | null;

export function pickDeep(
  layout: StageLayout,
  scene: Scene,
  view: StageView,
  x: number,
  y: number,
  deep: boolean,
): DeepHit {
  const cells = deepCellsOf(layout);
  if (y < cells.coreFoot) {
    if (!hasBoxCore(scene)) return { target: { kind: "cores", of: 0 } };
    const at = nearest(layout.switches, Array.from(scene.coreIds), x, y);
    const g = scene.switches.group[at];
    return { target: deep ? { kind: "switch", sw: at } : { kind: "cores", of: g } };
  }
  const boxOf = (item: Item): [Rects, number] =>
    "island" in item ? [layout.islands, item.island] : [cells.frames, item.frame];
  let items = cells.top;
  for (;;) {
    // The nearest child takes the point: the gaps between them answer too.
    let best = items[0];
    let off = Infinity;
    for (const item of items) {
      const d = distance(...boxOf(item), x, y);
      if (d < off) [best, off] = [item, d];
    }
    if ("island" in best) return { island: best.island };
    const frame = scene.frames[best.frame];
    const r = cells.frames;
    const row = frame.switches;
    if (row.length > 0 && y < layout.switches.y[row[0]] + layout.switches.h[row[0]] + SPINE_BAR_H) {
      if (y >= layout.switches.y[row[0]] - SPINE_BAR_H) {
        return { target: { kind: "switch", sw: nearest(layout.switches, row, x, y) } };
      }
    }
    // One step further in only once the things in it are big enough to aim at.
    const short = Math.min(
      ...frame.items.map((item) => {
        const [boxes, i] = boxOf(item);
        return Math.min(boxes.w[i], boxes.h[i]);
      }),
    );
    const inside =
      x >= r.x[best.frame] &&
      x <= r.x[best.frame] + r.w[best.frame] &&
      y >= r.y[best.frame] &&
      y <= r.y[best.frame] + r.h[best.frame];
    if (!deep && (short * view.k < STEP_PX || !inside)) {
      return { target: { kind: "group", group: frame.group } };
    }
    items = frame.items;
  }
}

/** How far a point is from a box, 0 inside. */
function distance(r: Rects, i: number, x: number, y: number): number {
  const dx = Math.max(r.x[i] - x, 0, x - r.x[i] - r.w[i]);
  const dy = Math.max(r.y[i] - y, 0, y - r.y[i] - r.h[i]);
  return Math.hypot(dx, dy);
}

function nearest(r: Rects, ids: number[], x: number, y: number): number {
  let best = ids[0];
  let off = Infinity;
  for (const i of ids) {
    const d = distance(r, i, x, y);
    if (d < off) [best, off] = [i, d];
  }
  return best;
}
