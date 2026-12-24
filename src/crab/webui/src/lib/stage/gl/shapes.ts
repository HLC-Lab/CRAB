// The instance data of boxes and wires: the map's own rectangles from the layout, and the parts of a
// node's face or inside placed on its tile.

import { FORM_BOX, FORM_MESH, hasBoxCore, TIER_CORE, type Scene } from "@/lib/fabricSceneModel";
import {
  dropLines,
  LINE_FLOATS,
  NO_LANE,
  type DropLines,
  type Lines,
  type Tiers,
} from "@/lib/stage/gl/bundles";
import { usualGap } from "@/lib/stage/gl/gaps";
import { KIND, SLOT, WIRE } from "@/lib/stage/gl/shaders";
import type { FacePart, FaceTone, Rect, Rects, StageLayout } from "@/lib/stage/types";

/** Floats per box: x, y, w, h, radius, fill slot, line slot, alpha, kind, index. */
export const BOX_FLOATS = 10;
/**
 * Floats per wire piece: two points (an arc: its corner and the point before it), width, tone slot or
 * cable line, flags (`WIRE`), alpha, node, length before it, radius at each end, the point after.
 */
export const WIRE_FLOATS = 14;

/** A growing list of fixed-size float records. */
export class Records {
  data: Float32Array;
  n = 0;

  constructor(
    readonly floats: number,
    room = 64,
  ) {
    this.data = new Float32Array(floats * room);
  }

  /** The offset of the next record, with room made for it. */
  next(): number {
    const at = this.n++ * this.floats;
    if (at + this.floats > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    return at;
  }

  view(): Float32Array {
    return this.data.subarray(0, this.n * this.floats);
  }
}

export class Boxes extends Records {
  constructor(room?: number) {
    super(BOX_FLOATS, room);
  }

