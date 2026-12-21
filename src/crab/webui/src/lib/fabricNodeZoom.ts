// The camera move between the map and a node's interior. Opening a node is one move: the node's
// tile on the map (with the leaf bar above it) grows to fill the map's area while the interior fades
// in over it; leaving plays it back into the tile. This module is the small state machine of that
// move, the box the move starts from and the style each phase gives the interior's sheet. It is
// pure: the page owns the timers and the element. A reduced-motion setting, a narrow window and a
// deep link cut instead of animating: the sheet is there, or it is not.

import type { FabricIndex } from "@/lib/fabricIndex";
import { NODE_SIZE, type FabricLayout } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";

/** How long the move takes, in milliseconds. */
export const ZOOM_MS = 300;

/** How long the map's own camera takes to fly to the node's tile (and back), in milliseconds. */
export const FLY_MS = 380;

/** The CSS easing of the move: slow at both ends. */
export const ZOOM_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";

/** A box in pixels of the map's area. */
export interface ZoomBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ZoomPhase = "closed" | "opening" | "open" | "closing";

export interface NodeZoom {
  phase: ZoomPhase;
  /** The tile the interior grows from and shrinks to; null when the sheet is simply there. */
  from: ZoomBox | null;
  /** The size of the map's area the move was made in. */
  area: { w: number; h: number } | null;
  /** While opening: false until the first frame has drawn the sheet at the tile. */
  run: boolean;
}

export const ZOOM_CLOSED: NodeZoom = { phase: "closed", from: null, area: null, run: false };

export type ZoomEvent =
  /** A node is opened. Without `animate` or a tile to start from, the sheet just appears. */
  | { type: "open"; from: ZoomBox | null; area: { w: number; h: number }; animate: boolean }
  /** The first frame of the opening was drawn: the sheet may start to grow. */
  | { type: "run" }
  /** The opening ended. */
  | { type: "settled" }
  /** Esc, the Close button or a crumb. Without `animate` the sheet is gone at once. */
  | { type: "close"; from: ZoomBox | null; animate: boolean }
  /** The closing ended. */
  | { type: "closed" };

export function nextZoom(state: NodeZoom, event: ZoomEvent): NodeZoom {
  switch (event.type) {
    case "open":
      if (!event.animate || event.from === null) return { ...ZOOM_CLOSED, phase: "open" };
      return { phase: "opening", from: event.from, area: event.area, run: false };
    case "run":
      return state.phase === "opening" ? { ...state, run: true } : state;
    case "settled":
      return state.phase === "opening" ? { ...state, phase: "open", run: false } : state;
    case "close": {
      if (state.phase === "closing" || state.phase === "closed") return state;
      const from = event.from ?? state.from;
      if (!event.animate || from === null || state.area === null) return ZOOM_CLOSED;
      return { phase: "closing", from, area: state.area, run: true };
    }
    case "closed":
      return state.phase === "closing" ? ZOOM_CLOSED : state;
  }
}

export interface ZoomStyle {
  transform: string;
  opacity: string;
  transition: string;
  transformOrigin: string;
}

const OPEN_STYLE = { transform: "none", opacity: "1", transformOrigin: "0 0" };

/** The sheet at the tile: moved and scaled onto its box, and transparent. */
function collapsed(from: ZoomBox, area: { w: number; h: number }): Omit<ZoomStyle, "transition"> {
  const sx = Math.max(from.w, 1) / Math.max(area.w, 1);
  const sy = Math.max(from.h, 1) / Math.max(area.h, 1);
  return {
    transform: `translate(${from.x}px, ${from.y}px) scale(${sx}, ${sy})`,
    opacity: "0",
    transformOrigin: "0 0",
  };
}

const ANIMATED = `transform ${ZOOM_MS}ms ${ZOOM_EASING}, opacity ${ZOOM_MS}ms ${ZOOM_EASING}`;

/** The style the interior's sheet has in a phase. */
export function zoomStyle(state: NodeZoom): ZoomStyle {
  const { from, area } = state;
  if (from === null || area === null) return { ...OPEN_STYLE, transition: "none" };
  switch (state.phase) {
    case "opening":
      // First at the tile with no transition, then (after one frame) the open sheet, animated.
      return state.run
        ? { ...OPEN_STYLE, transition: ANIMATED }
        : { ...collapsed(from, area), transition: "none" };
    case "closing":
      return { ...collapsed(from, area), transition: ANIMATED };
    default:
      return { ...OPEN_STYLE, transition: "none" };
  }
}

/**
 * Where a node's tile is on the screen, with the leaf bar above it: the box a node opens from. Null
 * when the node has no place on the map, or its box does not touch the area.
 */
export function nodeBox(
  layout: FabricLayout,
  index: FabricIndex,
  view: View,
  area: { w: number; h: number },
  node: number,
): ZoomBox | null {
  const cx = layout.nodeX[node];
  const cy = layout.nodeY[node];
  if (cx === undefined || cy === undefined || Number.isNaN(cx) || Number.isNaN(cy)) return null;
  const leaf = index.leafOf[node];
  const bar = leaf >= 0 ? layout.groups[leaf].bar : null;
  const half = NODE_SIZE / 2;
  const top = bar !== null ? bar.y : cy - half;
  const x0 = (cx - half) * view.k + view.x;
  const y0 = top * view.k + view.y;
  const x1 = (cx + half) * view.k + view.x;
  const y1 = (cy + half) * view.k + view.y;
  if (x1 < 0 || y1 < 0 || x0 > area.w || y0 > area.h) return null;
  // Never a speck: the sheet grows from at least a small tile.
  const w = Math.max(x1 - x0, 12);
  const h = Math.max(y1 - y0, 12);
  return { x: x0 - (w - (x1 - x0)) / 2, y: y0, w, h };
}

/** The share of the map's height the node's tile has when the camera has arrived. */
const TILE_SHARE = 0.7;

/**
 * The camera's target for a node: the view that puts the node's tile, a square, in the middle of
 * the map's area at 70% of its height (or half its width, if that is less), and the box the tile
 * has there. The camera flies to this view, and the interior fades in over `box` and grows to the
 * whole area. Null when the node has no place on the map or the area has no size.
 */
export function nodeCamera(
  layout: FabricLayout,
  area: { w: number; h: number },
  node: number,
): { view: View; box: ZoomBox } | null {
  const cx = layout.nodeX[node];
  const cy = layout.nodeY[node];
  if (cx === undefined || cy === undefined || Number.isNaN(cx) || Number.isNaN(cy)) return null;
  if (area.w <= 0 || area.h <= 0) return null;
  const side = Math.min(area.h * TILE_SHARE, area.w * 0.5);
  const k = side / NODE_SIZE;
  const view: View = { k, x: area.w / 2 - cx * k, y: area.h / 2 - cy * k };
  return { view, box: { x: (area.w - side) / 2, y: (area.h - side) / 2, w: side, h: side } };
}
