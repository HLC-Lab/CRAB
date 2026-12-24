// A torus or a mesh, up to six axes: nodes stand by their coordinates, so neighbours touch. The first
// two axes are the columns and rows of a plane, the third counts the planes, and any further ("inner")
// axes make a small block of nodes, a unit, that stands for one place in the plane. A ring is a loop
// in two rows. Neighbours are computed from the coordinates when asked for, never stored.

import type { FabricIndex } from "@/lib/fabricIndex";
import type { Scene } from "@/lib/fabricSceneModel";
import { setCells } from "./cells";
import type { StageTarget } from "./pick";
import type { StageView } from "./gl/types";
import { TILE_H, TILE_W } from "./layoutShape";
import type { Rect, Rects, StageLayout, Tier } from "./types";

/** The coordinates a fabric declares, as the payload gives them. */
export interface GridInput {
  dims: number[];
  wrap: boolean | boolean[];
  at: Record<string, number[]>;
}

export const AXIS_NAMES = ["x", "y", "z", "a", "b", "c"];
export const MAX_DIMS = AXIS_NAMES.length;

export interface SceneGrid {
  dims: number[];
  wrap: boolean[];
  /** Columns and rows of a plane, in places; a unit stands at each. */
  cols: number;
  rows: number;
  planes: number;
  /** Nodes across and down a unit; 1 by 1 without inner axes. */
  unitCols: number;
  unitRows: number;
  /** A ring: one axis, folded into two rows. */
  loop: boolean;
  /** Linear coordinate (row-major over `dims`) of each scene node. */
  slot: Int32Array;
  /** Scene node at each linear coordinate, -1 where the grid has no node. */
  nodeAt: Int32Array;
}

const product = (list: number[]) => list.reduce((p, v) => p * v, 1);

/** A place in a list of axes, row-major: the last changes fastest. */
function encode(c: ArrayLike<number>, dims: number[]): number {
  let at = 0;
  for (let d = 0; d < dims.length; d++) at = at * dims[d] + c[d];
  return at;
}

export function decode(at: number, dims: number[], into: number[] = []): number[] {
  for (let d = dims.length - 1; d >= 0; d--) {
    into[d] = at % dims[d];
    at = Math.floor(at / dims[d]);
  }
  into.length = dims.length;
  return into;
}

/** The inner axes (past the third) split into columns and rows by turns, so both grow alike. */
function inner(dims: number[]): { cols: number; rows: number } {
  const own = dims.slice(3);
  return {
    cols: product(own.filter((_, i) => i % 2 === 0)),
    rows: product(own.filter((_, i) => i % 2 === 1)),
  };
}

/** Where a node with these coordinates stands inside its unit: each axis a mixed-radix digit. */
function innerPlace(c: ArrayLike<number>, dims: number[]): [number, number] {
  let col = 0;
  let row = 0;
  for (let d = 3; d < dims.length; d++) {
    if ((d - 3) % 2 === 0) col = col * dims[d] + c[d];
    else row = row * dims[d] + c[d];
  }
  return [col, row];
}

/** A ring's place: the first half runs along the top, the second back along the bottom. */
function loopPlace(x: number, n: number): [number, number] {
  const top = Math.ceil(n / 2);
  return x < top ? [x, 0] : [n - 1 - x, 1];
}

function loopAt(col: number, row: number, n: number): number {
  const top = Math.ceil(n / 2);
  return row === 0 ? Math.min(col, top - 1) : n - 1 - Math.min(col, n - top - 1);
}

/** Why these coordinates cannot be drawn, or null. */
export function gridFault(input: GridInput, hosts: string[]): string | null {
  const { dims, at } = input;
  if (dims.length < 1 || dims.length > MAX_DIMS || !dims.every((d) => d >= 1)) {
    return "the grid needs 1 to 6 sizes";
  }
  if (!hosts.some((h) => at[h] !== undefined)) return "no host has a position on the grid";
  return null;
}

const EMPTY = () => new Int32Array(0);

