/**
 * The camera move between the map and a node's interior: its state machine, the style of each
 * phase, and the box a node opens from, on `physical7k`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import {
  ZOOM_CLOSED,
  ZOOM_MS,
  nextZoom,
  nodeBox,
  zoomStyle,
  type NodeZoom,
  type ZoomBox,
} from "@/lib/fabricNodeZoom";

const AREA = { w: 1000, h: 600 };
const TILE: ZoomBox = { x: 400, y: 200, w: 40, h: 60 };
const open = (animate: boolean, from: ZoomBox | null = TILE) =>
  nextZoom(ZOOM_CLOSED, { type: "open", from, area: AREA, animate });

describe("the state machine", () => {
  it("opens through opening and run to open", () => {
    const opening = open(true);
    expect(opening).toMatchObject({ phase: "opening", run: false, from: TILE });
    const running = nextZoom(opening, { type: "run" });
    expect(running).toMatchObject({ phase: "opening", run: true });
    expect(nextZoom(running, { type: "settled" })).toMatchObject({ phase: "open", run: false });
  });

  it("cuts when it may not animate or has no tile to start from", () => {
    expect(open(false).phase).toBe("open");
    expect(open(true, null).phase).toBe("open");
    expect(open(false).from).toBeNull();
  });

  it("plays back into the tile on close, then is closed", () => {
    const settled = nextZoom(nextZoom(open(true), { type: "run" }), { type: "settled" });
    const closing = nextZoom(settled, { type: "close", from: TILE, animate: true });
    expect(closing).toMatchObject({ phase: "closing", from: TILE, area: AREA });
    expect(nextZoom(closing, { type: "closed" })).toEqual(ZOOM_CLOSED);
  });

  it("closes at once when it may not animate", () => {
    const settled = nextZoom(nextZoom(open(true), { type: "run" }), { type: "settled" });
    expect(nextZoom(settled, { type: "close", from: TILE, animate: false })).toEqual(ZOOM_CLOSED);
  });

  it("closes a sheet that was only cut open with no animation, whatever the flag says", () => {
    const cut = open(false);
    expect(nextZoom(cut, { type: "close", from: TILE, animate: true })).toEqual(ZOOM_CLOSED);
  });

  it("ignores events that do not fit the phase", () => {
    expect(nextZoom(ZOOM_CLOSED, { type: "run" })).toEqual(ZOOM_CLOSED);
    expect(nextZoom(ZOOM_CLOSED, { type: "settled" })).toEqual(ZOOM_CLOSED);
    expect(nextZoom(ZOOM_CLOSED, { type: "close", from: TILE, animate: true })).toEqual(
      ZOOM_CLOSED,
    );
    const closing: NodeZoom = { phase: "closing", from: TILE, area: AREA, run: true };
    expect(nextZoom(closing, { type: "close", from: TILE, animate: true })).toBe(closing);
    const settled: NodeZoom = { phase: "open", from: TILE, area: AREA, run: false };
    expect(nextZoom(settled, { type: "closed" })).toBe(settled);
  });
});

describe("the style of the sheet", () => {
  it("starts opening at the tile, transparent, without a transition", () => {
    const s = zoomStyle(open(true));
    expect(s.opacity).toBe("0");
    expect(s.transition).toBe("none");
    // 40 of 1000 wide, 60 of 600 high, moved onto the tile.
    expect(s.transform).toBe("translate(400px, 200px) scale(0.04, 0.1)");
  });

  it("grows to the whole area in 300 ms, eased, once it runs", () => {
    const s = zoomStyle(nextZoom(open(true), { type: "run" }));
    expect(s.transform).toBe("none");
    expect(s.opacity).toBe("1");
    expect(ZOOM_MS).toBe(300);
    expect(s.transition).toContain("transform 300ms cubic-bezier");
    expect(s.transition).toContain("opacity 300ms");
  });

  it("is plain once open, and plain for a sheet that was cut open", () => {
    const settled = nextZoom(nextZoom(open(true), { type: "run" }), { type: "settled" });
    expect(zoomStyle(settled)).toMatchObject({
      transform: "none",
      opacity: "1",
      transition: "none",
    });
    expect(zoomStyle(open(false))).toMatchObject({ transform: "none", opacity: "1" });
  });

  it("shrinks back to the tile, animated, on close", () => {
    const settled = nextZoom(nextZoom(open(true), { type: "run" }), { type: "settled" });
    const closing = nextZoom(settled, { type: "close", from: TILE, animate: true });
    const s = zoomStyle(closing);
    expect(s.transform).toBe("translate(400px, 200px) scale(0.04, 0.1)");
    expect(s.opacity).toBe("0");
    expect(s.transition).toContain("300ms");
  });
});

describe("the box a node opens from", () => {
  const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
  const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  const node = index.indexOf.get("node6481") as number;
  const leaf = layout.groups[index.leafOf[node]];
  const k = 20;
  const view = { k, x: 700 - layout.nodeX[node] * k, y: 300 - layout.nodeY[node] * k };

  it("covers the node's tile and the leaf bar above it", () => {
    const box = nodeBox(layout, index, view, { w: 1400, h: 800 }, node)!;
    expect(box.w).toBeCloseTo(k, 5);
    const barTop = leaf.bar!.y * k + view.y;
    expect(box.y).toBeCloseTo(barTop, 5);
    expect(box.y + box.h).toBeCloseTo((layout.nodeY[node] + 0.5) * k + view.y, 5);
    expect(box.x + box.w / 2).toBeCloseTo(700, 5);
  });

  it("is null for a node off the screen", () => {
    expect(nodeBox(layout, index, { k, x: -90000, y: 0 }, { w: 1400, h: 800 }, node)).toBeNull();
  });

  it("is never a speck", () => {
    const far = { k: 2, x: 700 - layout.nodeX[node] * 2, y: 300 - layout.nodeY[node] * 2 };
    const box = nodeBox(layout, index, far, { w: 1400, h: 800 }, node)!;
    expect(box.w).toBeGreaterThanOrEqual(12);
    expect(box.h).toBeGreaterThanOrEqual(12);
  });
});
