/**
 * The camera move into a node: the map's own view flies to the node's tile (the scale grows and the
 * tile stays on screen on its way), and the controller plays it frame by frame. On `physical7k`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { FabricMapController } from "@/lib/fabricMapController";
import { anchoredView, type View } from "@/lib/fabricMapView";
import { FLY_MS, nodeBox, nodeCamera } from "@/lib/fabricNodeZoom";

const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
const index = buildFabricIndex(fabric);
const layout = layoutFabric(layoutInputOf(fabric, index));
const node = index.indexOf.get("node6481") as number;
const AREA = { w: 1100, h: 620 };

describe("the view the camera flies to", () => {
  const cam = nodeCamera(layout, AREA, node)!;

  it("puts the node's tile, a square, in the middle of the area and big", () => {
    expect(cam).not.toBeNull();
    const { box } = cam;
    expect(box.w).toBeCloseTo(box.h, 6);
    expect(box.x + box.w / 2).toBeCloseTo(AREA.w / 2, 3);
    expect(box.y + box.h / 2).toBeCloseTo(AREA.h / 2, 3);
    expect(box.h).toBeGreaterThan(AREA.h * 0.5);
    expect(box.h).toBeLessThan(AREA.h);
  });

  it("is where the map really draws the tile at the end: the tile box sits inside the node's box", () => {
    // `nodeBox` is the tile with its leaf bar above it: same column, same bottom edge.
    const full = nodeBox(layout, index, cam.view, AREA, node)!;
    expect(full.x).toBeCloseTo(cam.box.x, 3);
    expect(full.w).toBeCloseTo(cam.box.w, 3);
    expect(full.y + full.h).toBeCloseTo(cam.box.y + cam.box.h, 3);
  });

  it("is a deep zoom: far more pixels per unit than a whole-machine fit", () => {
    expect(cam.view.k).toBeGreaterThan(60);
  });

  it("is null for a node with no place on the map", () => {
    expect(nodeCamera(layout, AREA, -1)).toBeNull();
  });
});

describe("the frames of the flight", () => {
  const start: View = { k: 3, x: -200, y: -80 };
  const end: View = { k: 150, x: -9000, y: -4000 };
  // The world point the camera flies at: where the end view has the middle of the area.
  const anchor = { x: (AREA.w / 2 - end.x) / end.k, y: (AREA.h / 2 - end.y) / end.k };
  const screenOf = (v: View) => ({ x: anchor.x * v.k + v.x, y: anchor.y * v.k + v.y });

  it("starts at the start view and ends at the end view", () => {
    expect(anchoredView(start, end, 0, anchor)).toEqual(start);
    const last = anchoredView(start, end, 1, anchor);
    expect(last.k).toBeCloseTo(end.k, 6);
    expect(last.x).toBeCloseTo(end.x, 4);
    expect(last.y).toBeCloseTo(end.y, 4);
  });

  it("grows the scale smoothly, by the same factor each step", () => {
    const k = [0, 0.25, 0.5, 0.75, 1].map((t) => anchoredView(start, end, t, anchor).k);
    for (let i = 1; i < k.length; i++) expect(k[i]).toBeGreaterThan(k[i - 1]);
    expect(k[2] / k[1]).toBeCloseTo(k[1] / k[0], 6);
  });

  it("keeps the target between where it was and the middle, so it never leaves the screen", () => {
    const from = screenOf(start);
    const to = screenOf(end);
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const at = screenOf(anchoredView(start, end, t, anchor));
      expect(at.x).toBeGreaterThanOrEqual(Math.min(from.x, to.x) - 1e-6);
      expect(at.x).toBeLessThanOrEqual(Math.max(from.x, to.x) + 1e-6);
      expect(at.y).toBeGreaterThanOrEqual(Math.min(from.y, to.y) - 1e-6);
      expect(at.y).toBeLessThanOrEqual(Math.max(from.y, to.y) + 1e-6);
    }
  });
});

describe("the controller flies", () => {
  function make(reduced = false) {
    const calls = { invalidate: 0 };
    const ctl = new FabricMapController(
      layout,
      index,
      null,
      {
        invalidate: () => (calls.invalidate += 1),
        select: () => undefined,
        hover: () => undefined,
        openNode: () => undefined,
      },
      () => reduced,
    );
    ctl.setSize(AREA.w, AREA.h);
    return { ctl, calls };
  }

  const cam = nodeCamera(layout, AREA, node)!;
  const anchor = {
    x: (AREA.w / 2 - cam.view.x) / cam.view.k,
    y: (AREA.h / 2 - cam.view.y) / cam.view.k,
  };

  it("shows the start at once, a view in between half way, and the target at the end", () => {
    const { ctl } = make();
    const start = { ...ctl.view };
    ctl.flyTo(cam.view, FLY_MS, anchor);
    expect(ctl.step(1000)).toBe(true);
    expect(ctl.view).toEqual(start);
    expect(ctl.step(1000 + FLY_MS / 2)).toBe(true);
    expect(ctl.view.k).toBeGreaterThan(start.k);
    expect(ctl.view.k).toBeLessThan(cam.view.k);
    // The node's tile is on screen half way.
    expect(nodeBox(layout, index, ctl.view, AREA, node)).not.toBeNull();
    expect(ctl.step(1000 + FLY_MS + 5)).toBe(false);
    expect(ctl.view.k).toBeCloseTo(cam.view.k, 6);
    expect(ctl.view.x).toBeCloseTo(cam.view.x, 3);
    expect(ctl.view.y).toBeCloseTo(cam.view.y, 3);
  });

  it("flies back to where it was", () => {
    const { ctl } = make();
    const start = { ...ctl.view };
    ctl.flyTo(cam.view, FLY_MS, anchor);
    ctl.step(0);
    ctl.step(FLY_MS + 1);
    ctl.flyTo(start, FLY_MS, anchor);
    ctl.step(5000);
    ctl.step(5000 + FLY_MS + 1);
    expect(ctl.view.k).toBeCloseTo(start.k, 6);
    expect(ctl.view.x).toBeCloseTo(start.x, 3);
    expect(ctl.view.y).toBeCloseTo(start.y, 3);
  });

  it("cuts to the target when the visitor asks for reduced motion", () => {
    const { ctl } = make(true);
    ctl.flyTo(cam.view, FLY_MS, anchor);
    expect(ctl.view).toEqual(cam.view);
    expect(ctl.step(0)).toBe(false);
  });

  it("takes the view from the user who grabs the map in flight", () => {
    const { ctl } = make();
    ctl.flyTo(cam.view, FLY_MS, anchor);
    ctl.step(0);
    ctl.step(FLY_MS / 2);
    const mid = { ...ctl.view };
    ctl.pointerDown({ x: 10, y: 10, id: 1, button: 0, shift: false, alt: false, ctrl: false });
    expect(ctl.step(FLY_MS)).toBe(false);
    expect(ctl.view).toEqual(mid);
  });
});