/** The scene of a grid: every node with a position, no switches and no cables. */
export function gridScene(index: FabricIndex, input: GridInput, kind: string): Scene {
  const dims = input.dims.slice(0, MAX_DIMS);
  const wraps =
    typeof input.wrap === "boolean" ? dims.map(() => input.wrap as boolean) : input.wrap;
  const hosts: number[] = [];
  const slots: number[] = [];
  const size = product(dims);
  const taken = new Int32Array(size).fill(-1);
  let lost = 0;
  index.hosts.forEach((host, h) => {
    const c = input.at[host];
    const fits = c !== undefined && dims.every((d, i) => c[i] >= 0 && c[i] < d);
    const slot = fits ? encode(c, dims) : -1;
    if (slot < 0 || taken[slot] >= 0) {
      lost++;
      return;
    }
    taken[slot] = hosts.length;
    hosts.push(h);
    slots.push(slot);
  });
  const n = hosts.length;
  const loop = dims.length === 1 && dims[0] >= 6;
  const unit = inner(dims);
  const grid: SceneGrid = {
    dims,
    wrap: dims.map((_, i) => wraps[i] ?? false),
    cols: loop ? Math.ceil(dims[0] / 2) : dims[0],
    rows: loop ? 2 : (dims[1] ?? 1),
    planes: dims[2] ?? 1,
    unitCols: unit.cols,
    unitRows: unit.rows,
    loop,
    slot: Int32Array.from(slots),
    nodeAt: taken,
  };
  const group = n > 0 ? index.leafOf[hosts[0]] : -1;
  const notes = lost > 0 ? [`${lost} hosts have no free position on the grid`] : [];
  return {
    kind,
    flat: true,
    small: false,
    hasCore: false,
    mesh: null,
    hasMid: false,
    hasLeafSwitch: false,
    supported: true,
    grouped: false,
    hardware: null,
    coreGroups: 0,
    coreWidth: 0,
    coreIds: EMPTY(),
    islands: [],
    // One stand-in for all: no leaf is drawn, but what reads a node's leaf finds one.
    leaves: [
      {
        index: 0,
        group,
        id: index.groups[group]?.id ?? "grid",
        island: 0,
        kind: -1,
        switchId: -1,
        nodeStart: 0,
        nodeEnd: n,
        cols: grid.cols * grid.unitCols,
        rows: grid.rows * grid.unitRows,
        up: 0,
        blocks: [],
      },
    ],
    switches: {
      n: 0,
      tier: new Uint8Array(0),
      island: EMPTY(),
      group: EMPTY(),
      index: EMPTY(),
      kind: new Int16Array(0),
      form: new Uint8Array(0),
      up: EMPTY(),
      dn: EMPTY(),
    },
    nodes: {
      n,
      leaf: new Int32Array(n),
      col: new Int32Array(n),
      row: new Int32Array(n),
      block: new Int32Array(n),
      host: Int32Array.from(hosts),
    },
    nodeCables: { n: 0, sw: EMPTY(), node: EMPTY(), slot: EMPTY(), derived: new Uint8Array(0) },
    cables: {
      n: 0,
      a: EMPTY(),
      b: EMPTY(),
      kind: new Uint8Array(0),
      slotA: EMPTY(),
      slotB: EMPTY(),
      derived: new Uint8Array(0),
      counted: new Uint8Array(0),
      partner: EMPTY(),
      pair: EMPTY(),
      island: EMPTY(),
      group: EMPTY(),
    },
    pairs: {
      n: 0,
      a: EMPTY(),
      b: EMPTY(),
      count: EMPTY(),
      kind: new Uint8Array(0),
      island: EMPTY(),
      group: EMPTY(),
    },
    ribbons: { n: 0, island: EMPTY(), group: EMPTY(), count: EMPTY() },
    adj: {
      upStart: new Int32Array(1),
      upList: EMPTY(),
      dnStart: new Int32Array(1),
      dnList: EMPTY(),
    },
    unwiredCores: [],
    notes,
    index,
    labelOf: () => "",
    hostOf: (node) => index.hosts[hosts[node]],
    frames: [],
    grid,
  };
}

/** Sizes in world units. */
const GAP = TILE_H * 0.16;
const UNIT_GAP = TILE_H * 0.55;

/** The geometry of a grid, the sums behind the layout and the picker. */
export interface GridPlan {
  unitW: number;
  unitH: number;
  planeW: number;
  planeH: number;
  /** Planes side by side, and how far apart their left and top edges are. */
  across: number;
  stepX: number;
  stepY: number;
  /** Above each plane: its name. */
  title: number;
}

const PLANS = new WeakMap<StageLayout, GridPlan>();

export function gridPlanOf(layout: StageLayout): GridPlan {
  const plan = PLANS.get(layout);
  if (plan === undefined) throw new Error("this layout was not made by layoutGrid");
  return plan;
}

