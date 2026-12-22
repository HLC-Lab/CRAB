/** Which rows of a long list are in the page. */
import { describe, expect, it } from "vitest";
import { rowOffsets, rowsToRender } from "@/lib/virtualRows";

const offsets = rowOffsets(Array.from({ length: 1000 }, (_, i) => (i % 2 === 0 ? 24 : 42)));

describe("virtual rows", () => {
  it("renders the rows in view with a margin, and the two ends", () => {
    const rows = rowsToRender(offsets, 6600, 660, 4);
    expect(rows[0]).toBe(0);
    expect(rows.at(-1)).toBe(999);
    expect(rows.slice(1, -1)[0]).toBe(196);
    expect(rows.slice(1, -1).at(-1)).toBe(224);
    expect(rows.length).toBeLessThan(40);
  });

  it("keeps the focused row and its neighbours when they are scrolled away", () => {
    expect(rowsToRender(offsets, 0, 100, 2, 500)).toEqual(expect.arrayContaining([499, 500, 501]));
  });

  it("renders only the ends of a list that is out of view", () => {
    expect(rowsToRender(offsets, -2000, 800, 8)).toEqual([0, 999]);
    expect(rowsToRender(offsets, offsets[1000] + 10, 800, 8)).toEqual([0, 999]);
    expect(rowsToRender([0], 0, 800, 8)).toEqual([]);
  });
});
