// The fabric layout engine: world-space geometry for the canvas map. Pure: no Vue, no DOM, no
// drawing. It turns the fabric index (plus an optional layout hint, links and torus coordinates)
// into rects for groups, a typed-array position per node, cables, and a hit test. One world
// unit is one node; x grows right, y grows down, everything lives in `[0, world.w] x [0, world.h]`.
//
// Design rules (round 3 of the fabric map): every leaf is a STAR. A leaf is a bar with one port
// per node and each node has its own short cable from its own port (`nodeCable`); the leaf has
// one heavier uplink to its parent group's switch. The strategy follows the data:
//   coords            -> "lattice": nodes on a grid, one panel per plane of the third dimension
//   dragonfly / global links, several root groups (or one root with several children)
//                     -> "ring": those groups on a circle, global links as bowed chords
//   every root is a leaf (or there are no groups) -> "flat": one block of nodes
//   otherwise         -> "tree": cells then leaves, uneven groups welcome

import type { FabricIndex } from "@/lib/fabricIndex";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Strategy = "flat" | "tree" | "ring" | "lattice";
export type CableKind = "uplink" | "local" | "global" | "torus";
/** Which layer the zoom level draws: groups as tiles, leaves and uplinks, or nodes with their cables. */
export type Lod = "machine" | "cell" | "leaf";

export interface LayoutInput {
  index: FabricIndex;
  hint?: "tree" | "flat" | "dragonfly" | "torus";
  /** `a` and `b` are group ids or host names. */
  links?: { a: string; b: string; kind: CableKind; mult?: number }[];
  /** `at` is keyed by host name; only the first three dimensions are drawn. */
  coords?: { dims: number[]; wrap: boolean | boolean[]; at: Record<string, number[]> };
}

export interface LayoutGroup extends Rect {
  /** Index into `index.groups`: `layout.groups[g]` describes `index.groups[g]`. */
  index: number;
  id: string;
  level: number;
  parent: number;
  children: number[];
  leaf: boolean;
  /** Drawn as a frame (a cell) as opposed to the bare root of a tree. */
  framed: boolean;
  /** False for groups the strategy does not draw (the lattice has no group blocks). */
  placed: boolean;
  /** The switch: a leaf's bar with its ports, or a group's switch bar; null when there is none. */
  bar: Rect | null;
  /** Leaf only: the leaf's nodes are `layout.leafNodes[nodeStart .. nodeStart + nodeCount)`. */
  nodeStart: number;
  nodeCount: number;
  /** Leaf only: one port per node. */
  portCount: number;
}

/** The heading of one block of kids of a group that holds kids of several documented kinds. */
export interface LayoutSection extends Rect {
  /** The group the kids belong to. */
  group: number;
  /** "GPU island · 7": the kind's name and how many of it. */
  label: string;
}

export interface LayoutCable {
  kind: CableKind;
  /** Group ids (uplink, local, global) or host names (torus). */
  from: string;
  to: string;
  /** The ends: `from` side first. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Corners between the ends as flat x, y pairs (uplinks run along a rail), from `from` to `to`. */
  via?: number[];
  /** Quadratic control point of a curve (global links bow towards the ring centre, local arcs rise). */
  ctrl?: [number, number];
  mult: number;
  /** Torus cable closing a dimension: the renderer draws it as two short stubs. */
  wrap?: boolean;
  /** Torus cable: the dimension it runs along. */
  dim?: number;
}

export interface LodThresholds {
  /** From this zoom scale (pixels per world unit) on, leaves and uplinks are drawn. */
  cell: number;
  /** From this scale on, nodes, ports and node cables are drawn. */
  leaf: number;
}

export interface FabricLayout {
  strategy: Strategy;
  world: { w: number; h: number };
  /** One entry per `index.groups`, same order. */
  groups: LayoutGroup[];
  /** Groups drawn as tiles at machine level; empty when there is nothing to tile. */
  tiles: number[];
  /** Top of the group tree as laid out (the sole root, or every root): hit testing starts here. */
  roots: number[];
  nodeCount: number;
  /** Node centres, indexed like `index.hosts`. */
  nodeX: Float32Array;
  nodeY: Float32Array;
  /** The port each node's cable starts from; NaN for a node with no switch bar. */
  portX: Float32Array;
  portY: Float32Array;
  /** Nodes grouped by leaf, in leaf order; see `LayoutGroup.nodeStart`. */
  leafNodes: Int32Array;
  /** Uplinks, local arcs, global links and torus cables; a node's own cable is `nodeCable`. */
  cables: LayoutCable[];
  /** Lattice: one rect per plane of the third dimension, side by side in a grid. */
  panels: Rect[];
  /** Headings over the blocks a group's kids are sorted into by documented kind; usually none. */
  sections: LayoutSection[];
  /** Ring: centre and radius of the circle the root groups sit on. */
  ring: { cx: number; cy: number; r: number } | null;
  lod: LodThresholds;
}

export interface Layers {
  tiles: boolean;
  leaves: boolean;
  uplinks: boolean;
  /** Global and torus cables. */
  links: boolean;
  nodes: boolean;
  ports: boolean;
  nodeCables: boolean;
}

export type Hit =
  | { kind: "node"; node: number }
  | { kind: "leaf"; group: number }
  | { kind: "group"; group: number };

/** Edge of a node's box. */
export const NODE_SIZE = 1;

// Spacing, in world units. Node pitch inside a leaf, leaf bar height, cable length.
const PX = 1.6;
const PY = 1.4;
const BAR_H = 0.8;
const BAR_MIN = 2.6;
const BAR_MIN_FLAT = 6;
const CABLE = 2.6;
const CABLE_FLAT = 2.8;
// Groups: frame padding, switch bar, the gutter an uplink rail runs in, gaps between siblings.
const PAD = 1.2;
const SW_H = 0.9;
// Room above the switch row of a group the preset documents, for its name and facts (world units).
const TITLE_BAND = 5;
/**
 * Room above the switch bar of the top group of a documented tree, for the band that shows its
 * switches (the core): a title, then a block per group of switches with its glyphs (world units).
 */