function planOf(grid: SceneGrid, aspect: number): GridPlan {
  // A grid of places without inner axes keeps the small tile gap between them.
  const nested = grid.unitCols * grid.unitRows > 1;
  const between = nested ? UNIT_GAP : GAP;
  const unitW = grid.unitCols * (TILE_W + GAP) - GAP;
  const unitH = grid.unitRows * (TILE_H + GAP) - GAP;
  const planeW = grid.cols * (unitW + between) - between;
  const planeH = grid.rows * (unitH + between) - between;
  const P = grid.planes;
  const gap = P > 1 ? Math.max(TILE_H * 2, 0.04 * Math.min(planeW, planeH)) : 0;
  const title = P > 1 ? Math.max(TILE_H * 0.55, 0.05 * planeH) : 0;
  let across = 1;
  let best = -1;
  for (let a = 1; a <= P; a++) {
    const down = Math.ceil(P / a);
    const w = a * (planeW + gap) - gap;
    const h = down * (planeH + title + gap) - gap;
    const scale = Math.min(aspect / w, 1 / h);
    if (scale > best * (1 + 1e-9)) [best, across] = [scale, a];
  }
  return {
    unitW,
    unitH,
    planeW,
    planeH,
    across,
    stepX: planeW + gap,
    stepY: planeH + title + gap,
    title,
  };
}

const rects = (n: number): Rects => ({
  n,
  x: new Float32Array(n),
  y: new Float32Array(n),
  w: new Float32Array(n),
  h: new Float32Array(n),
});

function placeIn(grid: SceneGrid, c: ArrayLike<number>): [number, number, number] {
  if (grid.loop) {
    const [col, row] = loopPlace(c[0], grid.dims[0]);
    return [col, row, 0];
  }
  return [c[0], grid.dims.length > 1 ? c[1] : 0, grid.dims.length > 2 ? c[2] : 0];
}

/** The box of the unit at a place (`col`, `row`) of a plane. */
export function unitRect(
  layout: StageLayout,
  grid: SceneGrid,
  plane: number,
  col: number,
  row: number,
): Rect {
  const p = gridPlanOf(layout);
  const between = grid.unitCols * grid.unitRows > 1 ? UNIT_GAP : GAP;
  return {
    x: (plane % p.across) * p.stepX + col * (p.unitW + between),
    y: Math.floor(plane / p.across) * p.stepY + p.title + row * (p.unitH + between),
    w: p.unitW,
    h: p.unitH,
  };
}

export function planeRect(layout: StageLayout, plane: number): Rect {
  return {
    x: layout.islands.x[plane],
    y: layout.islands.y[plane],
    w: layout.islands.w[plane],
    h: layout.islands.h[plane],
  };
}

/** A unit's number in a scene: plane, then row, then column. */
export function unitId(grid: SceneGrid, plane: number, col: number, row: number): number {
  return (plane * grid.rows + row) * grid.cols + col;
}

export function unitPlace(
  grid: SceneGrid,
  id: number,
): { plane: number; col: number; row: number } {
  const col = id % grid.cols;
  const rest = Math.floor(id / grid.cols);
  return { plane: Math.floor(rest / grid.rows), col, row: rest % grid.rows };
}