  add(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    fill: number,
    line: number,
    kind: number,
    index: number,
    alpha = 1,
  ): void {
    const at = this.next();
    const d = this.data;
    d[at] = x;
    d[at + 1] = y;
    d[at + 2] = w;
    d[at + 3] = h;
    d[at + 4] = radius;
    d[at + 5] = fill;
    d[at + 6] = line;
    d[at + 7] = alpha;
    d[at + 8] = kind;
    d[at + 9] = index;
  }
}

function each(r: Rects, fn: (i: number, rect: Rect) => void): void {
  for (let i = 0; i < r.n; i++)
    if (r.w[i] > 0 && r.h[i] > 0) fn(i, { x: r.x[i], y: r.y[i], w: r.w[i], h: r.h[i] });
}

export interface MapBoxes {
  /** Under the cables: island and core group frames, hardware blocks. */
  frames: Boxes;
  bars: Boxes;
  switches: Boxes;
  /** Marks where the cables sit on their switches: a set for each set of lines that ends on them,
   * so each shows when its lines are there. */
  ports: { local: Boxes; core: Boxes; drops: Boxes };
  nodes: Boxes;
}

export function mapBoxes(
  scene: Scene,
  layout: StageLayout,
  drops = dropLines(scene, layout),
): MapBoxes {
  const unit = layout.tileH;
  const frames = new Boxes();
  if (hasBoxCore(scene)) {
    each(layout.cores, (i, r) =>
      frames.add(r.x, r.y, r.w, r.h, unit * 0.5, SLOT.frame, SLOT.frameLine, KIND.core, i),
    );
  }
  if (layout.frames) {
    // A nested frame is darker than the islands in it: a box round boxes.
    each(layout.frames, (i, r) =>
      frames.add(r.x, r.y, r.w, r.h, unit, SLOT.frame, SLOT.frameLine, KIND.plain, i, 0.55),
    );
  }
  each(layout.islands, (i, r) =>
    frames.add(r.x, r.y, r.w, r.h, unit * 0.6, SLOT.frame, SLOT.frameLine, KIND.island, i),
  );
  each(layout.blocks, (_, r) =>
    frames.add(r.x, r.y, r.w, r.h, unit * 0.3, SLOT.bar, SLOT.none, KIND.plain, 0, 0.45),
  );
  const bars = new Boxes();
  const meshed = scene.hasCore && scene.switches.form[scene.coreIds[0]] === FORM_MESH;
  for (const b of layout.bars) {
    // The mesh bar is two bright lines: it is a thing of its own, not a shelf under switches.
    const wire = meshed && b.kind === "core";
    bars.add(
      b.x,
      b.y,
      b.w,
      b.h,
      b.h / 2,
      wire ? SLOT.switchLine : SLOT.bar,
      wire ? SLOT.none : SLOT.barLine,
      b.kind === "core" ? KIND.core : KIND.island,
      b.of,
    );
  }
  // A dot where a trunk ends on the bar: lines meet there, and two that face each other do not cross.
  if (scene.hasCore && !hasBoxCore(scene)) trunkDots(scene, layout, bars);
  const switches = new Boxes();
  each(layout.switches, (i, r) => {
    // Bars and joints are drawn as bars: a box would claim a switch.
    if (scene.switches.form[i] !== FORM_BOX) return;
    // A core switch drawn as a rail across the whole machine stays quiet: there are dozens.
    const rail = isRail(scene, layout, i);
    switches.add(
      r.x,
      r.y,
      r.w,
      r.h,
      Math.min(r.h * 0.18, unit * 0.3),
      SLOT.switch,
      rail ? SLOT.none : SLOT.switchLine,
      rail ? KIND.rail : KIND.switch,
      i,
      rail ? 0.45 : 1,
    );
  });
  const nodes = new Boxes(scene.nodes.n);
  for (let i = 0; i < scene.nodes.n; i++)
    nodes.add(
      layout.nodes.x[i],
      layout.nodes.y[i],
      layout.tileW,
      layout.tileH,
      unit * 0.14,
      SLOT.node,
      SLOT.none,
      KIND.node,
      i,
    );
  return { frames, bars, switches, ports: portBoxes(scene, layout, drops), nodes };
}

/** A dot where each group's trunk meets the mesh bar or the joint. */
function trunkDots(scene: Scene, layout: StageLayout, into: Boxes): void {
  const { trunkX, trunkY } = layout.cables.upper;
  // Sized by the line it sits on: a joint is thin, and a big dot there would look like a switch.
  const line = layout.bars.find((b) => b.kind === "core")?.h ?? 0;
  const size = Math.min(layout.tileH * 1.1, 2.6 * line);
  const seen = new Set<number>();
  for (let c = 0; c < scene.cables.n; c++) {
    const island = scene.cables.island[c];
    if (scene.cables.group[c] < 0 || seen.has(island)) continue;
    seen.add(island);
    const x = trunkX[c] - size / 2;
    const y = trunkY[c] - size / 2;
    into.add(x, y, size, size, size / 2, SLOT.switchLine, SLOT.none, KIND.core, 0);
  }
}

export interface Rails {
  /** Core switches drawn across the machine, named by group and place in it. */
  rows: { x: number; w: number; y: number; h: number; text: string }[];
}

/** A rail this high, css px, has its name; a lower one is named by its group's plate. */
export const RAIL_NAMED = 16;

function isRail(scene: Scene, layout: StageLayout, i: number): boolean {
  if (scene.switches.tier[i] !== TIER_CORE || scene.switches.form[i] !== FORM_BOX) return false;
  return layout.switches.w[i] > layout.bounds.w / 2;
}

export function railsOf(scene: Scene, layout: StageLayout): Rails {
  const { switches: sw, cores } = layout;
  const rows: Rails["rows"] = [];
  for (let g = 0; g < cores.n; g++) {
    const inside: number[] = [];
    for (let i = 0; i < sw.n; i++) {
      const y = sw.y[i] + sw.h[i] / 2;
      if (isRail(scene, layout, i) && y >= cores.y[g] && y <= cores.y[g] + cores.h[g])
        inside.push(i);
    }
    inside.sort((a, b) => sw.y[a] - sw.y[b]);
    inside.forEach((i) => {
      const y = sw.y[i] + sw.h[i] / 2;
      rows.push({ x: sw.x[i], w: sw.w[i], y, h: sw.h[i], text: scene.labelOf(i) });
    });
  }
  return { rows };
}

/**
 * Where the core lines end on the rails: a plate across the group under each trunk, a dot on its rail
 * under each switch's line. Nothing where the core is drawn as boxes: the lines end on their bars.
 */
export function coreMarks(
  layout: StageLayout,
  core: Tiers,
  plated = true,
): { landings: Lines; dots: Boxes; trunkWidth: number } {
  const { trunk, pair } = core;
  const t = trunk.data;
  const gap = usualGap(
    trunk.n,
    (i) => t[i * LINE_FLOATS + 2],
    (i) => t[i * LINE_FLOATS + 3],
  );
  const trunkWidth = gap > 0 ? (0.45 * gap) / trunk.count.reduce((a, b) => Math.max(a, b), 1) : 0;
  const data = new Float32Array(trunk.n * LINE_FLOATS);
  const dots = new Boxes();
  // A mark lights as one of its line's cables does.
  const cableOf = (lines: Lines) => {
    const cable = new Int32Array(lines.n);
    lines.of.forEach((at, c) => {
      if (at >= 0) cable[at] = c;
    });
    return cable;
  };
  const straight = (d: Float32Array, o: number) => d[o] === d[o + 2];
  for (let i = 0; i < trunk.n; i++) {
    const o = i * LINE_FLOATS;
    const g = t[o + 13];
    data[o + 10] = NO_LANE;
    data[o + 11] = i;
    data[o + 12] = t[o + 12];
    data[o + 13] = g;
    // A trunk with nowhere to land keeps its place with no length, so the lines stay in step.
    if (!plated || g < 0 || !straight(t, o) || !(layout.cores.h[g] > 0)) continue;
    const top = layout.cores.y[g] + layout.cores.h[g] * 0.07;
    const foot = top + layout.cores.h[g] * 0.86;
    for (const k of [o, o + 4]) data.set([t[o], top, t[o], foot], k);
  }
  const pairCable = cableOf(pair);
  const size = layout.tileH * 0.5;
  const p = pair.data;
  for (let i = 0; i < pair.n; i++) {
    const o = i * LINE_FLOATS + 4;
    const upper = i * LINE_FLOATS;
    if (!straight(p, o - 4) && p[upper + 4] !== p[upper + 6]) continue;
    const x = p[o];
    const y = p[o + 1];
    dots.add(
      x - size / 2,
      y - size / 2,
      size,
      size,
      size / 2,
      SLOT.cable,
      SLOT.none,
      KIND.port,
      pairCable[i],
    );
  }
  return { landings: { ...trunk, data }, dots, trunkWidth };
}

/** A port's mark, as a share of a tile's height, and of the room between two ports of one side. */
export const PORT_SIZE = 0.13;
const PORT_FILL = 0.56;
/** Of the room of one of a node's several cables, what its narrow mark takes. */
const CABLE_FILL = 0.8;

function portBoxes(scene: Scene, layout: StageLayout, drops: DropLines): MapBoxes["ports"] {
  const local = new Boxes(scene.cables.n * 2);
  const core = new Boxes();
  const node = new Boxes(scene.nodeCables.n);
  const { lower, upper } = layout.cables;
  // One size whatever is known: a switch with a single uncounted uplink must not grow a slab. Only a
  // side crowded with ports shrinks its marks.
  const { switches: model } = scene;
  const sizeOf = (s: number, side: "up" | "dn") => {
    const room = layout.switches.w[s] / Math.max(1, model[side][s]);
    return Math.min(PORT_SIZE * layout.tileH, PORT_FILL * room);
  };
  const put = (
    into: Boxes,
    x: number,
    y: number,
    w: number,
    h: number,
    kind: number,
    index: number,
  ) => into.add(x - w / 2, y - h / 2, w, h, w * 0.25, SLOT.cable, SLOT.none, kind, index);
  // Only a box has ports to mark: a cable that ends on a bar ends on nothing countable.
  const box = (s: number) => scene.switches.form[s] === FORM_BOX;
  for (let c = 0; c < scene.cables.n; c++) {
    const { a, b, kind } = scene.cables;
    // Kind 0 is leaf to spine, as `bundlesOf` splits them.
    const into = kind[c] === 0 ? local : core;
    const low = sizeOf(a[c], "up");
    const high = sizeOf(b[c], "dn");
    if (box(a[c])) put(into, lower.portX[c], lower.portY[c], low, low, KIND.port, c);
    if (box(b[c])) put(into, upper.portX[c], upper.portY[c], high, high, KIND.port, c);
  }
  // A mark a cable: a node's several stand side by side, each under its own line.
  const several = new Uint8Array(scene.nodeCables.n);
  drops.port.forEach((room, line) => {
    if (room > 0) several[drops.cable[line]] += 1;
  });
  drops.port.forEach((room, line) => {
    const k = drops.cable[line];
    const s = scene.nodeCables.sw[k];
    if (room <= 0 || !box(s)) return;
    const size = sizeOf(s, "dn");
    const w = several[k] > 1 ? Math.min(size, CABLE_FILL * room) : size;
    const o = line * LINE_FLOATS + 4;
    put(node, drops.data[o], drops.data[o + 1], w, size, KIND.dropPort, k);
  });
  return { local, core, drops: node };
}

const TONE: Record<FaceTone, number> = {
  panel: SLOT.panel,
  well: SLOT.well,
  edge: SLOT.edge,
  text: SLOT.text,
  soft: SLOT.soft,
  state: SLOT.node,
  cpu: SLOT.cpu,
  memory: SLOT.memory,
  gpu: SLOT.gpu,
  nvlink: SLOT.nvlink,
  nic: SLOT.nic,
  net: SLOT.net,
  pcie: SLOT.pcie,
};

/** What every piece of one wire shares. */
export interface WireStyle {
  width: number;
  /** A tone slot, or with `WIRE.cable` the node cable's line. */
  tone: number;
  /** `WIRE.dashed` and `WIRE.cable`. */
  flags: number;
  alpha: number;
  node: number;
}

/**
 * A wire through `points` (x, y in turn) as straight pieces and quarter circles of `radius` round its
 * right-angled corners, the last one too of a wire that closes on itself. Other corners are joined by
 * round caps.
 */
export function addWire(to: Records, points: number[], radius: number, style: WireStyle): void {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [points[i], points[i + 1]];
    if (xs.length && xs[xs.length - 1] === x && ys[ys.length - 1] === y) continue;
    xs.push(x);
    ys.push(y);
  }
  let n = xs.length;
  const closed = n > 3 && xs[0] === xs[n - 1] && ys[0] === ys[n - 1];
  if (closed) n--;
  if (n < 2) return;
  const length = (i: number, j: number) => Math.hypot(xs[j] - xs[i], ys[j] - ys[i]);
  const round = xs.slice(0, n).map((_, i) => {
    if (!closed && (i === 0 || i === n - 1)) return 0;
    const [p, q] = [(i + n - 1) % n, (i + 1) % n];
    const [a, b] = [length(p, i), length(i, q)];
    const along = (xs[i] - xs[p]) * (xs[q] - xs[i]) + (ys[i] - ys[p]) * (ys[q] - ys[i]);
    return Math.abs(along) > 1e-3 * a * b ? 0 : Math.min(radius, a / 2, b / 2);
  });
  let along = 0;
  const put = (ends: number[], flags: number, r0: number, r1: number, next: number[]) => {
    const at = to.next();
    to.data.set(
      [...ends, style.width, style.tone, style.flags | flags, style.alpha, style.node, along],
      at,
    );
    to.data.set([r0, r1, next[0], next[1]], at + 10);
  };
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const [r0, r1] = [round[i], round[j]];
    const free0 = !closed && i === 0;
    const free1 = !closed && j === n - 1;
    put(
      [xs[i], ys[i], xs[j], ys[j]],
      (free0 ? WIRE.end0 : r0 === 0 ? WIRE.round0 : 0) |
        (free1 ? WIRE.end1 : r1 === 0 ? WIRE.round1 : 0),
      r0,
      r1,
      [0, 0],
    );
    along += length(i, j) - r0 - r1;
    if (r1 === 0) continue;
    const q = (j + 1) % n;
    put([xs[j], ys[j], xs[i], ys[i]], WIRE.arc, r1, 0, [xs[q], ys[q]]);
    along += (Math.PI / 2) * r1;
  }
}

