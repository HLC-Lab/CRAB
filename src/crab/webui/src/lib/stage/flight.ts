// The camera flight of the scene map: opening a node is a move of the one camera, never a swap of
// views. The target puts the node's tile in the middle of the stage at 70% of its height; the zoom
// grows geometrically and the world point at the stage centre moves in a straight line in 1/k (the
// target stays under the path, with no overshoot and no swing across the map). Pure: no canvas.

import type { View } from "@/lib/fabricMapView";

/** The share of the stage's height the node's tile has when the camera has arrived. */
export const NODE_SHARE = 0.7;
/** The tile is never wider than this share of the stage. */
const NODE_WIDTH_SHARE = 0.92;
export const FLIGHT_MIN_MS = 300;
export const FLIGHT_MAX_MS = 500;

export interface TileBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The view that shows `tile` in the middle of a `vw` x `vh` stage at 70% of its height. */
export function flightTarget(tile: TileBox, vw: number, vh: number): View {
  const side = Math.min(vh * NODE_SHARE, (vw * NODE_WIDTH_SHARE * tile.h) / tile.w);
  const k = side / tile.h;
  return { k, x: vw / 2 - (tile.x + tile.w / 2) * k, y: vh / 2 - (tile.y + tile.h / 2) * k };
}

/** A frame of a flight from `a` to `b` at `t` (0 to 1) on a `vw` x `vh` stage. */
export function flightView(a: View, b: View, t: number, vw: number, vh: number): View {
  if (t <= 0) return { ...a };
  if (t >= 1) return { ...b };
  const k = a.k * (b.k / a.k) ** t;
  const ca = { x: (vw / 2 - a.x) / a.k, y: (vh / 2 - a.y) / a.k };
  const cb = { x: (vw / 2 - b.x) / b.k, y: (vh / 2 - b.y) / b.k };
  const span = 1 / a.k - 1 / b.k;
  // Where the centre is along its path, by 1/k: the zoom's own pace, not the clock's.
  const s = Math.abs(span) < 1e-12 ? t : (1 / a.k - 1 / k) / span;
  const cx = ca.x + (cb.x - ca.x) * s;
  const cy = ca.y + (cb.y - ca.y) * s;
  return { k, x: vw / 2 - cx * k, y: vh / 2 - cy * k };
}

/** How long a flight lasts: 300 ms for a short zoom, up to 500 ms for one across the whole map. */
export function flightMs(a: View, b: View): number {
  const ratio = Math.max(b.k / a.k, a.k / b.k);
  return Math.min(FLIGHT_MAX_MS, Math.max(FLIGHT_MIN_MS, FLIGHT_MIN_MS + 35 * Math.log2(ratio)));
}
