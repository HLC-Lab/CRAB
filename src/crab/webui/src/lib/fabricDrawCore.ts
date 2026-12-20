// What every drawing pass shares: the pass state, the world to screen helpers, the lists of what is
// on screen, and the two text helpers. No pass draws anything here.

import { NODE_SIZE, type FabricLayout, type Layers, type Lod, type Rect } from "@/lib/fabricLayout";
import type { LayoutCache } from "@/lib/fabricMapHit";
import type { DrawFrame } from "@/lib/fabricDrawColors";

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
