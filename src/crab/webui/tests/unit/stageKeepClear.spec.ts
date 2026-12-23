/** Names at the edge and the hover card keep off what floats over the map. */
import { describe, expect, it } from "vitest";
import { placeCard } from "@/lib/fabricCardPlace";
import { createLit, litOf } from "@/lib/stage/lit";
import { edgeLabels } from "@/lib/stage/mapLabels";
import { physical } from "./stageHelpers";

const W = 1600;
const H = 800;
const KEY = { x: 0, y: H - 40, w: 500, h: 40 };
const TOOLS = { x: W - 200, y: 8, w: 192, h: 30 };

describe("keeping off the overlays", () => {
  it("moves a name at the edge off the key", () => {
    const { scene, layout } = physical();
    const lit = litOf(scene, layout, { kind: "cores", of: 0 }, createLit(scene));
    // Zoomed on the top left of the core: every island the group reaches is off the foot.
    const k = 40;
    const at = layout.cores;
    const stage = { view: { k, x: -at.x[0] * k, y: -at.y[0] * k }, width: W, height: H };
    const under = edgeLabels(scene, layout, lit, stage);
    const key = { x: 0, y: H - 90, w: W, h: 90 };
    const clear = edgeLabels(scene, layout, lit, { ...stage, avoid: [key] });
    expect(under.length).toBeGreaterThan(0);
    expect(under.some((e) => e.y + 13 > key.y)).toBe(true);
    for (const e of clear) expect(e.y + 13).toBeLessThanOrEqual(key.y);
  });

  it("puts the card under the tools, over the key", () => {
    const card = { w: 290, h: 200 };
    const stage = { w: W, h: H };
    const top = placeCard({ x: 1050, y: 0, w: 100, h: 100 }, card, stage, [TOOLS, KEY]);
    expect(top.top).toBeGreaterThanOrEqual(TOOLS.y + TOOLS.h);
    const foot = placeCard({ x: 320, y: 760, w: 100, h: 30 }, card, stage, [TOOLS, KEY]);
    const clear = foot.left >= KEY.w || foot.top + card.h <= KEY.y;
    expect(clear).toBe(true);
  });
});
