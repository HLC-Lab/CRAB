/**
 * Hit-testing the links through the grid over the layout (`LayoutCache.grid`): it finds what a scan
 * of every cable finds, and a thousand tests on a 20 000-node machine are cheap. The wiring from the
 * islands to the core is found through its own list.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { coreWiring, hitCoreLink } from "@/lib/fabricCoreWiring";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { cacheOf, hitCable } from "@/lib/fabricMapHit";
import { physicalLayout } from "./fabricHelpers";
import { RUNS, bestOf, seeded } from "./scaleHelpers";
import { synthPhysicalFabric } from "./physicalSynth";

const physical7k = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./../fixtures/fabric/physical7k.json", import.meta.url)),
    "utf8",
  ),
).fabric as Fabric;

describe("the cable grid", () => {
  const index = buildFabricIndex(physical7k);
  const layout = layoutFabric(layoutInputOf(physical7k, index));
  const cache = cacheOf(layout, index);

  it("lists every leaf's uplink, on screen or not", () => {
    const leaves = index.groups.filter((g) => g.level === 0).length;
    expect(cache.leafUplinks).toHaveLength(leaves);
    for (const i of cache.leafUplinks) expect(index.groups[cache.cableFrom[i]].level).toBe(0);
  });

  it("finds a cable by a point on its first stretch, at the cell level", () => {
    let found = 0;
    layout.cables.forEach((c, i) => {
      // A point a little way along the cable's first segment.
      const next = c.via ? [c.via[0], c.via[1]] : [c.x2, c.y2];
      const x = c.x1 + (next[0] - c.x1) * 0.25;
      const y = c.y1 + (next[1] - c.y1) * 0.25;
      const hit = hitCable(layout, index, x, y, 0.3, "cell");
      expect(hit, `cable ${i}`).toBeGreaterThanOrEqual(0);
      if (hit === i) found += 1;
    });
    // Most cables are the nearest thing to their own points (a few share a stretch with a neighbour).
    expect(found).toBeGreaterThan(layout.cables.length * 0.6);
  });

  it("finds nothing far from every cable", () => {
    expect(hitCable(layout, index, -80, -80, 0.5, "cell")).toBe(-1);
    expect(hitCable(layout, index, layout.world.w + 80, 5, 0.5, "cell")).toBe(-1);
  });

  it("finds a link to a core group by a point on it", () => {
    const links = coreWiring(layout, index);
    links.forEach((l, i) => {
      const x = l.x1 + (l.x2 - l.x1) * 0.4;
      const y = l.y1 + (l.y2 - l.y1) * 0.4;
      const at = hitCoreLink(layout, index, x, y, 0.2);
      expect(at, `link ${i}`).toBeGreaterThanOrEqual(0);
      expect(links[at].island).toBeDefined();
    });
  });
});

describe("a thousand hit tests on a 20 000-node documented machine", () => {
  const { index, layout } = physicalLayout(synthPhysicalFabric());

  it("take under 150 ms of CPU (3x the 50 ms budget of the other hit tests)", () => {
    const rand = seeded(5);
    const points: [number, number][] = [];
    for (let n = 0; n < 1000; n++) points.push([rand() * layout.world.w, rand() * layout.world.h]);
    const best = bestOf(RUNS, () => {
      for (const [x, y] of points) {
        hitCable(layout, index, x, y, 0.6, "cell", 2.5);
        hitCoreLink(layout, index, x, y, 0.6);
      }
    });
    if (process.env.CRAB_SCALE_REPORT === "1") {
      console.log(`scale 1000 link hit tests (20k): ${best.toFixed(2)} ms, budget 50 ms`);
    }
    expect(best).toBeLessThan(150);
  });
});