/** A line of text of a face, in world units, still to be set. */
export interface PlacedText {
  text: string;
  /** The anchor `align` says, on the text's middle line. */
  x: number;
  y: number;
  size: number;
  max: number;
  align: "left" | "center" | "right";
  tone: FaceTone;
  font: "ui" | "mono";
  strong: boolean;
  alpha: number;
  node: number;
  /** Drawn at any size. */
  keep?: boolean;
}

export interface FaceSink {
  boxes: Boxes;
  wires: Records;
  texts: PlacedText[];
}

/**
 * The parts of one tile into world units. `lit` set: the parts not in it step back. `cable` set: a
 * wire that reaches the tile's left edge is one of the node's network cables: `cable` gives the line
 * of the map nearest to its height (a share of the tile) and that line's own height, where its last
 * run is drawn. Cables the map draws as one join into it there.
 */
export function addParts(
  sink: FaceSink,
  parts: readonly FacePart[],
  tile: Rect,
  node: number,
  alpha: number,
  lit: ReadonlySet<string> | null,
  cable?: (v: number) => { line: number; v: number } | null,
): void {
  const { x, y, w, h } = tile;
  for (const p of parts) {
    const a = lit && !lit.has(p.id) ? alpha * 0.3 : alpha;
    if (p.type === "box") {
      sink.boxes.add(
        x + p.x * w,
        y + p.y * h,
        p.w * w,
        p.h * h,
        p.r * h,
        TONE[p.fill],
        p.line === null ? SLOT.none : TONE[p.line],
        KIND.part,
        node,
        a,
      );
    } else if (p.type === "wire") {
      const world = p.points.map((v, i) => (i % 2 === 0 ? x + v * w : y + v * h));
      const last = p.points.length - 2;
      const out = cable && p.points[last] === 0 ? cable(p.points[last + 1]) : null;
      if (out) {
        world[last + 1] = y + out.v * h;
        if (p.points[last - 1] === p.points[last + 1]) world[last - 1] = world[last + 1];
      }
      addWire(sink.wires, world, h * 0.025, {
        width: p.w * h,
        tone: out ? out.line : TONE[p.tone],
        flags: (p.dashed ? WIRE.dashed : 0) | (out ? WIRE.cable : 0),
        alpha: a,
        node,
      });
    } else {
      sink.texts.push({
        text: p.text,
        x: x + p.x * w,
        y: y + p.y * h,
        size: p.size * h,
        max: p.max * w,
        align: p.align,
        tone: p.tone,
        font: p.font,
        strong: p.strong,
        alpha: a,
        node,
        keep: p.keep,
      });
    }
  }
}
