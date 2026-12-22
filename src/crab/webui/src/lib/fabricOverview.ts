// The corner overview of the map: the whole layout in small, with the part on the stage framed.
// Shown only when zoomed in. Pure.

import type { View } from "@/lib/fabricMapView";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";

const MAX_W = 190;
const MAX_H = 120;
/** How far past the fit the camera has to be for the overview to show. */
const SHOW_FROM = 1.15;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Overview {
  /** Size in CSS px. */
  width: number;
  height: number;
  viewBox: string;
  /** Islands and core groups; the switches when the map has neither. World units. */
  boxes: Box[];
  /** The part of the map on the stage, in world units. */
  window: Box;
}

/** Up to this many nodes each has its own box: a small cluster is told apart by its nodes. */
const NODES_DRAWN = 200;

function boxesOf(layout: SceneLayout): Box[] {
  const framed: Box[] = [...layout.frames, ...layout.coreBoxes].map(({ x, y, w, h }) => ({
    x,
    y,
    w,
    h,
  }));
  const { x, y, w, h } = layout.sw;
  const boxes =
    framed.length > 0 ? framed : Array.from(x, (_, i) => ({ x: x[i], y: y[i], w: w[i], h: h[i] }));
  const nodes = layout.nodes;
  if (nodes.x.length > NODES_DRAWN) return boxes;
  return boxes.concat(
    Array.from(nodes.x, (_, i) => ({ x: nodes.x[i], y: nodes.y[i], w: TILE_W, h: TILE_H })),
  );
}

/** Whether two overviews draw the same, so a frame that moves nothing renders nothing. */
export function sameOverview(a: Overview | null, b: Overview | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.viewBox === b.viewBox &&
    a.boxes.length === b.boxes.length &&
    a.window.x === b.window.x &&
    a.window.y === b.window.y &&
    a.window.w === b.window.w &&
    a.window.h === b.window.h
  );
}

/** Null when the camera is at (or near) the fit: there is nothing to find one's way in. */
export function overviewOf(
  layout: SceneLayout,
  view: View,
  fitK: number,
  width: number,
  height: number,
): Overview | null {
  if (view.k <= fitK * SHOW_FROM) return null;
  const b = layout.bounds;
  const bw = Math.max(1, b.x1 - b.x0);
  const bh = Math.max(1, b.y1 - b.y0);
  const k = Math.min(MAX_W / bw, MAX_H / bh);
  const x0 = Math.max(b.x0, -view.x / view.k);
  const y0 = Math.max(b.y0, -view.y / view.k);
  const x1 = Math.min(b.x1, (width - view.x) / view.k);
  const y1 = Math.min(b.y1, (height - view.y) / view.k);
  return {
    width: Math.max(24, Math.round(bw * k)),
    height: Math.max(24, Math.round(bh * k)),
    viewBox: `${b.x0} ${b.y0} ${bw} ${bh}`,
    boxes: boxesOf(layout),
    window: { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) },
  };
}

/** The world point under a point of the overview, given as fractions of its size. */
export function overviewPoint(layout: SceneLayout, fx: number, fy: number) {
  const b = layout.bounds;
  return { x: b.x0 + fx * (b.x1 - b.x0), y: b.y0 + fy * (b.y1 - b.y0) };
}

/** The same scale with `(wx, wy)` in the middle of the stage. */
export function centredOn(view: View, wx: number, wy: number, width: number, height: number): View {
  return { k: view.k, x: width / 2 - wx * view.k, y: height / 2 - wy * view.k };
}
