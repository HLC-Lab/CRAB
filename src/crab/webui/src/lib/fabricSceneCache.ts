// The gesture bitmap cache of the scene map. While the wheel or a drag moves the camera, the map is
// not drawn again: a bitmap drawn a little earlier (1.5x the stage, so there is room to pan) is
// stretched and shifted to the new view, which costs one `drawImage`. The bitmap is drawn again at
// most every 240 ms while the gesture goes on, and the crisp picture is drawn once it settles.
// `FrameScheduler` decides what each frame does; `bitmapPlacement` says where the bitmap lands.
// Pure: the timers and the clock are the host's to hand over.

import type { View } from "@/lib/fabricMapView";

/** The bitmap covers this many times the stage on each axis. */
export const OVERSCAN = 1.5;
/** While a gesture goes on, the bitmap is drawn again at most this often (ms). */
export const RERENDER_MS = 240;
/** A gesture is over this long after its last event (ms). */
export const SETTLE_MS = 140;
/** The bitmap is stretched by at most this factor either way before it counts as stale. */
export const MAX_STRETCH = 1.7;

export interface BitmapPlacement {
  /** Where the bitmap's top-left corner lands on the stage, in css px. */
  dx: number;
  dy: number;
  /** Its size on the stage, in css px. */
  dw: number;
  dh: number;
  /** The stretch of the bitmap: the new scale over the scale it was drawn at. */
  stretch: number;
}

/**
 * Where a bitmap drawn for `drawn` (a view of the whole bitmap, `cw` x `ch` css px) lands under `now`.
 * A world point at bitmap pixel `c` is at `c * s + (now.x - s * drawn.x)` on the stage.
 */
export function bitmapPlacement(drawn: View, cw: number, ch: number, now: View): BitmapPlacement {
  const s = now.k / drawn.k;
  return {
    dx: now.x - s * drawn.x,
    dy: now.y - s * drawn.y,
    dw: cw * s,
    dh: ch * s,
    stretch: s,
  };
}

/** Whether the placed bitmap covers the whole stage and is not stretched too far. */
export function covers(place: BitmapPlacement, vw: number, vh: number): boolean {
  if (place.stretch > MAX_STRETCH || place.stretch < 1 / MAX_STRETCH) return false;
  return (
    place.dx <= 0.5 &&
    place.dy <= 0.5 &&
    place.dx + place.dw >= vw - 0.5 &&
    place.dy + place.dh >= vh - 0.5
  );
}

/** The view to draw the bitmap with: the stage's view shifted so the stage sits in the middle. */
export function overscanView(
  view: View,
  vw: number,
  vh: number,
): { view: View; w: number; h: number } {
  const w = Math.ceil(vw * OVERSCAN);
  const h = Math.ceil(vh * OVERSCAN);
  const ox = (w - vw) / 2;
  const oy = (h - vh) / 2;
  return { view: { x: view.x + ox, y: view.y + oy, k: view.k }, w, h };
}

/** What a frame does. */
export type FrameAction =
  /** Nothing changed. */
  | "idle"
  /** Draw the crisp picture straight onto the stage. */
  | "crisp"
  /** Only the lit path changed: the kept crisp picture, with the highlight drawn over it. */
  | "highlight"
  /** Draw the bitmap again at the current view, then place it. */
  | "rebuild"
  /** Place the bitmap that is there. */
  | "blit";

export interface Timers {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const BROWSER_TIMERS: Timers = {
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class FrameScheduler {
  private gesturing = false;
  private dirty = true;
  private lit = false;
  private lastBitmap = -Infinity;
  private timer: unknown = null;

  /** `onSettle` runs when a gesture ends: the host asks for a frame, which will be crisp. */
  constructor(
    private readonly onSettle: () => void,
    private readonly timers: Timers = BROWSER_TIMERS,
  ) {}

  get inGesture(): boolean {
    return this.gesturing;
  }

  /** The camera moved by the wheel, a drag, a pinch or a flight. */
  gesture(): void {
    this.gesturing = true;
    this.dirty = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.gesturing = false;
      // The crisp picture replaces the bitmap that was stretched during the gesture.
      this.dirty = true;
      this.onSettle();
    }, SETTLE_MS);
  }

  /** Something other than the camera changed (states, selection, hover, theme, size). */
  invalidate(): void {
    this.dirty = true;
  }

  /** Only the lit path changed (a hover): the kept picture stays, the highlight is drawn again. */
  highlight(): void {
    this.lit = true;
  }

  /** What the next frame does; `hasBitmap` and `bitmapCovers` describe the cache. */
  next(hasBitmap: boolean, bitmapCovers: boolean): FrameAction {
    if (!this.gesturing) {
      if (this.dirty) {
        this.dirty = false;
        this.lit = false;
        return "crisp";
      }
      if (this.lit) {
        this.lit = false;
        return "highlight";
      }
      return "idle";
    }
    this.dirty = false;
    this.lit = false;
    const now = this.timers.now();
    if (!hasBitmap || (!bitmapCovers && now - this.lastBitmap >= RERENDER_MS)) {
      this.lastBitmap = now;
      return "rebuild";
    }
    // A bitmap that no longer covers the stage waits for its turn (it is drawn again within
    // `RERENDER_MS`); until then the part it leaves bare shows the background.
    return "blit";
  }

  /** The bitmap was drawn at `at` outside `next` (the host rebuilt it on its own). */
  bitmapDrawn(): void {
    this.lastBitmap = this.timers.now();
  }

  stop(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.gesturing = false;
  }
}
