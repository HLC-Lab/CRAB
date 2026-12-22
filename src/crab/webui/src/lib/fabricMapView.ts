// The fabric map's view maths, in CSS pixels: `screen = world * k + (x, y)`. Fitting, zooming about a
// point, zoom limits and the easing between two views.

import { type FabricLayout, type Rect } from "@/lib/fabricLayout";

export interface View {
  x: number;
  y: number;
  k: number;
}

export interface ZoomLimits {
  min: number;
  max: number;
}

export const MAX_SCALE = 140;

export const DEFAULT_MARGIN = 24;

/** The zoom control sits in the top-right corner (10 px off, 28 px tall): a fit keeps clear of it. */
export const TOOLS_INSET = 48;
/** Room the scene map's fit leaves at the bottom for the floating key. */
export const KEY_INSET = 48;

/**
 * A ring group's name and count sit outside its tile, up to this many pixels beyond it (a gap and
 * two text lines), and a side name is as wide as "group 13". A fit of a ring keeps this much more
 * room around the world than another map, so the outer labels are inside the canvas.
 */
export const RING_LABEL_PX = 40;

/** The pixels a fit leaves around the world: more on a ring, whose labels stand outside it. */
export function fitMargin(layout: FabricLayout): number {
  return layout.ring !== null ? DEFAULT_MARGIN + RING_LABEL_PX : DEFAULT_MARGIN;
}

/** A node is never fitted bigger than this many pixels wide: a leaf's nodes top out here. */
export const NODE_PX_CAP = 40;

export function toWorld(view: View, px: number, py: number): { x: number; y: number } {
  return { x: (px - view.x) / view.k, y: (py - view.y) / view.k };
}

/**
 * The view that shows the whole world, centred, with `margin` pixels around it and `top` pixels
 * above it (the margin unless given).
 */
export function fitView(
  world: { w: number; h: number },
  vw: number,
  vh: number,
  margin = DEFAULT_MARGIN,
  maxK = Infinity,
  top = margin,
  bottom = margin,
): View {
  const room = vh - bottom - top;
  const fit = Math.min((vw - 2 * margin) / world.w, room / world.h);
  const k = Math.max(1e-6, Math.min(maxK, fit));
  return { k, x: (vw - world.w * k) / 2, y: top + (room - world.h * k) / 2 };
}

/** The view that shows one rect, centred, at most `maxK` pixels per unit. */
export function fitRect(rect: Rect, vw: number, vh: number, margin: number, maxK: number): View {
  const fit = Math.min((vw - 2 * margin) / rect.w, (vh - 2 * margin) / rect.h);
  const k = Math.max(1e-6, Math.min(maxK, fit));
  return {
    k,
    x: vw / 2 - (rect.x + rect.w / 2) * k,
    y: vh / 2 - (rect.y + rect.h / 2) * k,
  };
}

/** Furthest out is half the whole-map fit; furthest in shows a node about 140 pixels wide. */
export function zoomLimits(layout: FabricLayout, vw: number, vh: number): ZoomLimits {
  const fit = fitView(layout.world, vw, vh, fitMargin(layout)).k;
  return { min: fit * 0.5, max: Math.max(MAX_SCALE, fit * 3) };
}

/** Scale by `factor` (within the limits) so the world point under (px, py) stays there. */
export function zoomAt(
  view: View,
  px: number,
  py: number,
  factor: number,
  limits: ZoomLimits,
): View {
  const k = Math.min(limits.max, Math.max(limits.min, view.k * factor));
  const f = k / view.k;
  return { k, x: px - (px - view.x) * f, y: py - (py - view.y) * f };
}

export function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * A frame of a flight from view `a` to view `b` at `t` (0 to 1) towards a world point, the camera's
 * target: the scale grows geometrically, and the target's place on the screen moves in a straight
 * line from where `a` has it to where `b` has it. A zoom of many times in one move therefore keeps
 * the target on screen all the way (a plain blend of the two views' centres would swing it far out).
 */
export function anchoredView(a: View, b: View, t: number, anchor: { x: number; y: number }): View {
  if (t <= 0) return { ...a };
  if (t >= 1) return { ...b };
  const k = a.k * (b.k / a.k) ** t;
  const ax = anchor.x * a.k + a.x;
  const ay = anchor.y * a.k + a.y;
  const bx = anchor.x * b.k + b.x;
  const by = anchor.y * b.k + b.y;
  return { k, x: ax + (bx - ax) * t - anchor.x * k, y: ay + (by - ay) * t - anchor.y * k };
}

/** In between two views: the scale geometrically, the world point at the viewport centre linearly. */
export function lerpView(a: View, b: View, t: number, vw: number, vh: number): View {
  const k = a.k * (b.k / a.k) ** t;
  const ax = (vw / 2 - a.x) / a.k;
  const ay = (vh / 2 - a.y) / a.k;
  const bx = (vw / 2 - b.x) / b.k;
  const by = (vh / 2 - b.y) / b.k;
  const cx = ax + (bx - ax) * t;
  const cy = ay + (by - ay) * t;
  return { k, x: vw / 2 - cx * k, y: vh / 2 - cy * k };
}
