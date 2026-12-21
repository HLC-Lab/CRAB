// What sits on top of the picture: selection rings, the "mine" outlines, the hover highlight and
// the drag box.

import { coreWiring } from "@/lib/fabricCoreWiring";
import { NODE_SIZE, type Rect } from "@/lib/fabricLayout";
import {
  crisp,
  fanOfCable,
  frameRadius,
  roundedPath,
  sx,
  sy,
  type Pass,
} from "@/lib/fabricDrawCore";
import { baseWidth, traceCable } from "@/lib/fabricDrawCables";
import { barPx } from "@/lib/fabricDrawGroups";
import { stubOf } from "@/lib/fabricDrawTraffic";

/** A group with every node selected is outlined solid; one with some selected, the same but dashed. */
const PARTIAL_DASH = [4, 3];
/** A selected chip gets its inner ring from this many pixels wide. */
const INNER_RING_MIN_PX = 8;

/** Below this scale a leaf of a fully selected cell is not outlined on its own. */
const LEAF_RING_MIN_K = 14;

/** Whether a framed group above `group` is selected whole. */
function insideSelectedCell(p: Pass, group: number): boolean {
  const { layout } = p.f;
  for (let g = layout.groups[group].parent; g >= 0; g = layout.groups[g].parent) {
    if (layout.groups[g].framed && p.sc.selState[g] === 2) return true;
  }
  return false;
}

export function drawGroupRings(p: Pass): void {
  if (p.selected === 0) return;
  const { ctx } = p;
  const { layout } = p.f;
  const o = 1.5;
  const rects: number[] = [];
  if (p.lod === "machine" && layout.tiles.length > 0) rects.push(...layout.tiles);
  else {
    for (let i = 0; i < p.groupCount; i++)
      if (layout.groups[p.sc.groups[i]].framed) rects.push(p.sc.groups[i]);
    // A leaf inside a whole selected cell needs no outline of its own while it is small: the
    // cell's says it. Closer up each leaf is outlined again.
    for (let i = 0; i < p.leafCount; i++) {
      if (p.k < LEAF_RING_MIN_K && insideSelectedCell(p, p.sc.leaves[i])) continue;
      rects.push(p.sc.leaves[i]);
    }
  }
  for (const wantFull of [true, false]) {
    ctx.beginPath();
    let any = false;
    for (const g of rects) {
      const state = p.sc.selState[g];
      if (state === 0 || (state === 2) !== wantFull) continue;
      const r = layout.groups[g];
      const x = sx(p, r.x) - o;
      const y = sy(p, r.y) - o;
      const w = r.w * p.k + 2 * o;
      const h = r.h * p.k + 2 * o;
      roundedPath(ctx, x, y, w, h, frameRadius(p));
      any = true;
    }
    if (!any) continue;
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.f.colors.select;
    if (!wantFull) ctx.setLineDash(PARTIAL_DASH);
    ctx.stroke();
    if (!wantFull) ctx.setLineDash([]);
  }
}

export function drawNodeRings(p: Pass): void {
  const selection = p.f.selection;
  if (!p.layers.nodes || selection === null || p.selected === 0 || p.nodeCount === 0) return;
  const { ctx } = p;
  const big = p.k >= 14;
  const o = big ? 2.5 : 1.5;
  const size = Math.max(1, p.k * NODE_SIZE) + 2 * o;
  const radius = big ? Math.min(p.k * 0.16, 6) + o : 1;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    if (!selection.has(node)) continue;
    const x = sx(p, p.f.layout.nodeX[node] - NODE_SIZE / 2) - o;
    const y = sy(p, p.f.layout.nodeY[node] - NODE_SIZE / 2) - o;
    roundedPath(ctx, x, y, size, size, radius);
    any = true;
  }
  if (!any) return;
  ctx.lineWidth = big ? 2 : 1.25;
  ctx.strokeStyle = p.f.colors.select;
  ctx.stroke();
  // A 1 px ring just inside the chip too, where the chip is big enough to hold one.
  if (p.k < INNER_RING_MIN_PX) return;
  const inset = 1.5;
  const chip = Math.max(1, p.k * NODE_SIZE) - 2 * inset;
  const inner = Math.max(0, (big ? Math.min(p.k * 0.16, 6) : 0) - inset);
  ctx.beginPath();
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    if (!selection.has(node)) continue;
    const x = sx(p, p.f.layout.nodeX[node] - NODE_SIZE / 2) + inset;
    const y = sy(p, p.f.layout.nodeY[node] - NODE_SIZE / 2) + inset;
    roundedPath(ctx, x, y, chip, chip, inner);
  }
  ctx.lineWidth = 1;
  ctx.stroke();
}