export const CORE_BAND = 20;
/** Height of a block heading over a row of kids sorted by kind (world units). */
const SECTION_H = 6;
/** The widest a block-per-kind arrangement may be, as a multiple of its height, to keep each block in one row. */
const SECTION_ASPECT_MAX = 3;
const GUTTER = 3;
const CHANNEL = 1.2;
const GAP_LEAF = 1.6;
const GAP_GROUP = 4;
const ROW_GAP = 2.5;
const ARCH = 10;
const EMPTY_W = 4;
const EMPTY_H = 3;
// Aspect the packing aims for: the whole map, and one group.
const ROOT_ASPECT = 1.6;
const GROUP_ASPECT = 1.35;
// Ring and lattice.
const RING_GAP = 6;
const RIM_SPREAD = 0.78;
const BOW = 0.3;
// A global link bows towards the ring centre by a quarter of its own length (the control point sits
// half a chord length off the middle), and never past the centre: a link between neighbours is a
// shallow arc, one across the ring bends through the middle, and none loops back.
const RING_BOW = 0.5;
const LAT_PITCH = 2.4;
const LAT_PAD = 1.2;
const LAT_GAP = 6;
const LOOSE_GAP = 4;
const MARGIN = 1;
// Hit tests accept a thin switch bar a little off its edge: it is under one pixel tall when far out.
const BAR_HIT = 0.6;
// Zoom scales (pixels per world unit): a leaf is legible from the first, a node from the second.
const LOD_CELL = 2;
const LOD_LEAF = 6;

const LAYERS: Record<Lod, Layers> = {
  machine: {
    tiles: true,
    leaves: false,
    uplinks: false,
    links: true,
    nodes: false,
    ports: false,
    nodeCables: false,
  },
  cell: {
    tiles: false,
    leaves: true,
    uplinks: true,
    links: true,
    nodes: false,
    ports: false,
    nodeCables: false,
  },
  leaf: {
    tiles: false,
    leaves: true,
    uplinks: true,
    links: true,
    nodes: true,
    ports: true,
    nodeCables: true,
  },
};

export function layersAt(lod: Lod): Layers {
  return LAYERS[lod];
}

/** Which layer a zoom scale draws. Thresholds only ever rise from machine to leaf, so this is monotonic. */
export function lodAt(layout: FabricLayout, scale: number): Lod {
  if (scale >= layout.lod.leaf) return "leaf";
  if (scale >= layout.lod.cell) return "cell";
  return "machine";
}

export function nodeRect(layout: FabricLayout, node: number): Rect {
  return {
    x: layout.nodeX[node] - NODE_SIZE / 2,
    y: layout.nodeY[node] - NODE_SIZE / 2,
    w: NODE_SIZE,
    h: NODE_SIZE,
  };
}

/** A node's own cable: from its port on the leaf bar to the top of the node. Null when it has no port. */
export function nodeCable(
  layout: FabricLayout,
  node: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const x1 = layout.portX[node];
  if (Number.isNaN(x1)) return null;
  return {
    x1,
    y1: layout.portY[node],
    x2: layout.nodeX[node],
    y2: layout.nodeY[node] - NODE_SIZE / 2,
  };
}

// ---------------------------------------------------------------------------------------------
// Uplink stubs. Zoomed to a cell, the rails that carry cells' uplinks to a far-off top switch cross
// the whole screen. An uplink whose switch is off screen is drawn as a stub instead: its first
// stretch from the lower end, ending in an arrow that points the way to the parent.

/** Longest stub, in screen pixels. */
export const STUB_PX = 34;
/** An uplink shorter than this on screen is drawn whole. */
const STUB_MIN_PX = 90;

export interface Stub {
  /** x, y pairs from the lower end of the uplink along its path. */
  points: number[];
  /** The tip and the unit direction the path had there: where the arrow goes. */
  ax: number;
  ay: number;
  dx: number;
  dy: number;
}

function pathOf(cable: LayoutCable): number[] {
  return [cable.x1, cable.y1, ...(cable.via ?? []), cable.x2, cable.y2];
}

function pathLength(path: number[]): number {
  let length = 0;
  for (let i = 2; i < path.length; i += 2) {
    length += Math.hypot(path[i] - path[i - 2], path[i + 1] - path[i - 1]);
  }
  return length;
}

/** The first `length` world units of an uplink's path (all of it when it is shorter). */
export function uplinkStub(cable: LayoutCable, length: number): Stub {
  const path = pathOf(cable);
  const points = [path[0], path[1]];
  let left = length;
  let dx = 0;
  let dy = -1;
  for (let i = 2; i < path.length; i += 2) {
    const segment = Math.hypot(path[i] - path[i - 2], path[i + 1] - path[i - 1]);
    if (segment === 0) continue;
    dx = (path[i] - path[i - 2]) / segment;
    dy = (path[i + 1] - path[i - 1]) / segment;
    if (segment >= left) {
      points.push(path[i - 2] + dx * left, path[i - 1] + dy * left);
      left = 0;
      break;
    }
    points.push(path[i], path[i + 1]);
    left -= segment;
  }
  const n = points.length;
  return { points, ax: points[n - 2], ay: points[n - 1], dx, dy };
}

/**
 * Whether an uplink is drawn as a stub: the switch it climbs to is outside `port` (the world rect on
 * screen) and its path is longer than a stub is worth at scale `k` (pixels per world unit).
 */
export function uplinkIsStub(cable: LayoutCable, port: Rect, k: number): boolean {
  if (cable.kind !== "uplink") return false;
  const parentOn =
    cable.x2 >= port.x &&
    cable.x2 <= port.x + port.w &&
    cable.y2 >= port.y &&
    cable.y2 <= port.y + port.h;
  return !parentOn && pathLength(pathOf(cable)) * k > STUB_MIN_PX;
}

// ---------------------------------------------------------------------------------------------
// Packing items. An item is a group (or a virtual root over several roots) with the size it needs.

interface Item {
  /** Index into `index.groups`, or -1 for the virtual root. */
  g: number;
  leaf: boolean;
  kids: Item[];
  w: number;
  h: number;
  hasSwitch: boolean;
  /** Extra header above the switch bar: a documented group has its name there, over its glyph row. */
  band: number;
  /** A group with no switch whose leaves are wired to each other (dragonfly local links). */
  mesh: boolean;
  /** Kids sorted into blocks by documented kind, each with a heading; null when one kind or none. */
  sections: { label: string; count: number }[] | null;
  /** Section index of each kid, parallel to `kids`; empty without sections. */
  kidSection: number[];
  framed: boolean;
  /** Columns the kids (or, for a leaf, the nodes) are packed into. */
  cols: number;
  // Leaf shape.
  stagger: number;
  nodeWidth: number;
  barWidth: number;
  cable: number;
}

