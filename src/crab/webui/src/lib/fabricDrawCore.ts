// What every drawing pass shares: the pass state, the world to screen helpers, the lists of what is
// on screen, and the two text helpers. No pass draws anything here.

import { NODE_SIZE, type FabricLayout, type Layers, type Lod, type Rect } from "@/lib/fabricLayout";
import type { LayoutCache } from "@/lib/fabricMapHit";
import type { DrawFrame } from "@/lib/fabricDrawColors";
import type { Focus } from "@/lib/fabricFocus";
import {
  fanAnchor,
  fanRowOf,
  glyphsFit,
  kindOfGroup,
  switchRow,
  type SwitchRow,
} from "@/lib/fabricPhysical";

export type Ctx = CanvasRenderingContext2D;

// Scratch lists reused from frame to frame: which groups and nodes are on screen.
interface Scratch {
  leaves: Int32Array;
  groups: Int32Array;
  nodes: Int32Array;
  selState: Uint8Array;
}

const scratches = new WeakMap<FabricLayout, Scratch>();

export function scratchOf(layout: FabricLayout): Scratch {
  const known = scratches.get(layout);
  if (known) return known;
  const made = {
    leaves: new Int32Array(layout.groups.length),
    groups: new Int32Array(layout.groups.length),
    nodes: new Int32Array(layout.nodeCount),
    selState: new Uint8Array(layout.groups.length),
  };
  scratches.set(layout, made);
  return made;
}

export interface Pass {
  ctx: Ctx;
  f: DrawFrame;
  k: number;
  lod: Lod;
  layers: Layers;
  cache: LayoutCache;
  sc: Scratch;
  leafCount: number;
  groupCount: number;
  nodeCount: number;
  /** The visible rectangle in world units. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Boxes of the group names drawn so far, as x0, y0, x1, y1: later labels keep clear of them. */
  labels: number[];
  /** Selected node count; zero skips every selection test. */
  selected: number;
  /**
   * The links the selection lights (null: nothing selected, or cable load is on the map). While it
   * is set the links it does not light are drawn dimmed, and the lit ones are drawn by the overlay.
   */
  focus: Focus | null;
  /** The lighter preview of the hovered thing's links; null without a hover or with cable load. */
  preview: Focus | null;
}

export const BAR_PX_MIN = 2;
export const FRAME_LABEL_PX = 12;

export function sx(p: Pass, v: number): number {
  return v * p.k + p.f.view.x;
}

export function sy(p: Pass, v: number): number {
  return v * p.k + p.f.view.y;
}

/** A coordinate on the pixel grid's half step, so a one pixel line stays sharp. */
export function crisp(p: Pass, v: number): number {
  const dpr = p.f.dpr;
  return (Math.floor(v * dpr) + 0.5) / dpr;
}

export function seen(p: Pass, r: Rect): boolean {
  return r.x <= p.x1 && r.x + r.w >= p.x0 && r.y <= p.y1 && r.y + r.h >= p.y0;
}

/**
 * Whether the box of a line (world units) touches the view. A link is judged by its own box, never
 * by its ends: one that crosses the view with both ends outside it is on screen.
 */
export function segmentSeen(p: Pass, x1: number, y1: number, x2: number, y2: number): boolean {
  return (
    Math.max(x1, x2) >= p.x0 &&
    Math.min(x1, x2) <= p.x1 &&
    Math.max(y1, y2) >= p.y0 &&
    Math.min(y1, y2) <= p.y1
  );
}

/** Alpha of the links a selection does not light. */
export const DIM_ALPHA = 0.2;

export function roundedPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/** Whether the nodes are painted at all: as chips close up, as one small square each at cell level. */
export function nodesShown(p: Pass): boolean {
  return p.layers.nodes || p.lod === "cell";
}

export function collect(p: Pass): void {
  const { layout } = p.f;
  let leaves = 0;
  let groups = 0;
  for (let g = 0; g < layout.groups.length; g++) {
    const group = layout.groups[g];
    if (!group.placed || !seen(p, group)) continue;
    if (group.leaf) p.sc.leaves[leaves++] = g;
    else p.sc.groups[groups++] = g;
  }
  p.leafCount = leaves;
  p.groupCount = groups;
  // Visible nodes: those of the visible leaves, then nodes that sit in no leaf.
  let nodes = 0;
  const half = NODE_SIZE / 2;
  const take = (node: number) => {
    const x = layout.nodeX[node];
    const y = layout.nodeY[node];
    if (x + half >= p.x0 && x - half <= p.x1 && y + half >= p.y0 && y - half <= p.y1) {
      p.sc.nodes[nodes++] = node;
    }
  };
  if (nodesShown(p)) {
    for (let i = 0; i < leaves; i++) {
      const group = layout.groups[p.sc.leaves[i]];
      for (let j = 0; j < group.nodeCount; j++) take(layout.leafNodes[group.nodeStart + j]);
    }
    for (let j = 0; j < p.cache.loose.length; j++) take(p.cache.loose[j]);
  }
  p.nodeCount = nodes;
}

