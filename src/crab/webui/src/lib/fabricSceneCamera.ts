// The camera clamp of the scene map: a view `screen = world * k + (x, y)` (see `fabricMapView.ts`)
// that can never lose every tile. Zoom is limited, the tiles' box keeps a strip on screen, and if no
// tile is in the viewport after that the nearest one is brought to its centre. Pure: no canvas.

import type { View } from "@/lib/fabricMapView";
import type { RectGrid } from "@/lib/fabricSceneGrid";

export interface TileSet {
  /** Top-left corner of each tile. */
  x: Float32Array;
  y: Float32Array;
  /** Tile size. */
  w: number;
  h: number;
  /** Grid over the tiles, when there is one (a linear scan otherwise). */
  grid?: RectGrid;
}

export interface CameraLimits {
  minK?: number;
  maxK?: number;
  /** Pixels of the tiles' box that stay on screen on each axis. Default 64. */
  keepPx?: number;
}

export const CAMERA_MIN_K = 1e-4;
export const CAMERA_MAX_K = 140;
export const KEEP_PX = 64;
/** Float noise: a strip that is short by less than this is not moved. */
const EPS = 1e-6;

function tileInView(tiles: TileSet, view: View, vw: number, vh: number): boolean {
  const x0 = -view.x / view.k;
  const y0 = -view.y / view.k;
  const x1 = (vw - view.x) / view.k;
  const y1 = (vh - view.y) / view.k;
  if (tiles.grid) return tiles.grid.query(x0, y0, x1, y1, []).length > 0;
  for (let i = 0; i < tiles.x.length; i++) {
    if (
      tiles.x[i] + tiles.w >= x0 &&
      tiles.x[i] <= x1 &&
      tiles.y[i] + tiles.h >= y0 &&
      tiles.y[i] <= y1
    )
      return true;
  }
  return false;
}

/** The view, limited in zoom and pulled back so that at least one tile is on screen. */
export function clampCamera(
  view: View,
  tiles: TileSet,
  vw: number,
  vh: number,
  limits: CameraLimits = {},
): View {
  const k = Math.min(limits.maxK ?? CAMERA_MAX_K, Math.max(limits.minK ?? CAMERA_MIN_K, view.k));
  let { x, y } = view;
  const n = tiles.x.length;
  if (n === 0) return { x, y, k };

  // The box of every tile keeps a strip on screen.
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (let i = 0; i < n; i++) {
    bx0 = Math.min(bx0, tiles.x[i]);
    by0 = Math.min(by0, tiles.y[i]);
    bx1 = Math.max(bx1, tiles.x[i] + tiles.w);
    by1 = Math.max(by1, tiles.y[i] + tiles.h);
  }
  const keepX = Math.min(limits.keepPx ?? KEEP_PX, vw / 2, (bx1 - bx0) * k);
  const keepY = Math.min(limits.keepPx ?? KEEP_PX, vh / 2, (by1 - by0) * k);
  const sx0 = x + bx0 * k;
  const sx1 = x + bx1 * k;
  const sy0 = y + by0 * k;
  const sy1 = y + by1 * k;
  if (sx1 < keepX - EPS) x += keepX - sx1;
  else if (sx0 > vw - keepX + EPS) x -= sx0 - (vw - keepX);
  if (sy1 < keepY - EPS) y += keepY - sy1;
  else if (sy0 > vh - keepY + EPS) y -= sy0 - (vh - keepY);

  // The strip may hold no tile (a gap between islands, or a deep zoom): bring the nearest one in.
  const clamped = { x, y, k };
  if (!tileInView(tiles, clamped, vw, vh)) {
    const cx = (vw / 2 - x) / k;
    const cy = (vh / 2 - y) / k;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const dx = tiles.x[i] + tiles.w / 2 - cx;
      const dy = tiles.y[i] + tiles.h / 2 - cy;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    clamped.x = vw / 2 - (tiles.x[best] + tiles.w / 2) * k;
    clamped.y = vh / 2 - (tiles.y[best] + tiles.h / 2) * k;
  }
  return clamped;
}
