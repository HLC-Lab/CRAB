// Nodes: one chip per node batched per state, the state glyph inside it, and the node name.

import { BUCKET_COUNT, UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import type { Overlay } from "@/lib/fabricDrawColors";
import { NODE_SIZE } from "@/lib/fabricLayout";
import { jobColor } from "@/lib/fabricDrawJobs";
import { nodesShown, roundedPath, sx, sy, type Ctx, type Pass } from "@/lib/fabricDrawCore";

/** Nodes while cable load is on the map: pushed back so the load ramp is the loudest colour. */
export const TRAFFIC_NODE_ALPHA = 0.35;

function chipPath(p: Pass, node: number, size: number, radius: number): void {
  const { layout } = p.f;
  const x = sx(p, layout.nodeX[node] - NODE_SIZE / 2);
  const y = sy(p, layout.nodeY[node] - NODE_SIZE / 2);
  if (radius > 0) roundedPath(p.ctx, x, y, size, size, radius);
  else p.ctx.rect(x, y, size, size);
}

/** Pull one glyph into the current path: strokes for lines and rings, `fills` for solid shapes. */
/** The state codes that mean a node cannot take work: drained and down. */
export const isFault = (code: number): boolean => code === 4 || code === 5;

export function glyphPath(
  ctx: Ctx,
  code: number,
  cx: number,
  cy: number,
  r: number,
  solid: boolean,
): void {
  switch (code) {
    case 0: // idle: a ring
      if (!solid) {
        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      break;
    case 1: // mixed: half filled
      if (solid) {
        ctx.moveTo(cx, cy - r);
        ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI / 2, false);
        ctx.closePath();
      } else {
        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      break;
    case 2: // allocated: a dot
      if (solid) {
        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      break;
    case 3: // reserved: a diamond
      if (solid) {
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
      }
      break;
    case 4: // drained: a slash
      if (!solid) {
        ctx.moveTo(cx - r, cy + r);
        ctx.lineTo(cx + r, cy - r);
      }
      break;
    case 5: // down: a cross
      if (!solid) {
        ctx.moveTo(cx - r, cy - r);
        ctx.lineTo(cx + r, cy + r);
        ctx.moveTo(cx + r, cy - r);
        ctx.lineTo(cx - r, cy + r);
      }
      break;
    case 6: // off: a dash
      if (!solid) {
        ctx.moveTo(cx - r, cy);
        ctx.lineTo(cx + r, cy);
      }
      break;
    case 7: // other: a bar over a dot
      if (!solid) {
        ctx.moveTo(cx - r * 0.6, cy - r * 0.5);
        ctx.lineTo(cx + r * 0.6, cy - r * 0.5);
        ctx.lineTo(cx + r * 0.6, cy);
        ctx.lineTo(cx, cy + r * 0.2);
      } else {
        ctx.moveTo(cx + r * 0.2, cy + r);
        ctx.arc(cx, cy + r, r * 0.2, 0, Math.PI * 2);
      }
      break;
    default: // no state: a small dot
      if (solid) {
        ctx.moveTo(cx + r * 0.35, cy);
        ctx.arc(cx, cy, r * 0.35, 0, Math.PI * 2);
      }
  }
}

function nodeCode(p: Pass, node: number): number {
  const states = p.f.states;
  return states ? states.codes[node] : UNKNOWN_BUCKET;
}

/** Where each state's nodes start in the list `sortByState` returns (and the end, in the last slot). */
const bucketStart = new Int32Array(BUCKET_COUNT + 1);
let sortedBuffer = new Int32Array(0);

/**
 * The nodes on screen that no job colours, ordered by state (a counting sort, so linear), in a
 * buffer reused from frame to frame; `bucketStart` says where each state's run begins.
 */
function sortByState(p: Pass, overlay: Overlay | null): Int32Array {
  if (sortedBuffer.length < p.nodeCount) sortedBuffer = new Int32Array(p.nodeCount * 2);
  bucketStart.fill(0);
  const keep = (node: number) => overlay === null || overlay.colors[node] === 0;
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    if (keep(node)) bucketStart[nodeCode(p, node) + 1] += 1;
  }
  for (let b = 0; b < BUCKET_COUNT; b++) bucketStart[b + 1] += bucketStart[b];
  const next = bucketStart.slice(0, BUCKET_COUNT);
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    if (keep(node)) sortedBuffer[next[nodeCode(p, node)]++] = node;
  }
  return sortedBuffer;
}

export function drawNodes(p: Pass): void {
  if (!nodesShown(p) || p.nodeCount === 0) return;
  const { ctx } = p;
  const { colors } = p.f;
  const overlay = p.f.overlay ?? null;
  const light = overlay?.highlight ?? null;
  // At cell level a node is one small plain square; close up it is a chip with a glyph.
  const size = Math.max(1.5, p.k * NODE_SIZE);
  const radius = p.k >= 10 ? Math.min(p.k * 0.16, 6) : 0;
  // With cable load on the map the nodes step back from the load ramp; with jobs on the map the
  // nodes of no job step back, and a lit job pushes the others back too.
  const dim = p.f.cableLoad ? TRAFFIC_NODE_ALPHA : 1;
  ctx.globalAlpha = p.f.cableLoad
    ? TRAFFIC_NODE_ALPHA
    : light !== null
      ? 0.2
      : overlay !== null
        ? 0.5
        : 1;
  // One pass sorts the nodes on screen by state; each state is then one path, not one scan of every
  // node per state.
  const sorted = sortByState(p, overlay);
  for (let b = 0; b < BUCKET_COUNT; b++) {
    if (bucketStart[b] === bucketStart[b + 1]) continue;
    ctx.beginPath();
    for (let at = bucketStart[b]; at < bucketStart[b + 1]; at++) {
      chipPath(p, sorted[at], size, radius);
    }
    ctx.fillStyle = colors.states[b];
    ctx.fill();
  }
  ctx.globalAlpha = dim;
  if (overlay !== null) {
    // Jobs outside the lit one first, faded; then the lit job (or every job) at full strength.
    for (const lit of light !== null ? [false, true] : [true]) {
      ctx.globalAlpha = lit ? dim : Math.min(dim, 0.3);
      let current = 0;
      for (let i = 0; i < p.nodeCount; i++) {
        const node = p.sc.nodes[i];
        const id = overlay.colors[node];
        if (id === 0) continue;
        if (light !== null && (light.nodes[node] === 1) !== lit) continue;
        if (id !== current) {
          ctx.fillStyle = jobColor(p, id);
          current = id;
        }
        ctx.beginPath();
        chipPath(p, node, size, radius);
        ctx.fill();
      }
    }
    ctx.globalAlpha = dim;
  }
  if (p.layers.nodes && p.k >= 9 && p.nodeCount <= 6000) drawGlyphs(p);
  if (p.layers.nodes && p.k >= 28) drawNodeNames(p);
  ctx.globalAlpha = 1;
}

function drawGlyphs(p: Pass): void {
  const { ctx } = p;
  const { layout, colors } = p.f;
  const r = Math.min(8, Math.max(1.6, p.k * 0.13));
  const lift = p.k >= 28 ? p.k * 0.2 : 0;
  ctx.lineWidth = Math.max(1, p.k * 0.05);
  ctx.lineCap = "round";
  for (let b = 0; b < BUCKET_COUNT; b++) {
    for (const solid of [false, true]) {
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < p.nodeCount; i++) {
        const node = p.sc.nodes[i];
        if (nodeCode(p, node) !== b) continue;
        const cx = sx(p, layout.nodeX[node]);
        const cy = sy(p, layout.nodeY[node]) + lift;
        glyphPath(ctx, b, cx, cy, r, solid);
        any = true;
      }
      if (!any) continue;
      const ink = b === UNKNOWN_BUCKET ? colors.text3 : colors.ink;
      if (solid) {
        ctx.fillStyle = ink;
        ctx.fill();
      } else {
        ctx.strokeStyle = ink;
        ctx.stroke();
      }
    }
  }
  ctx.lineCap = "butt";
}

function shortName(name: string, fit: number): string {
  if (name.length * 0.62 * 12 <= fit) return name;
  const tail = /\d+$/.exec(name);
  return tail ? tail[0].replace(/^0+(?=\d{3})/, "") : name;
}

function drawNodeNames(p: Pass): void {
  const { ctx } = p;
  const { layout, colors } = p.f;
  const size = Math.round(Math.min(14, Math.max(10, p.k * 0.28)));
  ctx.font = `${size}px ${colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    const b = nodeCode(p, node);
    const overlay = p.f.overlay;
    const colored = overlay && overlay.colors[node] !== 0;
    ctx.fillStyle = b === UNKNOWN_BUCKET && !colored ? colors.text : colors.ink;
    const name = shortName(p.f.index.hosts[node], p.k - 8);
    ctx.fillText(name, sx(p, layout.nodeX[node]), sy(p, layout.nodeY[node]) - p.k * 0.12);
  }
}