interface Context {
  index: FabricIndex;
  groups: LayoutGroup[];
  nodeX: Float32Array;
  nodeY: Float32Array;
  portX: Float32Array;
  portY: Float32Array;
  placed: Uint8Array;
  leafNodes: Int32Array;
  leafCursor: number;
  cables: LayoutCable[];
  uplinkMult: Map<string, number>;
  /** Local links per parent group: `[childA, childB, mult]`. */
  localLinks: Map<number, [number, number, number][]>;
  sections: LayoutSection[];
}

function newItem(g: number, leaf: boolean): Item {
  return {
    g,
    leaf,
    kids: [],
    w: 0,
    h: 0,
    hasSwitch: false,
    band: 0,
    mesh: false,
    sections: null,
    kidSection: [],
    framed: false,
    cols: 1,
    stagger: 1,
    nodeWidth: 0,
    barWidth: 0,
    cable: CABLE,
  };
}

/** Leaf bar and nodes. At most two staggered rows up to 64 nodes (every cable then runs straight
 * down between the nodes above it), a squarish grid beyond; the stagger repeats every four rows. */
function shapeLeaf(item: Item, count: number, flat: boolean): void {
  const rows = count <= 8 ? 1 : count <= 64 ? 2 : Math.ceil(Math.sqrt((count * PY) / PX));
  const cols = Math.max(1, Math.ceil(count / rows));
  const used = Math.max(1, Math.ceil(count / cols));
  item.cols = cols;
  item.stagger = Math.min(used, 4);
  item.cable = flat ? CABLE_FLAT : CABLE;
  item.nodeWidth =
    count === 0
      ? 0
      : (cols - 1) * PX + NODE_SIZE + (used > 1 ? (PX * (item.stagger - 1)) / item.stagger : 0);
  item.barWidth = Math.max(item.nodeWidth, flat ? BAR_MIN_FLAT : BAR_MIN);
  item.w = item.barWidth;
  item.h = count === 0 ? BAR_H : item.cable + (used - 1) * PY + NODE_SIZE;
}

interface Arrangement {
  rows: Item[][];
  /** Section index of each row (-1 without sections), and the heading height over each row. */
  rowSection: number[];
  rowHead: number[];
  rowW: number[];
  rowH: number[];
  gap: number;
  pad: number;
  /** Extra room on the left of a multi-row group with a switch, for the uplink rails' channel. */
  channel: number;
  switchW: number;
  header: number;
  band: number;
  rowGap: number;
  w: number;
  h: number;
}

/** Kids wider than this many times the narrowest are "of very different sizes". */
const MIXED_WIDTH = 1.5;
const EPS_PACK = 1e-6;

/**
 * Split the kids into rows. Normally `cols` to a row. When the kids differ a lot in width (three big
 * cells and seven small ones), a row of `cols` small ones would be far narrower than a row of big
 * ones and leave a wide hole beside it: the rows are then filled by width, in the same order, up to
 * the widest row the `cols` split would have made.
 */
function splitRows(kids: Item[], cols: number, gap: number, pack: boolean): Item[][] {
  const rows: Item[][] = [];
  for (let i = 0; i < kids.length; i += cols) rows.push(kids.slice(i, i + cols));
  if (!pack || kids.every((k) => k.leaf)) return rows;
  const widest = kids.reduce((max, k) => Math.max(max, k.w), 0);
  const narrowest = kids.reduce((min, k) => Math.min(min, k.w), Infinity);
  if (widest <= MIXED_WIDTH * narrowest) return rows;
  const limit = rows.reduce(
    (max, row) => Math.max(max, row.reduce((sum, k) => sum + k.w, 0) + gap * (row.length - 1)),
    0,
  );
  const packed: Item[][] = [];
  let used = 0;
  for (const kid of kids) {
    const last = packed[packed.length - 1];
    if (last !== undefined && used + gap + kid.w <= limit + EPS_PACK) {
      last.push(kid);
      used += gap + kid.w;
    } else {
      packed.push([kid]);
      used = kid.w;
    }
  }
  return packed;
}

function arrange(item: Item, cols: number, pack = true): Arrangement {
  const kids = item.kids;
  const gap = kids.every((k) => k.leaf) ? GAP_LEAF : GAP_GROUP;
  const pad = item.framed ? PAD : 0;
  let rows: Item[][];
  const rowSection: number[] = [];
  if (item.sections !== null) {
    // Each block of kids has its own rows: a row never mixes kinds.
    rows = [];
    item.sections.forEach((_, s) => {
      const mine = kids.filter((_k, i) => item.kidSection[i] === s);
      for (const row of splitRows(mine, cols, gap, pack)) {
        rows.push(row);
        rowSection.push(s);
      }
    });
  } else {
    rows = splitRows(kids, cols, gap, pack);
    rows.forEach(() => rowSection.push(-1));
  }
  const rowHead = rows.map((_row, r) =>
    item.sections !== null && (r === 0 || rowSection[r] !== rowSection[r - 1]) ? SECTION_H : 0,
  );
  const rowW = rows.map((row) => row.reduce((sum, k) => sum + k.w, 0) + gap * (row.length - 1));
  const rowH = rows.map((row, r) => row.reduce((max, k) => Math.max(max, k.h), 0) + rowHead[r]);
  const bodyW = rowW.reduce((max, w) => Math.max(max, w), 0);
  const switchW = item.hasSwitch ? Math.min(26, Math.max(5, bodyW * 0.34)) : 0;
  const channel = item.hasSwitch && rows.length > 1 ? CHANNEL : 0;
  const band = item.hasSwitch ? item.band : 0;
  const header = pad + band + (item.hasSwitch ? SW_H + GUTTER : item.mesh ? ARCH : 0);
  const rowGap = item.hasSwitch ? GUTTER : ROW_GAP;
  const w = Math.max(bodyW, switchW) + 2 * pad + channel;
  const h = header + rowH.reduce((sum, v) => sum + v, 0) + rowGap * (rows.length - 1) + pad;
  return {
    rows,
    rowSection,
    rowHead,
    rowW,
    rowH,
    gap,
    pad,
    channel,
    switchW,
    header,
    band,
    rowGap,
    w,
    h,
  };
}

