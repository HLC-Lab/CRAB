// Groups: the selection state per group, frames and machine-level tiles with their state
// fractions, switch bars, leaf bands, ports, node cables and the lattice's plane panels.

import { BUCKET_COUNT } from "@/lib/fabricIndex";
import { NODE_SIZE, type Rect } from "@/lib/fabricLayout";
import {
  BAR_PX_MIN,
  crisp,
  frameRadius,
  roundedPath,
  seen,
  sx,
  sy,
  type Pass,
} from "@/lib/fabricDrawCore";

export function computeSelection(p: Pass): void {
  const selection = p.f.selection;
  p.selected = selection ? selection.count() : 0;
  if (selection === null || p.selected === 0) return;
  const { groups } = p.f.index;
  const state = (g: number) => {
    const s = selection.groupState(groups[g].ranges);
    p.sc.selState[g] = s === "all" ? 2 : s === "partial" ? 1 : 0;
  };
  if (p.lod === "machine" && p.f.layout.tiles.length > 0) {
    for (const g of p.f.layout.tiles) state(g);
    return;
  }
  for (let i = 0; i < p.groupCount; i++) state(p.sc.groups[i]);
  for (let i = 0; i < p.leafCount; i++) state(p.sc.leaves[i]);
}

export function drawFrames(p: Pass, list: ArrayLike<number>, count: number): void {
  const { ctx } = p;
  const { groups } = p.f.layout;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < count; i++) {
    const g = groups[list[i]];
    if (!g.framed) continue;
    roundedPath(
      ctx,
      crisp(p, sx(p, g.x)),
      crisp(p, sy(p, g.y)),
      g.w * p.k,
      g.h * p.k,
      frameRadius(p),
    );
    any = true;
  }
  if (!any) return;
  ctx.fillStyle = p.f.colors.frame;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.frameBorder;
  ctx.stroke();
}

export function drawTiles(p: Pass): void {
  const { ctx } = p;
  const { layout, colors } = p.f;
  ctx.beginPath();
  for (const t of layout.tiles) {
    const g = layout.groups[t];
    if (!g.placed || !seen(p, g)) continue;
    roundedPath(
      ctx,
      crisp(p, sx(p, g.x)),
      crisp(p, sy(p, g.y)),
      g.w * p.k,
      g.h * p.k,
      frameRadius(p),
    );
  }
  ctx.fillStyle = colors.frame;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.frameBorder;
  ctx.stroke();
  const states = p.f.states;
  // With jobs on the map the leaves carry the colour, not a bar of state fractions.
  if (states === null || p.f.overlay?.leafColor) return;
  // The state fractions: one stacked bar along the foot of each tile.
  for (const t of layout.tiles) {
    const g = layout.groups[t];
    if (!g.placed || !seen(p, g)) continue;
    const total = p.f.index.groups[t].count;
    if (total === 0) continue;
    const h = Math.min(28, Math.max(4, g.h * p.k * 0.28));
    const inset = Math.min(4, g.w * p.k * 0.05);
    const x = sx(p, g.x) + inset;
    const w = g.w * p.k - 2 * inset;
    const y = sy(p, g.y + g.h) - inset - h;
    let used = 0;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      const n = states.counts[t * BUCKET_COUNT + b];
      if (n === 0) continue;
      const x0 = x + (used / total) * w;
      used += n;
      ctx.fillStyle = colors.states[b];
      ctx.fillRect(x0, y, Math.max(1, (n / total) * w), h);
    }
  }
}

/** Leaf bodies at cell level: the leaf's nodes as a stacked bar of state fractions. */
export function drawLeafBands(p: Pass): void {
  const states = p.f.states;
  if (states === null) return;
  const { ctx } = p;
  const { layout, colors } = p.f;
  for (let b = 0; b < BUCKET_COUNT; b++) {
    ctx.fillStyle = colors.states[b];
    for (let i = 0; i < p.leafCount; i++) {
      const g = p.sc.leaves[i];
      const group = layout.groups[g];
      const total = p.f.index.groups[g].count;
      if (total === 0 || group.bar === null) continue;
      const n = states.counts[g * BUCKET_COUNT + b];
      if (n === 0) continue;
      let before = 0;
      for (let c = 0; c < b; c++) before += states.counts[g * BUCKET_COUNT + c];
      const top = sy(p, group.bar.y + group.bar.h) + 1;
      const h = Math.max(2, sy(p, group.y + group.h) - top);
      const w = group.bar.w * p.k;
      ctx.fillRect(sx(p, group.bar.x) + (before / total) * w, top, Math.max(1, (n / total) * w), h);
    }
  }
}

