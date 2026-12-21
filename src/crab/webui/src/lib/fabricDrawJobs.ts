// Jobs on the map (the overlay the Jobs mode passes in): where a node mark is too small to show a
// job by itself the leaf is painted by the job that holds most of it; where each node is at least
// two pixels wide it is painted by its own job. Planned nodes of pending jobs are dashed, the
// leaves with your jobs are outlined, and the hovered job lights up with soft curves joining its
// parts. Nodes themselves (leaf level) are painted in `fabricDrawNodes.ts`.

import type { Overlay } from "@/lib/fabricDrawColors";
import { NODE_SIZE } from "@/lib/fabricLayout";
import { roundedPath, sx, sy, type Pass } from "@/lib/fabricDrawCore";

/** A node mark at least this wide (in pixels) gets its own job colour. */
export const NODE_PX_MIN = 2;
const DIM = 0.28;

/** The overlay when it carries per-leaf data (the Jobs mode), else null. */
export function jobsOf(p: Pass): Overlay | null {
  const overlay = p.f.overlay;
  return overlay && overlay.leafColor ? overlay : null;
}

/** The CSS colour of a job colour id: the overlay's palette, else the theme's. */
export function jobColor(p: Pass, id: number): string {
  const { colors } = p.f;
  return p.f.overlay?.palette?.[id] || colors.jobs[id] || colors.jobs[colors.jobs.length - 1];
}