export function layoutGrid(scene: Scene, aspect: number): StageLayout {
  const grid = scene.grid!;
  const stage = aspect > 0 && Number.isFinite(aspect) ? aspect : 2;
  const plan = planOf(grid, stage);
  const P = grid.planes;
  const frames = rects(P);
  const pad = P > 1 ? Math.min(plan.title * 0.3, TILE_H * 0.8) : TILE_H * 0.3;
  const down = Math.ceil(P / plan.across);
  const width = Math.min(P, plan.across) * plan.stepX - (plan.stepX - plan.planeW);
  const height = down * plan.stepY - (plan.stepY - plan.planeH - plan.title);
  if (P > 1) {
    for (let z = 0; z < P; z++) {
      frames.x[z] = (z % plan.across) * plan.stepX - pad;
      frames.y[z] = Math.floor(z / plan.across) * plan.stepY;
      frames.w[z] = plan.planeW + 2 * pad;
      frames.h[z] = plan.planeH + plan.title + pad;
    }
  }
  const nodes = scene.nodes;
  const tileX = new Float32Array(nodes.n);
  const tileY = new Float32Array(nodes.n);
  const between = grid.unitCols * grid.unitRows > 1 ? UNIT_GAP : GAP;
  const units = grid.dims.length > 3 ? grid.cols * grid.rows * P : 0;
  const boxes = rects(units);
  const c: number[] = [];
  for (let n = 0; n < nodes.n; n++) {
    decode(grid.slot[n], grid.dims, c);
    const [col, row, plane] = placeIn(grid, c);
    const [ic, ir] = innerPlace(c, grid.dims);
    tileX[n] =
      (plane % plan.across) * plan.stepX + col * (plan.unitW + between) + ic * (TILE_W + GAP);
    tileY[n] =
      Math.floor(plane / plan.across) * plan.stepY +
      plan.title +
      row * (plan.unitH + between) +
      ir * (TILE_H + GAP);
    nodes.col[n] = col * grid.unitCols + ic;
    nodes.row[n] = row * grid.unitRows + ir;
  }
  const edge = units > 0 ? GAP * 1.2 : 0;
  for (let u = 0; u < units; u++) {
    const { plane, col, row } = unitPlace(grid, u);
    boxes.x[u] = (plane % plan.across) * plan.stepX + col * (plan.unitW + between) - edge;
    boxes.y[u] =
      Math.floor(plane / plan.across) * plan.stepY +
      plan.title +
      row * (plan.unitH + between) -
      edge;
    boxes.w[u] = plan.unitW + 2 * edge;
    boxes.h[u] = plan.unitH + 2 * edge;
  }
  const none = () => new Float32Array(0);
  const ends = () => ({
    trunkX: none(),
    trunkY: none(),
    pairX: none(),
    pairY: none(),
    portX: none(),
    portY: none(),
  });
  const bounds: Rect = {
    x: P > 1 ? -pad : 0,
    y: 0,
    w: width + (P > 1 ? 2 * pad : 0),
    h: height + (P > 1 ? pad : 0),
  };
  const layout: StageLayout = {
    bounds,
    tileW: TILE_W,
    tileH: TILE_H,
    nodes: { x: tileX, y: tileY },
    switches: rects(0),
    leaves: rects(0),
    islands: P > 1 ? frames : rects(0),
    cores: rects(0),
    blocks: boxes,
    bars: [],
    trunks: [],
    cables: {
      lower: ends(),
      upper: ends(),
      laneTrunkX: none(),
      lanePortX: none(),
      laneY: none(),
      trunk: new Int32Array(0),
    },
    drops: { portX: none(), portY: none(), laneX: none(), tileX: none(), tileY: none() },
    flipped: new Uint8Array(0),
    headroom: 0,
    fitTilePx: 150,
  };
  PLANS.set(layout, plan);
  setCells(layout, {
    tileW: TILE_W,
    tileH: TILE_H,
    gapX: GAP,
    gapIn: GAP,
    gapY: GAP,
    islands: [],
    leaves: [],
    rows: [],
    core: null,
    left: bounds.x,
    right: bounds.x + bounds.w,
    top: bounds.y,
    bottom: bounds.y + bounds.h,
    dropOfNode: new Int32Array(nodes.n).fill(-1),
  });
  return layout;
}

/** A target under 24 css px is picked through the thing round it. */
const UNIT_FROM = 30;
/** Node tiles this wide are picked themselves. */
const NODE_FROM = 20;

