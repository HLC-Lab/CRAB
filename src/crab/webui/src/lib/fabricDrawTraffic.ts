// Traffic on the map (the cable load the Traffic mode passes in): uplink stubs with an arrow to
// the parent where the parent is off screen, and the load on the nodes' own cables. The load of the
// other cables is drawn with the cables themselves (`fabricDrawCables.ts`). A cable with no data is
// dashed, never left out: an unused cable may be a broken one.

import {
  STUB_PX,
  uplinkIsStub,
  uplinkStub,
  type LayoutCable,
  type Rect,
  type Stub,
} from "@/lib/fabricLayout";
import { crisp, sx, sy, type Pass } from "@/lib/fabricDrawCore";
import { barPx } from "@/lib/fabricDrawGroups";

/** Widest a loaded cable gets, as a multiple of its plain width. */
export const LOAD_WIDTH_GAIN = 2.6;
const ARROW_PX = 6;

/** The line width of a cable at load bin `bin` of `bins`: thicker as it fills. */
export function loadWidth(base: number, bin: number, bins: number): number {
  return base * (0.7 + (bin / Math.max(1, bins - 1)) * LOAD_WIDTH_GAIN);
}

/** The ramp bin of a 0..1 load. */
export function loadBin(value: number, bins: number): number {
  return Math.min(bins - 1, Math.floor(Math.max(0, value) * bins));
}

const PORT: Rect = { x: 0, y: 0, w: 0, h: 0 };

/** The stub of an uplink in a window of the world (x0..x1, y0..y1) at scale `k`, or null when it is drawn whole. */
export function stubIn(
  c: LayoutCable,
  k: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Stub | null {
  if (c.kind !== "uplink") return null;
  PORT.x = x0;
  PORT.y = y0;
  PORT.w = x1 - x0;
  PORT.h = y1 - y0;
  return uplinkIsStub(c, PORT, k) ? uplinkStub(c, STUB_PX / k) : null;
}

/** The stubs of this frame, by cable index; null when nothing is cut (machine level, or no load). */
export function stubsOf(p: Pass): Map<number, Stub> | null {
  if (p.f.cableLoad == null || p.lod === "machine") return null;
  let out: Map<number, Stub> | null = null;
  const { cables } = p.f.layout;
  for (let i = 0; i < cables.length; i++) {
    const stub = stubIn(cables[i], p.k, p.x0, p.y0, p.x1, p.y1);
    if (stub === null) continue;
    out ??= new Map();
    out.set(i, stub);
  }
  return out;
}

/** The stub of one cable now, or null when it is drawn whole. */
export function stubOf(p: Pass, c: LayoutCable): Stub | null {
  if (p.f.cableLoad == null || p.lod === "machine") return null;
  return stubIn(c, p.k, p.x0, p.y0, p.x1, p.y1);
}

/** Squared distance from a world point to a stub's polyline. */
export function stubDistance2(stub: Stub, x: number, y: number): number {
  let best = Infinity;
  for (let i = 2; i < stub.points.length; i += 2) {
    const ax = stub.points[i - 2];
    const ay = stub.points[i - 1];
    const dx = stub.points[i] - ax;
    const dy = stub.points[i + 1] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    const ex = ax + t * dx - x;
    const ey = ay + t * dy - y;
    best = Math.min(best, ex * ex + ey * ey);
  }
  return best;
}

/** Whether any part of a stub is on screen. */
export function stubSeen(p: Pass, stub: Stub): boolean {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < stub.points.length; i += 2) {
    minX = Math.min(minX, stub.points[i]);
    maxX = Math.max(maxX, stub.points[i]);
    minY = Math.min(minY, stub.points[i + 1]);
    maxY = Math.max(maxY, stub.points[i + 1]);
  }
  return maxX >= p.x0 && minX <= p.x1 && maxY >= p.y0 && minY <= p.y1;
}

/** Add a stub's arrowhead (a small triangle at its tip, pointing along its path) to the path. */
export function addArrow(p: Pass, stub: Stub): void {
  const { ctx } = p;
  const tx = sx(p, stub.ax);
  const ty = sy(p, stub.ay);
  const px = -stub.dy;
  const py = stub.dx;
  ctx.moveTo(tx + stub.dx * ARROW_PX, ty + stub.dy * ARROW_PX);
  ctx.lineTo(tx + px * (ARROW_PX / 2), ty + py * (ARROW_PX / 2));
  ctx.lineTo(tx - px * (ARROW_PX / 2), ty - py * (ARROW_PX / 2));
  ctx.closePath();
}

/** The nodes' own cables with load: thicker and brighter as the NIC fills, dashed where nothing was measured. */
export function drawNodeLoadCables(p: Pass): void {
  const load = p.f.cableLoad;
  if (load?.node == null || !p.layers.nodeCables || p.k < 5) return;
  const { ctx } = p;
  const { layout, colors } = p.f;
  const bins = colors.ramp.length;
  const known = load.nodeKnown;
  const at = (i: number) => {
    const node = p.sc.nodes[i];
    const x = layout.portX[node];
    if (Number.isNaN(x)) return null;
    const bar = layout.groups[p.f.index.leafOf[node]].bar;
    return {
      node,
      px: crisp(p, sx(p, x)),
      y0: bar ? sy(p, bar.y) + barPx(p, bar, 7) : sy(p, layout.portY[node]),
      y1: sy(p, layout.nodeY[node] - 0.5),
    };
  };
  ctx.lineCap = "butt";
  for (let bin = 0; bin <= bins; bin++) {
    const noData = bin === bins;
    ctx.beginPath();
    let any = false;
    for (let i = 0; i < p.nodeCount; i++) {
      const cable = at(i);
      if (cable === null) continue;
      const has = known ? known[cable.node] !== 0 : true;
      if (has === noData) continue;
      if (!noData && loadBin(load.node[cable.node], bins) !== bin) continue;
      ctx.moveTo(cable.px, cable.y0);
      ctx.lineTo(cable.px, cable.y1);
      any = true;
    }
    if (!any) continue;
    if (noData) {
      ctx.setLineDash([2.5, 2.5]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.cable;
    } else {
      ctx.lineWidth = loadWidth(1, bin, bins);
      ctx.strokeStyle = colors.ramp[bin];
    }
    ctx.stroke();
    if (noData) ctx.setLineDash([]);
  }
}
