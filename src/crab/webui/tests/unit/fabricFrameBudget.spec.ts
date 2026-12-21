/**
 * What a frame of the map costs, in CPU time (`process.cpuUsage`, the fastest of five runs, as
 * fabricScale.spec.ts measures), on the 7 612-node `physical7k` and a 20 000-node documented machine
 * built by `physicalSynth.ts`. The context is a plain object whose methods do nothing, so the
 * numbers are what the drawing code costs: the paths it builds and the lists it walks. A frame must
 * fit a 60 fps frame (16 ms) with the browser's own raster work next to it, so the budgets are
 * half of that or less, each asserted at 3x so a loaded machine does not fail them.
 * `CRAB_SCALE_REPORT=1` prints every measured time next to its budget.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import {
  DEFAULT_COLORS,
  drawFabric,
  drawOverlay,
  drawStatic,
  type DrawFrame,
} from "@/lib/fabricDraw";
import { FrameLayers, staticKey } from "@/lib/fabricLayers";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric, lodAt } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitView } from "@/lib/fabricMapView";
import { NodeSelection } from "@/lib/selection";
import { plainCtx } from "./frameHelpers";
import { synthPhysicalFabric } from "./physicalSynth";
import { RUNS, bestOf } from "./scaleHelpers";

/** The budget in milliseconds and what the assert allows (3x). */
const MACHINE_FRAME = { budget: 5, limit: 15 };
const CELL_FRAME = { budget: 12, limit: 36 };
const OVERLAY_FRAME = { budget: 3, limit: 9 };
const CACHED_FRAME = { budget: 3, limit: 9 };

function report(label: string, measured: number, budget: number): void {
  if (process.env.CRAB_SCALE_REPORT === "1") {
    console.log(
      `frame ${label}: ${measured.toFixed(2)} ms, budget ${budget} ms, ratio ${(measured / budget).toFixed(2)}`,
    );
  }
}

const physical7k = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./../fixtures/fabric/physical7k.json", import.meta.url)),
    "utf8",
  ),
).fabric as Fabric;

describe.each([
  ["physical7k (7 612 nodes)", physical7k, 7612],
  ["a 20 000-node documented machine", synthPhysicalFabric(), 20000],
])("one frame of %s", (_name, fabric, nodes) => {
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  const fit = fitView(layout.world, 1440, 900, 24, 40, 48);
  // Zoomed out to a quarter of the window's fit: the islands are tiles (machine level).
  const machineK = layout.lod.cell * 0.8;
  const machine = {
    k: machineK,
    x: 720 - (layout.world.w / 2) * machineK,
    y: 450 - (layout.world.h / 2) * machineK,
  };
  const ctx = plainCtx();
  const frame = (view: DrawFrame["view"], extra: Partial<DrawFrame> = {}): DrawFrame => ({
    layout,
    index,
    view,
    width: 1440,
    height: 900,
    dpr: 1,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    hover: null,
    ...extra,
  });

  it("is the machine it says it is", () => {
    expect(layout.nodeCount).toBe(nodes);
    expect(lodAt(layout, machine.k)).toBe("machine");
    expect(lodAt(layout, fit.k)).toBe("cell");
  });

  it("paints the whole machine, zoomed out, in under 15 ms of CPU (3x the 5 ms budget)", () => {
    const f = frame(machine);
    const best = bestOf(RUNS, () => drawFabric(ctx, f));
    report(`${nodes} machine level`, best, MACHINE_FRAME.budget);
    expect(best).toBeLessThan(MACHINE_FRAME.limit);
  });

  it("paints the whole machine, fitted to the window, in under 36 ms of CPU (3x the 12 ms budget)", () => {
    const f = frame(fit);
    const best = bestOf(RUNS, () => drawFabric(ctx, f));
    report(`${nodes} cell level`, best, CELL_FRAME.budget);
    expect(best).toBeLessThan(CELL_FRAME.limit);
  });

  it("redraws a highlight (an island selected, one link hovered) in under 9 ms (3x the 3 ms budget)", () => {
    const selection = new NodeSelection(index.hosts.length);
    const island = index.groups[layout.tiles.find((t) => index.groups[t].level === 1) as number];
    for (const [a, b] of island.ranges) selection.addRange(a, b);
    const f = frame(fit, { selection, hover: { kind: "cable", cable: 0 } });
    const labels = drawStatic(ctx, f);
    const best = bestOf(RUNS, () => drawOverlay(ctx, f, labels));
    report(`${nodes} highlight redraw`, best, OVERLAY_FRAME.budget);
    expect(best).toBeLessThan(OVERLAY_FRAME.limit);
  });

  it("repaints a frame whose view did not move without painting the static layer again", () => {
    const layers = new FrameLayers((w, h) => ({
      canvas: { width: w, height: h },
      ctx: plainCtx(),
    }));
    const f = frame(fit);
    const key = staticKey(f);
    layers.paint(ctx, f, key);
    expect(layers.redraws).toBe(1);
    const moved = frame(fit, { hover: { kind: "cable", cable: 3 } });
    const best = bestOf(RUNS, () => layers.paint(ctx, moved, staticKey(moved)));
    report(`${nodes} hover frame from the cached layer`, best, CACHED_FRAME.budget);
    expect(layers.redraws).toBe(1);
    expect(best).toBeLessThan(CACHED_FRAME.limit);
  });
});
