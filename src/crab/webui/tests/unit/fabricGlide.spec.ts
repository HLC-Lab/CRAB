import { describe, expect, it } from "vitest";

import {
  COAST_TAU,
  coastFrame,
  glideScale,
  releaseVelocity,
  type Velocity,
} from "@/lib/fabricGlide";

function coast(v: Velocity, dt: number): number {
  let left: Velocity | null = v;
  let x = 0;
  for (let i = 0; left !== null && i < 1000; i++) {
    const f = coastFrame(left, dt);
    x += f.dx;
    left = f.left;
  }
  return x;
}

describe("zoom glide", () => {
  it("is nearly there in 120 ms and then lands on the target", () => {
    let k = 1;
    for (let t = 0; t < 120; t += 16) k = glideScale(k, 2, 16);
    expect(k).toBeGreaterThan(1.9);
    for (let t = 0; t < 200; t += 16) k = glideScale(k, 2, 16);
    expect(k).toBe(2);
  });
});

describe("coast", () => {
  it("travels the same distance at any frame rate", () => {
    expect(coast({ vx: 1, vy: 0 }, 8)).toBeCloseTo(COAST_TAU, 6);
    expect(coast({ vx: 1, vy: 0 }, 33)).toBeCloseTo(COAST_TAU, 6);
  });

  it("takes its speed from the last moves of a drag, and none from a pointer at rest", () => {
    const samples = [0, 16, 32, 48].map((t) => ({ x: t * 2, y: 0, t }));
    expect(releaseVelocity(samples, 50)).toEqual({ vx: 2, vy: 0 });
    expect(releaseVelocity(samples, 200)).toBeNull();
    expect(releaseVelocity([{ x: 0, y: 0, t: 0 }], 1)).toBeNull();
  });
});