interface Px {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A leaf's body in pixels: the band under its bar at cell level, the whole leaf at machine level. */
function leafPx(p: Pass, g: number): Px | null {
  const group = p.f.layout.groups[g];
  if (p.lod === "machine") {
    return { x: sx(p, group.x), y: sy(p, group.y), w: group.w * p.k, h: group.h * p.k };
  }
  if (group.bar === null) return null;
  const top = sy(p, group.bar.y + group.bar.h) + 1;
  return {
    x: sx(p, group.bar.x),
    y: top,
    w: group.bar.w * p.k,
    h: Math.max(2, sy(p, group.y + group.h) - top),
  };
}

/**
 * Leaves at cell level: the jobs as bands. The state of each node stays visible as its own small
 * square (`drawNodes`), so drained and down nodes still show.
 */
export function drawJobBands(p: Pass): void {
  const overlay = jobsOf(p);
  if (overlay === null) return;
  const { ctx } = p;
  const { layout, colors } = p.f;
  const light = overlay.highlight ?? null;
  for (let i = 0; i < p.leafCount; i++) {
    const g = p.sc.leaves[i];
    const r = leafPx(p, g);
    const group = layout.groups[g];
    if (r === null || group.nodeCount === 0) continue;
    const leafDim = light !== null && light.leaves[g] === 0;
    if (r.w / group.nodeCount >= NODE_PX_MIN) {
      // Each node its own slice.
      const step = r.w / group.nodeCount;
      for (let j = 0; j < group.nodeCount; j++) {
        const node = layout.leafNodes[group.nodeStart + j];
        const id = overlay.colors[node];
        if (id === 0) continue;
        ctx.globalAlpha = leafDim || (light !== null && light.nodes[node] === 0) ? DIM : 1;
        ctx.fillStyle = jobColor(p, id);
        ctx.fillRect(r.x + j * step, r.y, Math.max(1, step - (step > 3 ? 1 : 0)), r.h);
      }
    } else {
      const id = overlay.leafColor![g];
      if (id === 0) continue;
      ctx.globalAlpha = leafDim ? DIM : 1;
      ctx.fillStyle = jobColor(p, id);
      ctx.fillRect(r.x, r.y, Math.max(1, overlay.leafShare![g] * r.w), r.h);
    }
  }
  // A lit job pushes every leaf without it back, state base included.
  if (light !== null) {
    ctx.fillStyle = colors.bg;
    ctx.globalAlpha = 0.6;
    for (let i = 0; i < p.leafCount; i++) {
      const g = p.sc.leaves[i];
      if (light.leaves[g] === 1) continue;
      const r = leafPx(p, g);
      if (r !== null) ctx.fillRect(r.x, r.y, r.w, r.h);
    }
  }
  ctx.globalAlpha = 1;
}

/** Whole machine: each leaf is one mark, coloured by its dominant job, fuller the bigger its share. */
export function drawJobLeaves(p: Pass): void {
  const overlay = jobsOf(p);
  if (overlay === null || p.lod !== "machine") return;
  const { ctx } = p;
  const light = overlay.highlight ?? null;
  for (let i = 0; i < p.leafCount; i++) {
    const g = p.sc.leaves[i];
    const id = overlay.leafColor![g];
    if (id === 0) continue;
    const r = leafPx(p, g);
    if (r === null) continue;
    const base = 0.3 + 0.7 * overlay.leafShare![g];
    ctx.globalAlpha = light !== null && light.leaves[g] === 0 ? base * DIM : base;
    ctx.fillStyle = jobColor(p, id);
    ctx.fillRect(r.x, r.y, Math.max(1.5, r.w), Math.max(1.5, r.h));
  }
  ctx.globalAlpha = 1;
}

function path(p: Pass, list: Px[], pad: number, radius: number): void {
  for (const r of list)
    roundedPath(p.ctx, r.x - pad, r.y - pad, r.w + 2 * pad, r.h + 2 * pad, radius);
}

/** Outlines on top: own jobs, planned nodes (dashed), the forecast (dashed, bolder) and the hovered job. */
export function drawJobMarks(p: Pass): void {
  const overlay = jobsOf(p);
  if (overlay === null) return;
  const { ctx } = p;
  const { colors } = p.f;
  const light = overlay.highlight ?? null;
  const planned: Px[] = [];
  const ahead: Px[] = [];
  const own: Px[] = [];
  const hot: Px[] = [];
  if (p.layers.nodes) {
    // Leaf level: each node is a chip; the own-job ring is drawn with the other outlines.
    const size = Math.max(1, p.k * NODE_SIZE);
    const half = NODE_SIZE / 2;
    for (let i = 0; i < p.nodeCount; i++) {
      const node = p.sc.nodes[i];
      const at = {
        x: sx(p, p.f.layout.nodeX[node] - half),
        y: sy(p, p.f.layout.nodeY[node] - half),
        w: size,
        h: size,
      };
      if (overlay.expected && overlay.expected[node] === 1) planned.push(at);
      if (overlay.forecast && overlay.forecast[node] === 1) ahead.push(at);
      if (light !== null && light.nodes[node] === 1) hot.push(at);
    }
  } else if (p.lod === "cell" || p.lod === "machine") {
    for (let i = 0; i < p.leafCount; i++) {
      const g = p.sc.leaves[i];
      const r = leafPx(p, g);
      if (r === null || r.w < 3) continue;
      if (overlay.leafExpected && overlay.leafExpected[g] === 1) planned.push(r);
      if (overlay.leafForecast && overlay.leafForecast[g] === 1) ahead.push(r);
      if (overlay.leafMine && overlay.leafMine[g] === 1 && p.lod === "cell") own.push(r);
      if (light !== null && light.leaves[g] === 1) hot.push(r);
    }
  }
  const radius = p.k >= 10 ? Math.min(p.k * 0.16, 6) : 1;
  if (planned.length > 0) {
    ctx.beginPath();
    path(p, planned, 1.5, radius);
    ctx.setLineDash([3, 2]);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = colors.text2;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (ahead.length > 0) {
    // Where a job shape would land: longer dashes, the full text colour and a heavier line, so it
    // reads apart from the planned nodes of the pending jobs.
    ctx.beginPath();
    path(p, ahead, 2.5, radius + 1);
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.text;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (own.length > 0) {
    ctx.beginPath();
    path(p, own, 1, 2);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = colors.mine;
    ctx.stroke();
  }
  if (hot.length > 0) {
    ctx.beginPath();
    path(p, hot, 2, radius + 1);
    ctx.lineWidth = 1.75;
    ctx.strokeStyle = colors.hover;
    ctx.stroke();
  }
}

/** Soft curves from the biggest part of the hovered job to each other part. */
export function drawJobCurves(p: Pass): void {
  const light = jobsOf(p)?.highlight;
  if (!light || light.curves.length === 0) return;
  const { ctx } = p;
  ctx.beginPath();
  for (const c of light.curves) {
    const x1 = sx(p, c.x1);
    const y1 = sy(p, c.y1);
    const x2 = sx(p, c.x2);
    const y2 = sy(p, c.y2);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 2) continue;
    // Bow the curve to one side (always upwards) so parallel curves do not overlap their ends.
    let nx = -dy / len;
    let ny = dx / len;
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const bow = 0.22 * len;
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo((x1 + x2) / 2 + nx * bow, (y1 + y2) / 2 + ny * bow, x2, y2);
  }
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.globalAlpha = 0.8;
  ctx.strokeStyle = p.f.colors.hover;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineCap = "butt";
}