/** Column counts worth trying for `n` kids: a few small ones, a spread around the square root, all in one row. */
function candidateCols(n: number): number[] {
  const set = new Set<number>();
  for (let c = 1; c <= Math.min(n, 8); c++) set.add(c);
  for (const factor of [0.5, 0.7, 1, 1.4, 2, 2.8, 4]) {
    set.add(Math.min(n, Math.max(1, Math.round(Math.sqrt(n) * factor))));
  }
  set.add(n);
  return [...set].sort((a, b) => a - b);
}

/** Size an item bottom-up, choosing the column count whose block is closest to the target aspect. */
function size(item: Item, target: number): void {
  if (item.leaf) return;
  for (const kid of item.kids) size(kid, GROUP_ASPECT);
  const n = item.kids.length;
  if (n === 0) {
    item.hasSwitch = false;
    item.w = EMPTY_W;
    item.h = EMPTY_H;
    return;
  }
  // A mesh is drawn as arcs over one row of leaves, so it never wraps.
  const options = item.mesh ? [n] : candidateCols(n);
  // Kids sorted into blocks by kind read best with each block in one row: that many columns, when
  // the whole is still no wider than `SECTION_ASPECT_MAX` times its height.
  const wide = item.sections === null ? 0 : Math.max(...item.sections.map((x) => x.count));
  if (wide > 1 && !options.includes(wide)) options.push(wide);
  let best = -1;
  let bestScore = Infinity;
  let bestWide = -1;
  let bestWideScore = Infinity;
  for (const cols of options) {
    const a = arrange(item, cols, false);
    const score = Math.abs(Math.log(a.w / a.h / target));
    if (score < bestScore) {
      bestScore = score;
      best = cols;
    }
    if (cols >= wide && a.w / a.h <= SECTION_ASPECT_MAX && score < bestWideScore) {
      bestWideScore = score;
      bestWide = cols;
    }
  }
  if (wide > 1 && bestWide > 0) best = bestWide;
  const chosen = arrange(item, best);
  item.cols = best;
  item.w = chosen.w;
  item.h = chosen.h;
}

/** Where an uplink or arc leaves a kid: the top of its switch bar, else the top of its frame. */
function topOf(ctx: Context, g: number): [number, number] {
  const group = ctx.groups[g];
  if (group.bar) return [group.bar.x + group.bar.w / 2, group.bar.y];
  return [group.x + group.w / 2, group.y];
}

function placeLeaf(ctx: Context, item: Item, X: number, Y: number): void {
  const group = ctx.groups[item.g];
  const source = ctx.index.groups[item.g];
  group.x = X;
  group.y = Y;
  group.w = item.w;
  group.h = item.h;
  group.placed = true;
  group.bar = { x: X + (item.w - item.barWidth) / 2, y: Y, w: item.barWidth, h: BAR_H };
  group.nodeStart = ctx.leafCursor;
  group.nodeCount = source.count;
  group.portCount = source.count;
  const left = X + (item.w - item.nodeWidth) / 2;
  const portY = Y + BAR_H;
  let j = 0;
  for (const [start, end] of source.ranges) {
    for (let node = start; node < end; node++) {
      const row = Math.floor(j / item.cols);
      const col = j - row * item.cols;
      const x = left + NODE_SIZE / 2 + col * PX + ((row % item.stagger) * PX) / item.stagger;
      ctx.nodeX[node] = x;
      ctx.nodeY[node] = Y + item.cable + NODE_SIZE / 2 + row * PY;
      ctx.portX[node] = x;
      ctx.portY[node] = portY;
      ctx.placed[node] = 1;
      ctx.leafNodes[ctx.leafCursor++] = node;
      j += 1;
    }
  }
}

function commit(ctx: Context, item: Item, X: number, Y: number): void {
  if (item.leaf) {
    placeLeaf(ctx, item, X, Y);
    return;
  }
  const group = item.g >= 0 ? ctx.groups[item.g] : null;
  if (group) {
    group.x = X;
    group.y = Y;
    group.w = item.w;
    group.h = item.h;
    group.placed = true;
    group.framed = item.framed;
  }
  if (item.kids.length === 0) return;
  const a = arrange(item, item.cols);
  const inner = item.w - 2 * a.pad - a.channel;
  const bodyLeft = X + a.pad + a.channel;
  let swBottom = 0;
  let trunkX = 0;
  if (item.hasSwitch && group) {
    group.bar = {
      x: bodyLeft + (inner - a.switchW) / 2,
      y: Y + a.pad + a.band,
      w: a.switchW,
      h: SW_H,
    };
    swBottom = group.bar.y + SW_H;
    trunkX = group.bar.x + a.switchW / 2;
  }
  const channelX = X + a.pad + a.channel / 2;
  let rail0 = 0;
  let rowTop = Y + a.header;
  a.rows.forEach((row, r) => {
    let x = bodyLeft + (inner - a.rowW[r]) / 2;
    if (a.rowHead[r] > 0 && item.sections !== null) {
      const section = item.sections[a.rowSection[r]];
      ctx.sections.push({
        group: item.g,
        label: `${section.label} · ${section.count}`,
        x,
        y: rowTop,
        w: a.rowW[r],
        h: a.rowHead[r],
      });
      rowTop += a.rowHead[r];
    }
    const rail = rowTop - GUTTER / 2;
    if (r === 0) rail0 = rail;
    for (const kid of row) {
      commit(ctx, kid, x, rowTop);
      if (item.hasSwitch && group) {
        const [kx, ky] = topOf(ctx, kid.g);
        const via =
          r === 0
            ? [kx, rail, trunkX, rail]
            : [kx, rail, channelX, rail, channelX, rail0, trunkX, rail0];
        const key = `${kid.g}>${item.g}`;
        ctx.cables.push({
          kind: "uplink",
          from: ctx.index.groups[kid.g].id,
          to: group.id,
          x1: kx,
          y1: ky,
          x2: trunkX,
          y2: swBottom,
          via,
          mult: ctx.uplinkMult.get(key) ?? 1,
        });
      }
      x += kid.w + a.gap;
    }
    rowTop += a.rowH[r] - a.rowHead[r] + a.rowGap;
  });
  if (item.mesh && item.g >= 0) addMeshArcs(ctx, item.g);
}