/** What the pointer picks: a plane, a unit or a node, by what is big enough to aim at. */
export function pickGrid(
  layout: StageLayout,
  scene: Scene,
  view: StageView,
  px: number,
  py: number,
  tier: Tier,
  deep: boolean,
): StageTarget | null {
  const grid = scene.grid!;
  const plan = gridPlanOf(layout);
  const x = (px - view.x) / view.k;
  const y = (py - view.y) / view.k;
  const b = layout.bounds;
  if (x < b.x || x >= b.x + b.w || y < b.y || y > b.y + b.h) return null;
  const P = grid.planes;
  const gapX = plan.stepX - plan.planeW;
  const gapY = plan.stepY - plan.planeH - plan.title;
  const col = Math.max(0, Math.min(plan.across - 1, Math.floor((x + gapX / 2) / plan.stepX)));
  const down = Math.ceil(P / plan.across);
  const row = Math.max(0, Math.min(down - 1, Math.floor((y + gapY / 2) / plan.stepY)));
  const plane = row * plan.across + col;
  if (plane >= P) return null;
  const nested = grid.unitCols * grid.unitRows > 1;
  const between = nested ? UNIT_GAP : GAP;
  const lx = x - col * plan.stepX;
  const ly = y - row * plan.stepY - plan.title;
  const nodePx = layout.tileW * view.k;
  const unitPx = Math.min(plan.unitW, plan.unitH) * view.k;
  const single = P === 1 && !nested;
  if (!deep && !single && tier !== "node" && tier !== "part" && nodePx < NODE_FROM) {
    if (nested && unitPx >= UNIT_FROM) return unitAt(grid, plan, plane, lx, ly, between);
    if (P > 1) return { kind: "plane", of: plane };
    return unitAt(grid, plan, plane, lx, ly, between);
  }
  const u = unitAt(grid, plan, plane, lx, ly, between);
  if (u.kind !== "unit") return u;
  const at = unitPlace(grid, u.of);
  const ox = lx - at.col * (plan.unitW + between);
  const oy = ly - at.row * (plan.unitH + between);
  const ic = Math.max(0, Math.min(grid.unitCols - 1, Math.floor((ox + GAP / 2) / (TILE_W + GAP))));
  const ir = Math.max(0, Math.min(grid.unitRows - 1, Math.floor((oy + GAP / 2) / (TILE_H + GAP))));
  const node = nodeAtPlace(grid, at.plane, at.col, at.row, ic, ir);
  return node < 0 ? u : { kind: "node", node: scene.nodes.host[node] };
}

function unitAt(
  grid: SceneGrid,
  plan: GridPlan,
  plane: number,
  lx: number,
  ly: number,
  between: number,
): StageTarget {
  const col = Math.floor((lx + between / 2) / (plan.unitW + between));
  const row = Math.floor((ly + between / 2) / (plan.unitH + between));
  const at = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
  return { kind: "unit", of: unitId(grid, plane, at(col, grid.cols), at(row, grid.rows)) };
}

/** The coordinates of the nodes of a place, then the scene node there, -1 for none. */
function nodeAtPlace(
  grid: SceneGrid,
  plane: number,
  col: number,
  row: number,
  ic: number,
  ir: number,
): number {
  const { dims } = grid;
  const c = dims.map(() => 0);
  if (grid.loop) c[0] = loopAt(col, row, dims[0]);
  else {
    c[0] = col;
    if (dims.length > 1) c[1] = row;
    if (dims.length > 2) c[2] = plane;
  }
  // The inner digits back from the unit's column and row, fastest last.
  let cols = ic;
  let rows = ir;
  for (let d = dims.length - 1; d >= 3; d--) {
    if ((d - 3) % 2 === 0) {
      c[d] = cols % dims[d];
      cols = Math.floor(cols / dims[d]);
    } else {
      c[d] = rows % dims[d];
      rows = Math.floor(rows / dims[d]);
    }
  }
  return grid.nodeAt[encode(c, dims)];
}

/** The scene nodes of a unit, or of a whole plane. */
export function cellNodes(scene: Scene, target: StageTarget): number[] {
  const grid = scene.grid!;
  if (target.kind !== "unit" && target.kind !== "plane") return [];
  const at = target.kind === "unit" ? unitPlace(grid, target.of) : null;
  const plane = at === null ? (target as { of: number }).of : at.plane;
  const cells: Array<[number, number]> = [];
  if (at !== null) cells.push([at.col, at.row]);
  else {
    for (let row = 0; row < grid.rows; row++) {
      for (let col = 0; col < grid.cols; col++) cells.push([col, row]);
    }
  }
  const out = new Set<number>();
  for (const [col, row] of cells) {
    for (let ir = 0; ir < grid.unitRows; ir++) {
      for (let ic = 0; ic < grid.unitCols; ic++) {
        const n = nodeAtPlace(grid, plane, col, row, ic, ir);
        if (n >= 0) out.add(n);
      }
    }
  }
  return [...out];
}

export interface Neighbour {
  node: number;
  axis: number;
  /** The link goes round from one end of the axis to the other. */
  round: boolean;
}

/** The nodes one link away, wrap links included. */
export function neighbours(scene: Scene, node: number): Neighbour[] {
  const grid = scene.grid!;
  const c = decode(grid.slot[node], grid.dims);
  const found = new Map<number, Neighbour>();
  grid.dims.forEach((size, d) => {
    for (const step of [-1, 1]) {
      let v = c[d] + step;
      const round = v < 0 || v >= size;
      if (round) {
        // Two places are linked once: going round is the same pair again.
        if (!grid.wrap[d] || size <= 2) continue;
        v = (v + size) % size;
      }
      const keep = c[d];
      c[d] = v;
      const other = grid.nodeAt[encode(c, grid.dims)];
      c[d] = keep;
      if (other >= 0 && other !== node && !found.has(other)) {
        found.set(other, { node: other, axis: d, round });
      }
    }
  });
  return [...found.values()];
}

