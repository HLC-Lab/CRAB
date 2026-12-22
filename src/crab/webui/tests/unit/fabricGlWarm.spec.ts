import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({
  painters: [] as { left: number; destroyed: boolean }[],
  fail: false,
}));
vi.mock("@/lib/gl/painter", () => ({
  GlPainter: class {
    left = 3;
    destroyed = false;
    constructor() {
      if (made.fail) throw new Error("no WebGL2");
      made.painters.push(this);
    }
    prepare() {
      return --this.left <= 0;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

import { dropWarmPainter, takeWarmPainter, warmPainter } from "@/lib/gl/warm";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: () => ({ className: "" }) });
  made.painters.length = 0;
  made.fail = false;
});
afterEach(() => {
  dropWarmPainter();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the painter made ready before the map", () => {
  it("prepares one painter over several tasks and hands it over once", () => {
    warmPainter();
    warmPainter();
    expect(made.painters).toHaveLength(0);
    vi.runAllTimers();
    expect(made.painters).toHaveLength(1);
    expect(made.painters[0].left).toBe(0);
    expect(takeWarmPainter()?.painter).toBe(made.painters[0]);
    expect(takeWarmPainter()).toBeNull();
  });

  it("stops preparing once the map has taken it part way", () => {
    warmPainter();
    vi.advanceTimersToNextTimer();
    const taken = takeWarmPainter();
    vi.runAllTimers();
    expect(taken).not.toBeNull();
    expect(made.painters).toHaveLength(1);
    expect(made.painters[0].left).toBe(3);
  });

  it("frees a painter no map took", () => {
    warmPainter();
    vi.runAllTimers();
    dropWarmPainter();
    expect(made.painters[0].destroyed).toBe(true);
  });

  it("has none to give without WebGL2", () => {
    made.fail = true;
    warmPainter();
    vi.runAllTimers();
    expect(takeWarmPainter()).toBeNull();
  });
});
