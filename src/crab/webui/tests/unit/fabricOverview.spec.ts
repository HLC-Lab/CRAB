import { describe, expect, it } from "vitest";

import { centredOn, overviewOf, overviewPoint } from "@/lib/fabricOverview";
import type { SceneLayout } from "@/lib/fabricSceneLayout";

const layout = {
  bounds: { x0: 0, y0: 0, x1: 1000, y1: 500 },
  frames: [{ island: 0, x: 0, y: 0, w: 400, h: 500, label: "a" }],
  coreBoxes: [],
  sw: { x: [], y: [], w: [], h: [] },
  nodes: { x: new Float32Array(300), y: new Float32Array(300) },
} as unknown as SceneLayout;

describe("overview", () => {
  it("is not shown at the fit", () => {
    expect(overviewOf(layout, { k: 1, x: 0, y: 0 }, 1, 1000, 500)).toBeNull();
  });

  it("frames the part on the stage once zoomed in", () => {
    const o = overviewOf(layout, { k: 2, x: -200, y: 0 }, 1, 1000, 500);
    expect(o?.window).toEqual({ x: 100, y: 0, w: 500, h: 250 });
    expect(o?.width).toBe(190);
    expect(o?.height).toBe(95);
    expect(o?.boxes).toHaveLength(1);
  });

  it("puts a point of the overview in the middle of the stage", () => {
    const p = overviewPoint(layout, 0.5, 0.5);
    expect(centredOn({ k: 2, x: 0, y: 0 }, p.x, p.y, 1000, 500)).toEqual({
      k: 2,
      x: -500,
      y: -250,
    });
  });
});
