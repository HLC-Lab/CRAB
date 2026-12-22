/**
 * The levels of detail of the scene map by tile width, their crossfade weights, and the bitmap
 * cache's scheduling during a gesture (fake clock and timers).
 */
import { describe, expect, it } from "vitest";
import {
  FrameScheduler,
  MAX_STRETCH,
  OVERSCAN,
  RERENDER_MS,
  SETTLE_MS,
  bitmapPlacement,
  covers,
  overscanView,
  type Timers,
} from "@/lib/fabricSceneCache";
import { T_B, T_C, T_D, T_NAME, fade, levelOf, lodWeights, pairStroke } from "@/lib/fabricSceneLod";

describe("level by tile width", () => {
  it.each([
    [1, "A"],
    [4.4, "A"],
    [4.5, "B"],
    [12.9, "B"],
    [13, "C"],
    [33.9, "C"],
    [34, "D"],
    [109.9, "D"],
    [110, "E"],
    [400, "E"],
  ])("a tile %f px wide is level %s", (tw, level) => {
    expect(levelOf(tw)).toBe(level);
  });

  it("crossfades: each level's weight is a smooth 0 to 1 over a x1.3 zoom, never a step", () => {
    for (const edge of [T_B, T_C, T_D, T_NAME]) {
      expect(fade(edge / 1.3, edge)).toBe(0);
      expect(fade(edge * 1.3, edge)).toBe(1);
      expect(fade(edge, edge)).toBeCloseTo(0.5, 6);
      let last = 0;
      for (let tw = edge / 1.3; tw <= edge * 1.3; tw *= 1.01) {
        const w = fade(tw, edge);
        expect(w).toBeGreaterThanOrEqual(last);
        expect(w - last).toBeLessThan(0.1);
        last = w;
      }
    }
  });

  it.each([
    [1, { A: 1, B: 0, C: 0 }],
    [8, { A: 0, B: 1, C: 0 }],
    [20, { A: 0, B: 0, C: 1 }],
  ])("a tile %f px wide draws only its own level", (tw, want) => {
    const w = lodWeights(tw);
    expect(w.A).toBeCloseTo(want.A, 6);
    expect(w.B).toBeCloseTo(want.B, 6);
    expect(w.C).toBeCloseTo(want.C, 6);
  });

  it("A, B and C together always cover the picture: the three never all fade at once", () => {
    for (let tw = 0.5; tw < 200; tw *= 1.02) {
      const w = lodWeights(tw);
      expect(w.A + w.B + w.C).toBeGreaterThan(0.7);
    }
  });

  it("keeps the leaf block as a backing while the tiles are small, so mid zoom is not empty", () => {
    const mid = lodWeights(8);
    expect(mid.tile).toBeGreaterThan(0.9);
    expect(mid.block).toBeGreaterThan(0.15);
    expect(lodWeights(40).block).toBeLessThan(0.01);
    expect(lodWeights(1).block).toBeGreaterThan(0.95);
  });

  it("strokes a bundle thin: 0.55 + 0.3 sqrt(k) css px, capped at 3", () => {
    expect(pairStroke(1)).toBeCloseTo(0.85, 6);
    expect(pairStroke(16)).toBeCloseTo(1.75, 6);
    expect(pairStroke(10_000)).toBe(3);
  });
});

/** A clock and timers the test moves by hand. */
function fakeTimers(): { timers: Timers; advance(ms: number): void; now: () => number } {
  let t = 1000;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    timers: {
      now: () => t,
      set: (fn, ms) => {
        const id = next++;
        pending.set(id, { at: t + ms, fn });
        return id;
      },
      clear: (h) => void pending.delete(h as number),
    },
    advance(ms) {
      t += ms;
      for (const [id, p] of [...pending]) {
        if (p.at <= t) {
          pending.delete(id);
          p.fn();
        }
      }
    },
  };
}

