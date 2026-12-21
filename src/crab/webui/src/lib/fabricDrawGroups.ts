// Groups: the selection state per group, frames and machine-level tiles, switch bars, ports,
// node cables and the lattice's plane panels. No bars of state here: the state of a node is its own
// square (`fabricDrawNodes.ts`), and a tile's count is text (`fabricDrawLabels.ts`).

import { NODE_SIZE, type Rect } from "@/lib/fabricLayout";
import {
  BAR_PX_MIN,
  DIM_ALPHA,
  crisp,
  frameRadius,
  nodeLineCount,
  roundedPath,
  rowShown,
  seen,
  sx,
  sy,
  type Pass,
} from "@/lib/fabricDrawCore";

/** Node pitch in a leaf (world units) and the gap between the parallel lines of one node's links (pixels). */
const PX_NODE = 1.6;
const LINE_GAP_PX = 2.4;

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
    // A row of documented switches is drawn as glyphs in place of the bar.
    if (rowShown(p, g) !== null) continue;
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

/**
 * Add the cables of the nodes on screen that `include` accepts to the current path: a line from the
 * leaf bar's port to the node, one per documented link where there is room. True if any was added.
 */
export function traceNodeCables(p: Pass, include: (node: number) => boolean): boolean {
  const { ctx } = p;
  const { layout } = p.f;
  let any = false;
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    const x = layout.portX[node];
    if (Number.isNaN(x) || !include(node)) continue;
    const bar = layout.groups[p.f.index.leafOf[node]].bar;
    const y0 = bar ? sy(p, bar.y) + barPx(p, bar, 7) : sy(p, layout.portY[node]);
    const px = crisp(p, sx(p, x));
    const y1 = sy(p, layout.nodeY[node] - NODE_SIZE / 2);
    // A node with several documented links has that many lines side by side, where there is room.
    const lines = p.k * PX_NODE >= 16 ? nodeLineCount(p, node) : 1;
    for (let line = 0; line < lines; line++) {
      const dx = (line - (lines - 1) / 2) * LINE_GAP_PX;
      ctx.moveTo(px + dx, y0);
      ctx.lineTo(px + dx, y1);
    }
    any = true;
  }
  return any;
}

export function drawNodeCables(p: Pass): void {
  if (!p.layers.nodeCables || p.k < 5) return;
  const { ctx } = p;
  // A selection lights the cables of its nodes (the overlay draws those) and dims the others.
  const selection = p.focus === null ? null : p.f.selection;
  ctx.beginPath();
  const any = traceNodeCables(p, (node) => selection === null || !selection.has(node));
  if (!any) return;
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.cable;
  if (selection !== null) ctx.globalAlpha = DIM_ALPHA;
  ctx.stroke();
  ctx.globalAlpha = 1;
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
