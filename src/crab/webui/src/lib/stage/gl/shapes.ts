// The instance data of boxes and wires: the map's own rectangles from the layout, and the parts of a
// node's face or inside placed on its tile.

import { TIER_CORE, type Scene } from "@/lib/fabricSceneModel";
import { usualGap } from "@/lib/stage/gl/gaps";
import { KIND, SLOT } from "@/lib/stage/gl/shaders";
import type { FacePart, FaceTone, Rect, Rects, StageLayout } from "@/lib/stage/types";

/** Floats per box: x, y, w, h, radius, fill slot, line slot, alpha, kind, index. */
export const BOX_FLOATS = 10;
/** Floats per wire piece: ends, width, tone slot, dashed, alpha, node, length before it. */
export const WIRE_FLOATS = 10;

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
  /** Marks where the cables sit on their switches. */
  ports: Boxes;
  nodes: Boxes;
}

export function mapBoxes(scene: Scene, layout: StageLayout): MapBoxes {
  const unit = layout.tileH;
  const frames = new Boxes();
  each(layout.cores, (i, r) =>
    frames.add(r.x, r.y, r.w, r.h, unit * 0.5, SLOT.frame, SLOT.frameLine, KIND.core, i),
  );
  each(layout.islands, (i, r) =>
    frames.add(r.x, r.y, r.w, r.h, unit * 0.6, SLOT.frame, SLOT.frameLine, KIND.island, i),
  );
  each(layout.blocks, (_, r) =>
    frames.add(r.x, r.y, r.w, r.h, unit * 0.3, SLOT.bar, SLOT.none, KIND.plain, 0, 0.45),
  );
  const bars = new Boxes();
  for (const b of layout.bars)
    bars.add(
      b.x,
      b.y,
      b.w,
      b.h,
      b.h / 2,
      SLOT.bar,
      SLOT.barLine,
      b.kind === "core" ? KIND.core : KIND.island,
      b.of,
    );
  const switches = new Boxes();
  each(layout.switches, (i, r) => {
    // A core switch drawn as a rail across the whole machine stays quiet: there are dozens.
    const rail = r.w > layout.bounds.w / 2 && scene.switches.tier[i] === TIER_CORE;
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
      rail ? 0.75 : 1,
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
  return { frames, bars, switches, ports: portBoxes(scene, layout), nodes };
}

function portBoxes(scene: Scene, layout: StageLayout): Boxes {
  const ports = new Boxes(scene.cables.n * 2 + scene.nodeCables.n);
  const { lower, upper } = layout.cables;
  const xs = new Float32Array(scene.cables.n * 2);
  const ys = new Float32Array(scene.cables.n * 2);
  xs.set(lower.portX);
  xs.set(upper.portX, scene.cables.n);
  ys.set(lower.portY);
  ys.set(upper.portY, scene.cables.n);
  const gap = usualGap(
    xs.length,
    (i) => xs[i],
    (i) => ys[i],
  );
  const pitch = Math.min(gap, layout.tileH);
  if (!(pitch > 0)) return ports;
  const size = pitch * 0.56;
  const put = (x: number, y: number, kind: number, index: number) =>
    ports.add(
      x - size / 2,
      y - size / 2,
      size,
      size,
      size * 0.25,
      SLOT.cable,
      SLOT.none,
      kind,
      index,
    );
  for (let c = 0; c < scene.cables.n; c++) {
    put(lower.portX[c], lower.portY[c], KIND.port, c);
    put(upper.portX[c], upper.portY[c], KIND.port, c);
  }
  for (let i = 0; i < scene.nodeCables.n; i++)
    put(layout.drops.portX[i], layout.drops.portY[i], KIND.dropPort, i);
  return ports;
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

/** A wire's corners rounded to `radius`, as pieces: the points of the line in order. */
export function roundPath(points: number[], radius: number): number[] {
  const n = points.length / 2;
  if (n < 3 || radius <= 0) return points;
  const out = [points[0], points[1]];
  for (let i = 1; i < n - 1; i++) {
    const [px, py, x, y, nx, ny] = points.slice((i - 1) * 2, (i + 2) * 2);
    const a = Math.hypot(x - px, y - py);
    const b = Math.hypot(nx - x, ny - y);
    const r = Math.min(radius, a / 2, b / 2);
    if (r <= 0) {
      out.push(x, y);
      continue;
    }
    const sx = x + ((px - x) / a) * r;
    const sy = y + ((py - y) / a) * r;
    const ex = x + ((nx - x) / b) * r;
    const ey = y + ((ny - y) / b) * r;
    out.push(sx, sy);
    for (let k = 1; k < 4; k++) {
      const t = k / 4;
      const u = 1 - t;
      out.push(u * u * sx + 2 * u * t * x + t * t * ex, u * u * sy + 2 * u * t * y + t * t * ey);
    }
    out.push(ex, ey);
  }
  out.push(points[n * 2 - 2], points[n * 2 - 1]);
  return out;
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
}

export interface FaceSink {
  boxes: Boxes;
  wires: Records;
  texts: PlacedText[];
}

/** The parts of one tile into world units. `lit` set: the parts not in it step back. */
export function addParts(
  sink: FaceSink,
  parts: readonly FacePart[],
  tile: Rect,
  node: number,
  alpha: number,
  lit: ReadonlySet<string> | null,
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
      const path = roundPath(world, h * 0.025);
      let along = 0;
      for (let i = 0; i + 3 < path.length; i += 2) {
        const at = sink.wires.next();
        const d = sink.wires.data;
        d[at] = path[i];
        d[at + 1] = path[i + 1];
        d[at + 2] = path[i + 2];
        d[at + 3] = path[i + 3];
        d[at + 4] = p.w * h;
        d[at + 5] = TONE[p.tone];
        d[at + 6] = p.dashed ? 1 : 0;
        d[at + 7] = a;
        d[at + 8] = node;
        d[at + 9] = along;
        along += Math.hypot(path[i + 2] - path[i], path[i + 3] - path[i + 1]);
      }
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
      });
    }
  }
}