/** Where on a tile its links meet, as shares of its width and height. */
const LINK_AT = [0.84, 0.8];

/** Values per line piece: x0, y0, x1, y1, the node it ends at, and 1 when it crosses planes. */
export const LINK_VALUES = 6;

/** Line pieces from a node to its neighbours in world units, `LINK_VALUES` a piece. */
export function gridLinks(scene: Scene, layout: StageLayout, node: number): number[] {
  const grid = scene.grid!;
  const { x, y } = layout.nodes;
  // Lines meet low and to the right of a tile, clear of its name and its job.
  const cx = (n: number) => x[n] + layout.tileW * LINK_AT[0];
  const cy = (n: number) => y[n] + layout.tileH * LINK_AT[1];
  const out: number[] = [];
  const reach = TILE_H * 0.55;
  for (const nb of neighbours(scene, node)) {
    // Round the rows or columns of a plane: a stub out of each end, not a line across everything.
    if (nb.round && nb.axis < 2 && !grid.loop) {
      for (const n of [node, nb.node]) {
        const other = n === node ? nb.node : node;
        const dx = nb.axis === 0 ? Math.sign(cx(n) - cx(other)) : 0;
        const dy = nb.axis === 1 ? Math.sign(cy(n) - cy(other)) : 0;
        // Out past the edge of the tile on that side.
        const ex = cx(n) + dx * (layout.tileW * (dx > 0 ? 1 - LINK_AT[0] : LINK_AT[0]) + reach);
        const ey = cy(n) + dy * (layout.tileH * (dy > 0 ? 1 - LINK_AT[1] : LINK_AT[1]) + reach);
        out.push(cx(n), cy(n), ex, ey, nb.node, 0);
      }
      continue;
    }
    // A link to another plane runs over the machine: dashed, so it does not read as a row.
    const across = nb.axis === 2 ? 1 : 0;
    out.push(cx(node), cy(node), cx(nb.node), cy(nb.node), nb.node, across);
  }
  return out;
}

/** "x 3 · y 4 · z 0", the coordinates of a node; past three axes "3, 4, 0 · 1, 2, 0". */
export function positionText(grid: SceneGrid, node: number): string {
  const c = decode(grid.slot[node], grid.dims);
  if (c.length <= 3) return c.map((v, d) => `${AXIS_NAMES[d]} ${v}`).join(" · ");
  return `${c.slice(0, 3).join(", ")} · ${c.slice(3).join(", ")}`;
}

/** "4 × 4 × 4 torus", "8 × 8 mesh" or "ring of 16". */
export function shapeText(grid: SceneGrid): string {
  const dims = grid.dims.join(" × ");
  const wraps = grid.dims.map((size, d) => size > 2 && grid.wrap[d]);
  const all = grid.wrap.every(Boolean);
  if (grid.dims.length === 1) {
    return all ? `ring of ${dims}` : `line of ${dims}`;
  }
  if (all) return `${dims} torus`;
  if (!grid.wrap.some(Boolean)) return `${dims} mesh`;
  const on = AXIS_NAMES.filter((_, d) => wraps[d]).join(", ");
  return `${dims} grid, wraps on ${on}`;
}

/** Sorted host indices as half-open ranges, as a selection takes them. */
export function rangesOfList(sorted: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const h of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === h) last[1] = h + 1;
    else out.push([h, h + 1]);
  }
  return out;
}

/** The node one step along an axis, round the end where the axis wraps; null past an open end. */
export function gridStep(scene: Scene, node: number, axis: number, step: number): number | null {
  const grid = scene.grid!;
  if (axis >= grid.dims.length) return null;
  const c = decode(grid.slot[node], grid.dims);
  const size = grid.dims[axis];
  let v = c[axis] + Math.sign(step);
  if (v < 0 || v >= size) {
    if (!grid.wrap[axis]) return null;
    v = (v + size) % size;
  }
  c[axis] = v;
  const found = grid.nodeAt[encode(c, grid.dims)];
  return found < 0 ? null : found;
}