describe("the gesture bitmap", () => {
  const VIEW = { x: -100, y: -50, k: 1 };

  it("is 1.5x the stage with the stage in the middle", () => {
    const o = overscanView(VIEW, 1000, 600);
    expect(OVERSCAN).toBe(1.5);
    expect([o.w, o.h]).toEqual([1500, 900]);
    expect(o.view).toEqual({ x: VIEW.x + 250, y: VIEW.y + 150, k: 1 });
  });

  it("lands unmoved on the view it was drawn for, and follows a pan and a zoom", () => {
    const o = overscanView(VIEW, 1000, 600);
    const same = bitmapPlacement(o.view, o.w, o.h, VIEW);
    expect([same.dx, same.dy, same.dw, same.dh]).toEqual([-250, -150, 1500, 900]);
    expect(covers(same, 1000, 600)).toBe(true);
    // A pan of 100 px keeps covering; a pan of 300 px leaves the right edge bare.
    expect(covers(bitmapPlacement(o.view, o.w, o.h, { ...VIEW, x: VIEW.x - 100 }), 1000, 600)).toBe(
      true,
    );
    expect(covers(bitmapPlacement(o.view, o.w, o.h, { ...VIEW, x: VIEW.x - 300 }), 1000, 600)).toBe(
      false,
    );
    // A zoom about the centre of the stage keeps the picture under the same world point.
    const zoomed = { x: 500 - (500 - VIEW.x) * 1.2, y: 300 - (300 - VIEW.y) * 1.2, k: 1.2 };
    const p = bitmapPlacement(o.view, o.w, o.h, zoomed);
    expect(p.stretch).toBeCloseTo(1.2, 6);
    expect(covers(p, 1000, 600)).toBe(true);
  });

  it("is stale when stretched past the limit either way", () => {
    const o = overscanView(VIEW, 1000, 600);
    const far = {
      x: 500 - (500 - VIEW.x) * (MAX_STRETCH + 0.1),
      y: 300 - (300 - VIEW.y) * (MAX_STRETCH + 0.1),
      k: MAX_STRETCH + 0.1,
    };
    expect(covers(bitmapPlacement(o.view, o.w, o.h, far), 1000, 600)).toBe(false);
  });
});

describe("what each frame does", () => {
  it("draws crisp once for a change that is no gesture, then idles", () => {
    const clock = fakeTimers();
    const s = new FrameScheduler(() => undefined, clock.timers);
    expect(s.next(false, false)).toBe("crisp");
    expect(s.next(false, false)).toBe("idle");
    s.invalidate();
    expect(s.next(false, false)).toBe("crisp");
    expect(s.next(false, false)).toBe("idle");
  });

  it("builds the bitmap at the first frame of a gesture and only moves it after", () => {
    const clock = fakeTimers();
    const s = new FrameScheduler(() => undefined, clock.timers);
    s.next(false, false);
    s.gesture();
    expect(s.next(false, false)).toBe("rebuild");
    for (let i = 0; i < 5; i++) {
      clock.advance(16);
      s.gesture();
      expect(s.next(true, true)).toBe("blit");
    }
  });

  it("draws the bitmap again at most every 240 ms, and only when it no longer covers the stage", () => {
    const clock = fakeTimers();
    const s = new FrameScheduler(() => undefined, clock.timers);
    s.gesture();
    expect(s.next(false, false)).toBe("rebuild");
    clock.advance(100);
    s.gesture();
    // Not covering, but too soon: the bare edge shows the background for now.
    expect(s.next(true, false)).toBe("blit");
    clock.advance(RERENDER_MS);
    s.gesture();
    expect(s.next(true, false)).toBe("rebuild");
    clock.advance(RERENDER_MS);
    s.gesture();
    // Covering: never redrawn, however long the gesture goes on.
    expect(s.next(true, true)).toBe("blit");
  });

  it("draws crisp after the gesture settles, once", () => {
    const clock = fakeTimers();
    let settled = 0;
    const s = new FrameScheduler(() => (settled += 1), clock.timers);
    s.gesture();
    s.next(false, false);
    clock.advance(SETTLE_MS - 1);
    expect(settled).toBe(0);
    expect(s.inGesture).toBe(true);
    clock.advance(1);
    expect(settled).toBe(1);
    expect(s.inGesture).toBe(false);
    expect(s.next(true, true)).toBe("crisp");
    expect(s.next(true, true)).toBe("idle");
  });

  it("a new gesture event pushes the settle time back", () => {
    const clock = fakeTimers();
    let settled = 0;
    const s = new FrameScheduler(() => (settled += 1), clock.timers);
    s.gesture();
    clock.advance(SETTLE_MS - 20);
    s.gesture();
    clock.advance(SETTLE_MS - 20);
    expect(settled).toBe(0);
    clock.advance(40);
    expect(settled).toBe(1);
  });
});

describe("links to the core", () => {
  it("stay island bands until well inside the machine, then pairs, then cables", () => {
    const far = lodWeights(T_B * 3);
    expect([far.uA, far.uB, far.uC]).toEqual([1, 0, 0]);
    expect(far.C).toBeGreaterThan(0);
    const mid = lodWeights(36);
    expect([mid.uA, mid.uB, mid.uC]).toEqual([0, 1, 0]);
    expect(lodWeights(90).uC).toBe(1);
  });
});

describe("fault marks", () => {
  it("shows drained and down glyphs before the other states, and both give way to cards", () => {
    const mid = lodWeights(T_C + 1);
    expect(mid.faultGlyph).toBeGreaterThan(0.9);
    expect(mid.stateGlyph).toBeLessThan(0.01);
    expect(lodWeights(T_B).faultGlyph).toBeLessThan(0.01);
    expect(lodWeights(400).faultGlyph).toBeLessThan(0.01);
  });
});