export function groupSel(p: Pass, g: number): number {
  return p.selected === 0 ? 0 : p.sc.selState[g];
}

export function frameRadius(p: Pass): number {
  return Math.min(8, 0.9 * p.k);
}

export function halo(p: Pass, text: string, x: number, y: number, color = p.f.colors.text2): void {
  const { ctx } = p;
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = p.f.colors.bg;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function textWidth(p: Pass, text: string): number {
  return p.ctx.measureText(text).width;
}

/**
 * The colour under a pixel: a frame's fill inside a frame (or a tile at machine level), the
 * canvas's own colour elsewhere. A plate in it hides what runs behind a label without showing.
 */
export function backdropAt(p: Pass, x: number, y: number): string {
  const { layout } = p.f;
  const inside = (g: Rect) =>
    x >= sx(p, g.x) && x <= sx(p, g.x + g.w) && y >= sy(p, g.y) && y <= sy(p, g.y + g.h);
  if (p.lod === "machine" && layout.tiles.length > 0) {
    for (const t of layout.tiles)
      if (layout.groups[t].placed && inside(layout.groups[t])) return p.f.colors.frame;
    return p.f.colors.bg;
  }
  for (let i = 0; i < p.groupCount; i++) {
    const g = layout.groups[p.sc.groups[i]];
    if (g.framed && inside(g)) return p.f.colors.frame;
  }
  return p.f.colors.bg;
}

/**
 * Text on an opaque plate: what runs behind a label (uplink lines, fans, rails, frame edges) stops
 * at the plate, so the words always read. `half` is half the plate's height in pixels; the plate
 * follows the context's `textAlign` and the text's own width.
 */
export function plate(
  p: Pass,
  text: string,
  x: number,
  y: number,
  color = p.f.colors.text2,
  half = 7,
): void {
  const { ctx } = p;
  const w = ctx.measureText(text).width;
  const left = ctx.textAlign === "center" ? x - w / 2 : ctx.textAlign === "right" ? x - w : x;
  ctx.fillStyle = backdropAt(p, x, y);
  ctx.fillRect(left - 3, y - half, w + 6, 2 * half);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/**
 * The row of switch glyphs of a group when this frame draws it: the preset documents the group's
 * switches, the level draws the group's own switch (a tile at machine level has none) and the
 * glyphs have room at this zoom. Null draws the plain bar.
 */
export function rowShown(p: Pass, group: number): SwitchRow | null {
  if (p.f.index.physical == null) return null;
  if (p.lod === "machine" && p.cache.tileFlag[group] === 1) return null;
  const row = switchRow(p.f.layout, p.f.index, group);
  return row !== null && glyphsFit(row, p.k) ? row : null;
}

/** Most parallel lines a node's links are drawn as. */
const NODE_LINES_MAX = 4;

/** How many lines a node's cable is drawn as: its documented link count (at most four), else one. */
export function nodeLineCount(p: Pass, node: number): number {
  if (p.f.index.physical == null) return 1;
  const leaf = p.f.index.leafOf[node];
  const count = leaf < 0 ? 1 : (kindOfGroup(p.f.index, leaf)?.node_links?.count ?? 1);
  return Math.max(1, Math.min(NODE_LINES_MAX, count));
}

/** One leaf's uplink bundle drawn as a fan: from the leaf's top to the row of spines above it. */
export interface Fan {
  cable: number;
  x1: number;
  y1: number;
  /** Where the bundle meets the glyph row, in world units. */
  ax: number;
  ay: number;
  row: SwitchRow;
}

/** The fan of an uplink cable of a leaf at this zoom, or null when it is the plain bus line. */
export function fanOfCable(p: Pass, cable: number): Fan | null {
  if (p.f.index.physical == null || p.lod === "machine") return null;
  const c = p.f.layout.cables[cable];
  const leaf = p.cache.cableFrom[cable];
  if (c.kind !== "uplink" || leaf < 0) return null;
  const row = fanRowOf(p.f.layout, p.f.index, leaf, p.k);
  if (row === null) return null;
  const anchor = fanAnchor(row, c.x1);
  return { cable, x1: c.x1, y1: c.y1, ax: anchor.x, ay: anchor.y, row };
}