export function barPx(p: Pass, bar: Rect, max: number): number {
  return Math.min(max, Math.max(BAR_PX_MIN, bar.h * p.k));
}

export function drawBars(p: Pass): void {
  const { ctx } = p;
  const { layout, colors } = p.f;
  const wantLeaf = p.layers.leaves;
  const fill = (color: string, list: ArrayLike<number>, count: number, max: number) => {
    ctx.beginPath();
    let any = false;
    for (let i = 0; i < count; i++) {
      const bar = layout.groups[list[i]].bar;
      if (bar === null) continue;
      any = true;
      const h = barPx(p, bar, max);
      const w = Math.max(1, bar.w * p.k);
      const x = sx(p, bar.x);
      const y = sy(p, bar.y);
      if (p.lod === "machine") ctx.rect(x, y, w, h);
      else roundedPath(ctx, x, y, w, h, Math.min(3, h * 0.35));
    }
    if (any) {
      ctx.fillStyle = color;
      ctx.fill();
    }
  };
  if (wantLeaf)
    fill(colors.barLeaf, p.sc.leaves, p.leafCount, p.f.layout.strategy === "flat" ? 10 : 7);
  // Group switches, by level: the top one lighter than the cells'.
  const tops: number[] = [];
  const mids: number[] = [];
  const source = p.lod === "machine" ? layout.roots : p.sc.groups;
  const count = p.lod === "machine" ? layout.roots.length : p.groupCount;
  for (let i = 0; i < count; i++) {
    const g = source[i];
    if (p.lod === "machine" && p.cache.tileFlag[g] === 1) continue;
    (layout.groups[g].level >= 2 ? tops : mids).push(g);
  }
  fill(colors.barTop, tops, tops.length, 9);
  fill(colors.barCell, mids, mids.length, 9);
}

export function drawPorts(p: Pass): void {
  if (!p.layers.ports) return;
  const { ctx } = p;
  const { layout } = p.f;
  const r = Math.min(2, Math.max(1.2, p.k * 0.045));
  if (p.k * 1.6 < 7) return;
  ctx.beginPath();
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    const x = layout.portX[node];
    if (Number.isNaN(x)) continue;
    const bar = layout.groups[p.f.index.leafOf[node]].bar;
    const y = bar ? sy(p, bar.y) + barPx(p, bar, 7) : sy(p, layout.portY[node]);
    ctx.moveTo(sx(p, x) + r, y);
    ctx.arc(sx(p, x), y, r, 0, Math.PI * 2);
  }
  ctx.fillStyle = p.f.colors.port;
  ctx.fill();
}

export function drawNodeCables(p: Pass): void {
  if (!p.layers.nodeCables || p.k < 5) return;
  const { ctx } = p;
  const { layout } = p.f;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    const x = layout.portX[node];
    if (Number.isNaN(x)) continue;
    const bar = layout.groups[p.f.index.leafOf[node]].bar;
    const y0 = bar ? sy(p, bar.y) + barPx(p, bar, 7) : sy(p, layout.portY[node]);
    const px = crisp(p, sx(p, x));
    ctx.moveTo(px, y0);
    ctx.lineTo(px, sy(p, layout.nodeY[node] - NODE_SIZE / 2));
    any = true;
  }
  if (!any) return;
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.cable;
  ctx.stroke();
}

export function drawPanels(p: Pass): void {
  const { panels } = p.f.layout;
  if (panels.length === 0) return;
  const { ctx } = p;
  ctx.beginPath();
  for (const panel of panels) {
    if (!seen(p, panel)) continue;
    roundedPath(ctx, sx(p, panel.x), sy(p, panel.y), panel.w * p.k, panel.h * p.k, frameRadius(p));
  }
  ctx.fillStyle = p.f.colors.frame;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.frameBorder;
  ctx.stroke();
}
