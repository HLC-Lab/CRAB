// The camera clamp of the scene map: a view `screen = world * k + (x, y)` (see `fabricMapView.ts`)
// whose middle never leaves the machine. Zoom is limited; everything drawn, the core switches and
// the cables between the rows included, can be brought to the middle at any zoom. A zoom about a
// point of the machine moves the middle towards that point, so the clamp never pulls it elsewhere.

import type { View } from "@/lib/fabricMapView";

/** The box of everything the map draws, in world units. */
export interface MapBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CameraLimits {
  minK?: number;
  maxK?: number;
}

export const CAMERA_MIN_K = 1e-4;
export const CAMERA_MAX_K = 140;
/** Float noise, in css px: a middle outside by less than this is not moved. */
const EPS = 1e-6;

/** `at`, moved so that the span `a..b` (world) reaches the stage's middle `mid`. */
function hold(at: number, k: number, a: number, b: number, mid: number): number {
  if (at + a * k > mid + EPS) return mid - a * k;
  if (at + b * k < mid - EPS) return mid - b * k;
  return at;
}

/** The view, limited in zoom and pulled back so that the stage's middle is on the machine. */
export function clampCamera(
  view: View,
  box: MapBox,
  vw: number,
  vh: number,
  limits: CameraLimits = {},
): View {
  const k = Math.min(limits.maxK ?? CAMERA_MAX_K, Math.max(limits.minK ?? CAMERA_MIN_K, view.k));
  return {
    x: hold(view.x, k, box.x0, box.x1, vw / 2),
    y: hold(view.y, k, box.y0, box.y1, vh / 2),
    k,
  };
}