/** Local links between the leaves of one group, drawn as arcs over the leaves. */
function addMeshArcs(ctx: Context, parent: number): void {
  for (const [a, b, mult] of ctx.localLinks.get(parent) ?? []) {
    const [ax, ay] = topOf(ctx, a);
    const [bx, by] = topOf(ctx, b);
    const peak = Math.min(ARCH - 1, BOW * Math.abs(bx - ax));
    ctx.cables.push({
      kind: "local",
      from: ctx.index.groups[a].id,
      to: ctx.index.groups[b].id,
      x1: ax,
      y1: ay,
      x2: bx,
      y2: by,
      // A quadratic curve peaks at half its control point's height.
      ctrl: [(ax + bx) / 2, Math.min(ay, by) - 2 * peak],
      mult,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Strategies

/** The member of `members` that holds group `g` (or is it); -1 if none does. */
function memberOf(index: FabricIndex, g: number, members: ReadonlySet<number>): number {
  let group = g;
  while (group !== -1 && !members.has(group)) group = index.groups[group].parent;
  return group;
}

/** The groups a ring is made of: the roots, or, under a single root, that root's children. */
function ringMembers(index: FabricIndex): number[] {
  if (index.roots.length === 1) return [...index.groups[index.roots[0]].children];
  return [...index.roots];
}

/** Index of the group an id names, or of the leaf group of the host it names; -1 if neither. */
function groupOfName(index: FabricIndex, name: string): number {
  const group = index.groupIndexOf.get(name);
  if (group !== undefined) return group;
  const node = index.indexOf.get(name);
  return node === undefined ? -1 : index.leafOf[node];
}

function chooseStrategy(input: LayoutInput): Strategy {
  const { index, coords, links, hint } = input;
  if (coords && coords.dims.length > 0 && Object.keys(coords.at).length > 0) return "lattice";
  const global = (links ?? []).some((l) => l.kind === "global");
  if ((hint === "dragonfly" || global) && ringMembers(index).length > 1) return "ring";
  if (index.roots.every((g) => index.groups[g].level === 0)) return "flat";
  return "tree";
}

function newContext(input: LayoutInput): Context {
  const { index } = input;
  const groups: LayoutGroup[] = index.groups.map((g, i) => ({
    index: i,
    id: g.id,
    level: g.level,
    parent: g.parent,
    children: [...g.children],
    leaf: g.level === 0,
    framed: false,
    placed: false,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    bar: null,
    nodeStart: 0,
    nodeCount: 0,
    portCount: 0,
  }));
  let leafNodes = 0;
  for (const g of index.groups) if (g.level === 0) leafNodes += g.count;
  const n = index.hosts.length;
  return {
    index,
    groups,
    nodeX: new Float32Array(n),
    nodeY: new Float32Array(n),
    portX: new Float32Array(n).fill(NaN),
    portY: new Float32Array(n).fill(NaN),
    placed: new Uint8Array(n),
    leafNodes: new Int32Array(leafNodes),
    leafCursor: 0,
    cables: [],
    uplinkMult: new Map(),
    localLinks: new Map(),
    sections: [],
  };
}

/** Read the declared links: which groups are switches, which mesh, and the multiplicity of each uplink. */
function readLinks(ctx: Context, links: NonNullable<LayoutInput["links"]>): Set<number> {
  const { index } = ctx;
  const switches = new Set<number>();
  const localSeen = new Map<string, [number, number, number]>();
  for (const link of links) {
    const a = index.groupIndexOf.get(link.a);
    const b = index.groupIndexOf.get(link.b);
    if (a === undefined || b === undefined || a === b) continue;
    const mult = link.mult ?? 1;
    if (link.kind === "uplink") {
      const [child, parent] = index.groups[a].level < index.groups[b].level ? [a, b] : [b, a];
      switches.add(parent);
      ctx.uplinkMult.set(`${child}>${parent}`, mult);
    } else if (link.kind === "local") {
      const parent = index.groups[a].parent;
      if (parent === -1 || parent !== index.groups[b].parent) continue;
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const seen = localSeen.get(`${lo}-${hi}`);
      if (seen) {
        seen[2] += mult;
        continue;
      }
      const entry: [number, number, number] = [lo, hi, mult];
      localSeen.set(`${lo}-${hi}`, entry);
      const list = ctx.localLinks.get(parent) ?? [];
      list.push(entry);
      ctx.localLinks.set(parent, list);
    }
  }
  return switches;
}

/** The heading of kids no documented kind describes. */
const OTHER_SECTION = "other";

/**
 * A group whose kids are of several documented kinds sorts them into one block per kind (in the
 * order the kinds first appear among the kids), the kids no kind describes last, under "other".
 * Nothing changes for a fabric without `physical` or for kids all of one kind.
 */
function sortIntoSections(item: Item, children: number[], index: FabricIndex): void {
  const physical = index.physical;
  if (physical == null || item.kids.length < 2) return;
  const kindOf = (c: number) => physical.kindOf[c] ?? -1;
  const keys: number[] = [];
  for (const c of children) if (kindOf(c) >= 0 && !keys.includes(kindOf(c))) keys.push(kindOf(c));
  const hasOther = children.some((c) => kindOf(c) < 0);
  if (hasOther) keys.push(-1);
  if (keys.length < 2) return;
  const order = children.map((c, i) => ({ c, i, s: keys.indexOf(kindOf(c)) }));
  order.sort((p, q) => p.s - q.s || p.i - q.i);
  const kids = order.map((o) => item.kids[o.i]);
  item.kids = kids;
  item.kidSection = order.map((o) => o.s);
  item.sections = keys.map((k, s) => ({
    label: k < 0 ? OTHER_SECTION : physical.kinds[k].name,
    count: order.filter((o) => o.s === s).length,
  }));
}

function buildItems(ctx: Context, input: LayoutInput, soleRoot: number, flat: boolean): Item[] {
  const { index } = ctx;
  const declared = input.links && input.links.length > 0 ? readLinks(ctx, input.links) : null;
  const items = index.groups.map((g, i) => {
    const item = newItem(i, g.level === 0);
    if (item.leaf) shapeLeaf(item, g.count, flat);
    return item;
  });
  index.groups.forEach((g, i) => {
    const item = items[i];
    if (item.leaf) return;
    item.kids = g.children.map((c) => items[c]);
    // With declared links a group is a switch only if something is wired up to it; without, every group with kids is.
    item.hasSwitch = item.kids.length > 0 && (declared ? declared.has(i) : true);
    item.mesh = !item.hasSwitch && (ctx.localLinks.get(i)?.length ?? 0) > 0;
    if (!item.mesh) sortIntoSections(item, g.children, index);
    item.framed = i !== soleRoot;
    // A documented group under another one (an island, not the top) has its name in a band.
    const kind = index.physical?.kindOf[i] ?? -1;
    if (kind >= 0 && g.parent !== -1 && (index.physical!.kinds[kind].switches ?? 0) >= 2) {
      item.band = TITLE_BAND;
    }
    // The top of a documented tree has a band of its own for its switches.
    if (kind >= 0 && i === soleRoot && (index.physical!.kinds[kind].switches ?? 0) >= 1) {
      item.band = CORE_BAND;
    }
  });
  return items;
}

function virtualRoot(items: Item[], roots: number[]): Item {
  const root = newItem(-1, false);
  root.kids = roots.map((g) => items[g]);
  return root;
}

/** Pack the group tree: the sole root, or a virtual one over all the roots. Returns the top item. */
function layoutTree(ctx: Context, items: Item[], soleRoot: number): Item {
  const root = soleRoot >= 0 ? items[soleRoot] : virtualRoot(items, ctx.index.roots);
  size(root, ROOT_ASPECT);
  commit(ctx, root, 0, 0);
  return root;
}

function overlaps(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return (
    Math.abs(ax - bx) < (aw + bw) / 2 + RING_GAP && Math.abs(ay - by) < (ah + bh) / 2 + RING_GAP
  );
}

interface RingResult {
  world: { w: number; h: number };
  ring: { cx: number; cy: number; r: number };
}

function layoutRing(
  ctx: Context,
  items: Item[],
  input: LayoutInput,
  members: number[],
): RingResult {
  const tiles = members.map((g) => items[g]);
  for (const tile of tiles) size(tile, GROUP_ASPECT);
  const count = tiles.length;
  const angle = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / count;

  const fits = (r: number): boolean => {
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        if (
          overlaps(
            r * Math.cos(angle(i)),
            r * Math.sin(angle(i)),
            tiles[i].w,
            tiles[i].h,
            r * Math.cos(angle(j)),
            r * Math.sin(angle(j)),
            tiles[j].w,
            tiles[j].h,
          )
        ) {
          return false;
        }
      }
    }
    return true;
  };
  // Neighbours a full diagonal plus the gap apart cannot overlap, and every other pair is further
  // still: that radius always fits, so the smallest one is found by bisecting below it.
  const diagonal = Math.hypot(
    Math.max(...tiles.map((t) => t.w)),
    Math.max(...tiles.map((t) => t.h)),
  );
  let radius = 0;
  if (count > 1) {
    let hi = (diagonal + RING_GAP) / (2 * Math.sin(Math.PI / count));
    let lo = 0;
    for (let step = 0; step < 40; step++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    radius = hi;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  tiles.forEach((tile, i) => {
    const x = radius * Math.cos(angle(i));
    const y = radius * Math.sin(angle(i));
    minX = Math.min(minX, x - tile.w / 2);
    maxX = Math.max(maxX, x + tile.w / 2);
    minY = Math.min(minY, y - tile.h / 2);
    maxY = Math.max(maxY, y + tile.h / 2);
  });
  const ox = MARGIN - minX;
  const oy = MARGIN - minY;
  const centres = tiles.map((tile, i) => {
    const cx = ox + radius * Math.cos(angle(i));
    const cy = oy + radius * Math.sin(angle(i));
    commit(ctx, tile, cx - tile.w / 2, cy - tile.h / 2);
    return [cx, cy];
  });
  const ring = { cx: ox, cy: oy, r: radius };
  addGlobalCables(ctx, input, tiles, centres, ring);
  return { world: { w: maxX - minX + 2 * MARGIN, h: maxY - minY + 2 * MARGIN }, ring };
}

/** Global links as chords. Each ends on the rim facing the ring centre, spread along that edge in the
 * order of its partner round the ring, so the chords of one group fan out instead of piling up. */
function addGlobalCables(
  ctx: Context,
  input: LayoutInput,
  tiles: Item[],
  centres: number[][],
  ring: { cx: number; cy: number },
): void {
  const { index } = ctx;
  const count = tiles.length;
  const tileOfMember = new Map<number, number>();
  tiles.forEach((tile, i) => tileOfMember.set(tile.g, i));
  const memberSet = new Set(tileOfMember.keys());
  const pairs = new Map<string, { i: number; j: number; mult: number }>();
  for (const link of input.links ?? []) {
    if (link.kind !== "global") continue;
    const ga = groupOfName(index, link.a);
    const gb = groupOfName(index, link.b);
    if (ga === -1 || gb === -1) continue;
    const i = tileOfMember.get(memberOf(index, ga, memberSet));
    const j = tileOfMember.get(memberOf(index, gb, memberSet));
    if (i === undefined || j === undefined || i === j) continue;
    // One cable per pair of groups, however many times the pair is listed.
    const [lo, hi] = i < j ? [i, j] : [j, i];
    const key = `${lo}-${hi}`;
    const entry = pairs.get(key);
    if (entry) entry.mult += link.mult ?? 1;
    else pairs.set(key, { i: lo, j: hi, mult: link.mult ?? 1 });
  }
  const partners: number[][] = tiles.map(() => []);
  for (const { i, j } of pairs.values()) {
    partners[i].push(j);
    partners[j].push(i);
  }
  const endpoint = (i: number, j: number): [number, number] => {
    const [cx, cy] = centres[i];
    const hw = ctx.groups[tiles[i].g].w / 2;
    const hh = ctx.groups[tiles[i].g].h / 2;
    const ux = ring.cx - cx;
    const uy = ring.cy - cy;
    const len = Math.hypot(ux, uy);
    if (len === 0) return [cx, cy];
    const dx = ux / len;
    const dy = uy / len;
    const reachX = dx === 0 ? Infinity : hw / Math.abs(dx);
    const reachY = dy === 0 ? Infinity : hh / Math.abs(dy);
    // Partners in the order they come round the ring after this group.
    const order = partners[i]
      .slice()
      .sort((p, q) => ((p - i + count) % count) - ((q - i + count) % count));
    const rank = order.indexOf(j);
    const spread = order.length > 1 ? 1 - (2 * rank) / (order.length - 1) : 0;
    const theta = -Math.PI / 2 + (2 * Math.PI * i) / count;
    const tx = -Math.sin(theta);
    const ty = Math.cos(theta);
    // The edge facing the centre, with the cable's spot spread symmetrically about its middle
    // (a ray from the tile centre would land near a corner for tiles on a diagonal).
    if (reachY <= reachX) {
      return [cx + Math.sign(tx || 1) * spread * hw * RIM_SPREAD, cy + Math.sign(dy) * hh];
    }
    return [cx + Math.sign(dx) * hw, cy + Math.sign(ty || 1) * spread * hh * RIM_SPREAD];
  };
  for (const { i, j, mult } of pairs.values()) {
    const [ax, ay] = endpoint(i, j);
    const [bx, by] = endpoint(j, i);
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const toCentre = Math.hypot(ring.cx - mx, ring.cy - my);
    const bow = Math.min(toCentre, RING_BOW * Math.hypot(bx - ax, by - ay));
    ctx.cables.push({
      kind: "global",
      from: index.groups[tiles[i].g].id,
      to: index.groups[tiles[j].g].id,
      x1: ax,
      y1: ay,
      x2: bx,
      y2: by,
      ctrl:
        toCentre === 0
          ? [mx, my]
          : [mx + ((ring.cx - mx) / toCentre) * bow, my + ((ring.cy - my) / toCentre) * bow],
      mult,
    });
  }
}

interface LatticeResult {
  world: { w: number; h: number };
  panels: Rect[];
}

/** Nodes on a grid. The first two dimensions are x and y inside a plane; the third picks the plane,
 * and the planes sit side by side in a grid of about square shape, row by row. Dimensions beyond the
 * third are not drawn. A host with no valid, free coordinate is left for the loose strip. */
function layoutLattice(ctx: Context, coords: NonNullable<LayoutInput["coords"]>): LatticeResult {
  const { index } = ctx;
  const shown = Math.min(coords.dims.length, 3);
  const dims = [1, 1, 1];
  for (let d = 0; d < shown; d++) dims[d] = Math.max(1, Math.floor(coords.dims[d]));
  const [nx, ny, ns] = dims;
  const panelW = (nx - 1) * LAT_PITCH + NODE_SIZE + 2 * LAT_PAD;
  const panelH = (ny - 1) * LAT_PITCH + NODE_SIZE + 2 * LAT_PAD;
  const perRow = Math.ceil(Math.sqrt(ns));
  const panels: Rect[] = [];
  for (let s = 0; s < ns; s++) {
    panels.push({
      x: (s % perRow) * (panelW + LAT_GAP),
      y: Math.floor(s / perRow) * (panelH + LAT_GAP),
      w: panelW,
      h: panelH,
    });
  }

  const byCell = new Map<number, number>();
  const cellOf = new Int32Array(index.hosts.length).fill(-1);
  const at = new Map<number, number[]>();
  index.hosts.forEach((name, node) => {
    const c = coords.at[name];
    if (!c) return;
    const cell = [0, 0, 0];
    for (let d = 0; d < 3; d++) {
      const v = d < shown ? c[d] : 0;
      if (!Number.isInteger(v) || v < 0 || v >= dims[d]) return;
      cell[d] = v;
    }
    const key = cell[0] + nx * (cell[1] + ny * cell[2]);
    if (byCell.has(key)) return;
    byCell.set(key, node);
    cellOf[node] = key;
    at.set(node, cell);
    const panel = panels[cell[2]];
    ctx.nodeX[node] = panel.x + LAT_PAD + NODE_SIZE / 2 + cell[0] * LAT_PITCH;
    ctx.nodeY[node] = panel.y + LAT_PAD + NODE_SIZE / 2 + cell[1] * LAT_PITCH;
    ctx.placed[node] = 1;
  });

  const centre = (node: number): [number, number] => [ctx.nodeX[node], ctx.nodeY[node]];
  for (let node = 0; node < index.hosts.length; node++) {
    const cell = at.get(node);
    if (!cell) continue;
    for (let d = 0; d < shown; d++) {
      let wrap = false;
      let next = cell[d] + 1;
      if (next >= dims[d]) {
        // Closing a dimension of two would only double the cable that is already there.
        if (!coords.wrap || dims[d] <= 2) continue;
        next = 0;
        wrap = true;
      }
      const other = [...cell];
      other[d] = next;
      const peer = byCell.get(other[0] + nx * (other[1] + ny * other[2]));
      if (peer === undefined) continue;
      const [x1, y1] = centre(node);
      const [x2, y2] = centre(peer);
      ctx.cables.push({
        kind: "torus",
        from: index.hosts[node],
        to: index.hosts[peer],
        x1,
        y1,
        x2,
        y2,
        mult: 1,
        wrap,
        dim: d,
      });
    }
  }
  let w = 0;
  let h = 0;
  for (const p of panels) {
    w = Math.max(w, p.x + p.w);
    h = Math.max(h, p.y + p.h);
  }
  return { world: { w, h }, panels };
}

/** Nodes no strategy placed (hosts in no leaf, or with no usable coordinate): a plain grid of
 * bare nodes under the drawing, wide as the drawing when that is wider than a square. */
function placeLoose(ctx: Context, world: { w: number; h: number }): { w: number; h: number } {
  const loose: number[] = [];
  for (let node = 0; node < ctx.placed.length; node++) if (!ctx.placed[node]) loose.push(node);
  if (loose.length === 0) return world;
  const cols = Math.min(
    loose.length,
    Math.max(Math.ceil(Math.sqrt(loose.length * 1.6)), Math.floor(world.w / PX)),
  );
  const top = world.h > 0 ? world.h + LOOSE_GAP : 0;
  loose.forEach((node, k) => {
    const row = Math.floor(k / cols);
    ctx.nodeX[node] = NODE_SIZE / 2 + (k - row * cols) * PX;
    ctx.nodeY[node] = top + NODE_SIZE / 2 + row * PY;
    ctx.placed[node] = 1;
  });
  const rows = Math.ceil(loose.length / cols);
  return {
    w: Math.max(world.w, (cols - 1) * PX + NODE_SIZE),
    h: top + (rows - 1) * PY + NODE_SIZE,
  };
}

export function layoutFabric(input: LayoutInput): FabricLayout {
  const { index } = input;
  const strategy = chooseStrategy(input);
  const ctx = newContext(input);
  let world = { w: 0, h: 0 };
  let tiles: number[] = [];
  let roots: number[] = [];
  let panels: Rect[] = [];
  let ring: FabricLayout["ring"] = null;

  if (strategy === "lattice") {
    const result = layoutLattice(ctx, input.coords as NonNullable<LayoutInput["coords"]>);
    world = result.world;
    panels = result.panels;
  } else if (strategy === "ring") {
    // Under a single root the ring is its children and the root itself is not drawn.
    const soleRoot = index.roots.length === 1 ? index.roots[0] : -1;
    const members = ringMembers(index);
    const items = buildItems(ctx, input, soleRoot, false);
    const result = layoutRing(ctx, items, input, members);
    world = result.world;
    ring = result.ring;
    roots = members;
    tiles = [...members];
  } else if (index.roots.length > 0) {
    // A tree with one root packs inside that root; several roots (or flat blocks) share a virtual one.
    const soleRoot = strategy === "tree" && index.roots.length === 1 ? index.roots[0] : -1;
    const items = buildItems(ctx, input, soleRoot, strategy === "flat");
    const top = layoutTree(ctx, items, soleRoot);
    world = { w: top.w, h: top.h };
    roots = soleRoot >= 0 ? [soleRoot] : [...index.roots];
    tiles =
      soleRoot >= 0
        ? [...index.groups[soleRoot].children]
        : index.roots.length > 1
          ? [...index.roots]
          : [];
  }
  world = placeLoose(ctx, world);
  world = { w: Math.max(world.w, 1), h: Math.max(world.h, 1) };

  return {
    strategy,
    world,
    groups: ctx.groups,
    tiles,
    roots,
    nodeCount: index.hosts.length,
    nodeX: ctx.nodeX,
    nodeY: ctx.nodeY,
    portX: ctx.portX,
    portY: ctx.portY,
    leafNodes: ctx.leafNodes,
    cables: ctx.cables,
    panels,
    sections: ctx.sections,
    ring,
    // With nothing to tile there is no machine view and no cell view: the nodes are always drawn.
    lod: tiles.length === 0 ? { cell: 0, leaf: 0 } : { cell: LOD_CELL, leaf: LOD_LEAF },
  };
}

// ---------------------------------------------------------------------------------------------
// Queries

function contains(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function onBar(bar: Rect | null, x: number, y: number): boolean {
  return (
    bar !== null &&
    x >= bar.x &&
    x <= bar.x + bar.w &&
    y >= bar.y - BAR_HIT &&
    y <= bar.y + bar.h + BAR_HIT
  );
}

function hitNode(
  layout: FabricLayout,
  x: number,
  y: number,
  first: number,
  last: number,
  order: Int32Array | null,
) {
  const half = NODE_SIZE / 2;
  for (let k = first; k < last; k++) {
    const node = order ? order[k] : k;
    if (Math.abs(x - layout.nodeX[node]) <= half && Math.abs(y - layout.nodeY[node]) <= half) {
      return { kind: "node", node } as const;
    }
  }
  return null;
}

function descend(layout: FabricLayout, list: number[], x: number, y: number, lod: Lod): Hit | null {
  for (const g of list) {
    const group = layout.groups[g];
    if (!group.placed || !contains(group, x, y)) continue;
    if (group.leaf) {
      if (lod !== "leaf") return { kind: "leaf", group: g };
      const node = hitNode(
        layout,
        x,
        y,
        group.nodeStart,
        group.nodeStart + group.nodeCount,
        layout.leafNodes,
      );
      if (node) return node;
      return onBar(group.bar, x, y) ? { kind: "leaf", group: g } : null;
    }
    if (onBar(group.bar, x, y)) return { kind: "group", group: g };
    // Inside a frame but on none of its parts is a gap.
    return descend(layout, group.children, x, y, lod);
  }
  return null;
}

/** What is under a world point at a zoom level: the node, the leaf (its bar, or its whole block at
 * cell level) or the group (its tile at machine level, its switch bar otherwise). Gaps give null. */
export function hitTest(layout: FabricLayout, x: number, y: number, lod: Lod): Hit | null {
  if (layout.strategy === "lattice") return hitNode(layout, x, y, 0, layout.nodeCount, null);
  if (lod === "machine" && layout.tiles.length > 0) {
    for (const g of layout.tiles) {
      const group = layout.groups[g];
      if (group.placed && contains(group, x, y))
        return { kind: group.leaf ? "leaf" : "group", group: g };
    }
    return null;
  }
  const effective: Lod = lod === "machine" ? "cell" : lod;
  const found = descend(layout, layout.roots, x, y, effective);
  if (found) return found;
  // Bare nodes (no leaf) sit outside every group.
  return effective === "leaf" ? looseNodeAt(layout, x, y) : null;
}

function looseNodeAt(layout: FabricLayout, x: number, y: number): Hit | null {
  const half = NODE_SIZE / 2;
  for (let node = 0; node < layout.nodeCount; node++) {
    if (!Number.isNaN(layout.portX[node])) continue;
    if (Math.abs(x - layout.nodeX[node]) <= half && Math.abs(y - layout.nodeY[node]) <= half) {
      return { kind: "node", node };
    }
  }
  return null;
}

/** Node indices whose centre is inside the box (corners in any order), ascending: drag-box selection. */
export function queryBox(
  layout: FabricLayout,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const found: number[] = [];
  for (let node = 0; node < layout.nodeCount; node++) {
    const x = layout.nodeX[node];
    const y = layout.nodeY[node];
    if (x >= left && x <= right && y >= top && y <= bottom) found.push(node);
  }
  return found;
}
