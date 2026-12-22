import { describe, expect, it } from "vitest";
import {
  arrangements,
  columnChoices,
  fitScore,
  gridArrangement,
  isUniform,
  stackArrangement,
} from "@/lib/fabricSceneArrange";

const box = (w: number, h: number) => ({ w, h });

describe("fabric scene arrangement", () => {
  it("lays a grid with equal columns, the last row on the same columns", () => {
    const at = gridArrangement(
      [box(10, 4), box(10, 4), box(20, 4), box(10, 4), box(10, 4)],
      3,
      2,
      1,
    );
    expect([at.w, at.h]).toEqual([10 + 10 + 20 + 4, 9]);
    expect(at.x.slice(3)).toEqual(at.x.slice(0, 2));
    expect(at.level).toEqual([0, 0, 0, 1, 1]);
  });

  it("stacks short boxes beside a tall one, never taller than the limit", () => {
    const boxes = [box(30, 100), box(10, 30), box(10, 30), box(10, 30), box(10, 30), box(4, 20)];
    const at = stackArrangement(boxes, 100, 5, 2);
    expect(at.column).toEqual([0, 1, 1, 1, 2, 2]);
    expect(at.level).toEqual([0, 0, 1, 2, 0, 1]);
    expect(at.h).toBe(100);
    expect(at.w).toBe(30 + 10 + 10 + 10);
    // A narrow box sits in the middle of its column.
    expect(at.x[5]).toBe(at.x[4] + 3);
  });

  it("offers grids for boxes of one height and one stacked row otherwise", () => {
    const boxes = Array.from({ length: 6 }, () => box(10, 4));
    expect(arrangements(boxes, true, 1, 1)).toHaveLength(6);
    expect(arrangements([box(10, 40), box(10, 4)], false, 1, 1)).toHaveLength(1);
    expect(arrangements([], true, 1, 1)[0].w).toBe(0);
    expect(isUniform([100, 120])).toBe(true);
    expect(isUniform([100, 20])).toBe(false);
  });

  it("scores by the zoom the world fits at", () => {
    expect(fitScore(200, 50, 2)).toBeGreaterThan(fitScore(400, 50, 2));
    // Both sides full beats a wide strip.
    expect(fitScore(200, 100, 2)).toBeGreaterThan(fitScore(300, 50, 2));
  });

  it("tries up to four columns a leaf, keeping at least four rows", () => {
    expect(columnChoices([12])).toEqual([[1], [2], [3]]);
    expect(columnChoices([10, 72])).toHaveLength(3 * 4);
    expect(columnChoices([5, 8, 40, 72])).toHaveLength(4);
    expect(columnChoices([])).toEqual([[]]);
  });
});
