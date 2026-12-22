// What the pointer is over is not yet what the page shows: a target has to be held for a moment
// before anything lights up, so a pointer that sweeps across the map (or trembles on an edge) does
// not make the picture flash. Pure: the clock and the timers are handed in.

import type { Timers } from "@/lib/fabricSceneCache";

/** A first target must be held this long: a pointer on its way somewhere else lights nothing. */
export const SETTLE_FRESH_MS = 80;
/** With a card open, stepping to a neighbour of the same kind (tile to tile) answers faster. */
export const SETTLE_NEXT_MS = 40;
/** From link to link: they cross, so the pointer passes over many on the way to the one it means. */
export const SETTLE_LINK_MS = 120;
/** A thin target counts as held only while the pointer stays this near where its wait began (px). */
export const REST_PX = 2;
/** The shown target outlives a pointer that is over nothing: crossing a gap does not blink. */
export const LINGER_MS = 150;
/** The least time between two changes on screen, whatever the pointer does. */
export const MIN_GAP_MS = 100;

export interface IntentRules<T> {
  same(a: T | null, b: T | null): boolean;
  /** A target so thin and crowded that the pointer must come to rest on it (a link). */
  thin(target: T): boolean;
  /** How long `b` must be held while `a` is shown. */
  settle(a: T, b: T): number;
  change(shown: T | null): void;
}

export class HoverIntent<T> {
  /** What the page shows. */
  shown: T | null = null;
  /** The last target offered, settled or not. */
  wanted: T | null = null;
  private held = false;
  private from = { x: 0, y: 0 };
  private timer: unknown = null;
  private changedAt = -Infinity;

  constructor(
    private readonly rules: IntentRules<T>,
    private readonly timers: Timers,
  ) {}

  /**
   * What is under the pointer, which is at `at`. Offering the same thing again does not restart its
   * wait, unless it is thin and the pointer is still on the move.
   */
  offer(target: T | null, at = this.from): void {
    if (this.held) return;
    if (this.rules.same(target, this.wanted)) {
      const moved = Math.hypot(at.x - this.from.x, at.y - this.from.y) > REST_PX;
      if (this.timer === null || target === null || !moved || !this.rules.thin(target)) return;
    }
    this.from = at;
    this.wanted = target;
    this.stop();
    if (this.rules.same(target, this.shown)) return;
    const delay =
      target === null
        ? LINGER_MS
        : this.shown === null
          ? SETTLE_FRESH_MS
          : this.rules.settle(this.shown, target);
    const now = this.timers.now();
    const due = Math.max(now + delay, this.changedAt + MIN_GAP_MS);
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.show(this.wanted);
    }, due - now);
  }

  /** The camera is moving: what is shown stays, whatever passes under the pointer. */
  hold(): void {
    this.held = true;
    this.stop();
    this.wanted = this.shown;
  }

  release(): void {
    this.held = false;
  }

  /** Drop the target at once (an explicit key, not a pointer that wandered off). */
  reset(): void {
    this.stop();
    this.wanted = null;
    if (this.shown !== null) this.show(null);
  }

  stop(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private show(target: T | null): void {
    this.shown = target;
    this.changedAt = this.timers.now();
    this.rules.change(target);
  }
}
