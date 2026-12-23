/** The island names at the fit view: each island is named, in a form that fits its frame. */
import { describe, expect, it } from "vitest";
import { LETTER, mapLabels } from "@/lib/stage/mapLabels";
import { layoutStage } from "@/lib/stage/layout";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

const SIZES = [
  [1040, 730],
  [2300, 1400],
] as const;

describe("mapLabels at the fit view", () => {
  for (const name of ["physical7k", "cells23", "hidden7k"] as const) {
    for (const [width, height] of SIZES) {
      it(`${name} at ${width}: island names are whole words that fit their frames`, () => {
        const scene = sceneOf(fixtureFabric(name));
        const layout = layoutStage(scene, width / height);
        const { bounds } = layout;
        const k = Math.min(width / bounds.w, height / bounds.h);
        const view = { k, x: -bounds.x * k, y: -bounds.y * k };
        const titles = mapLabels(scene, layout, { view, width, height }).filter((l) => l.strong);
        // An island in the upper row of a wrapped map is named over its head.
        const named = titles.filter((l) => l.baseline === "bottom" || l.baseline === "top");
        const wide = [...layout.islands.w].filter((w) => w * k >= 28);
        expect(named).toHaveLength(wide.length);
        for (const title of named) {
          expect(title.text).toMatch(/\d/);
          expect(title.text.length * title.size * LETTER).toBeLessThanOrEqual(title.max!);
        }
      });
    }
  }
});