export function drawOutlines(p: Pass): void {
  const overlay = p.f.overlay;
  if (!overlay || !overlay.outline || !p.layers.nodes || p.nodeCount === 0) return;
  const { ctx } = p;
  const o = p.k >= 14 ? 1.8 : 0.8;
  const size = Math.max(1, p.k * NODE_SIZE) + 2 * o;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    if (overlay.outline[node] === 0) continue;
    const x = sx(p, p.f.layout.nodeX[node] - NODE_SIZE / 2) - o;
    const y = sy(p, p.f.layout.nodeY[node] - NODE_SIZE / 2) - o;
    roundedPath(p.ctx, x, y, size, size, Math.min(5, p.k * 0.2 + o));
    any = true;
  }
  if (!any) return;
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = p.f.colors.mine;
  ctx.stroke();
}

export function drawHover(p: Pass): void {
  const target = p.f.hover;
  if (target === null) return;
  const { ctx } = p;
  const { layout, colors } = p.f;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = colors.hover;
  if (target.kind === "cable") {
    const c = layout.cables[target.cable];
    if (!c) return;
    ctx.beginPath();
    const fan = fanOfCable(p, target.cable);
    if (fan !== null) {
      ctx.moveTo(sx(p, fan.x1), sy(p, fan.y1));
      ctx.lineTo(sx(p, fan.ax), sy(p, fan.ay));
      ctx.lineWidth = baseWidth(p, c.kind) + 1.5;
      ctx.stroke();
      return;
    }
    traceCable(p, c, stubOf(p, c));
    ctx.lineWidth = baseWidth(p, c.kind) + 1.5;
    ctx.stroke();
    return;
  }
  if (target.kind === "bundle") {
    const l = coreWiring(layout, p.f.index)[target.link];
    if (l === undefined) return;
    ctx.beginPath();
    ctx.moveTo(sx(p, l.x1), sy(p, l.y1));
    ctx.lineTo(sx(p, l.x2), sy(p, l.y2));
    ctx.lineWidth = 2.5;
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  if (target.kind === "node") {
    const size = Math.max(1, p.k * NODE_SIZE);
    const x = sx(p, layout.nodeX[target.node] - NODE_SIZE / 2) - 1.5;
    const y = sy(p, layout.nodeY[target.node] - NODE_SIZE / 2) - 1.5;
    roundedPath(ctx, x, y, size + 3, size + 3, p.k >= 10 ? Math.min(p.k * 0.16, 6) + 1.5 : 1);
  } else {
    const g = layout.groups[target.group];
    const inLeaf = target.kind === "leaf" && p.layers.nodes;
    const r: Rect = inLeaf && g.bar ? g.bar : g;
    const h = inLeaf && g.bar ? barPx(p, g.bar, 7) : r.h * p.k;
    roundedPath(ctx, sx(p, r.x) - 3, sy(p, r.y) - 3, r.w * p.k + 6, h + 6, 3);
  }
  ctx.stroke();
}

export function drawBox(p: Pass): void {
  const box = p.f.box;
  if (!box) return;
  const { ctx } = p;
  const x = Math.min(box.x0, box.x1);
  const y = Math.min(box.y0, box.y1);
  const w = Math.abs(box.x1 - box.x0);
  const h = Math.abs(box.y1 - box.y0);
  ctx.globalAlpha = 0.14;
  ctx.fillStyle = p.f.colors.select;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.select;
  ctx.strokeRect(crisp(p, x), crisp(p, y), w, h);
}
