/**
 * The zoom path in the page header: which groups the map is zoomed into, outermost first, named as
 * the rest of the page names them ("cell 7", "leaf 7.4"). Real fixtures; expected values are
 * literals. The views are the ones the map itself builds (`fitView`, `fitRect`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitRect, fitView } from "@/lib/fabricMapView";
import { zoomPath } from "@/lib/fabricZoomPath";

function build(name: string) {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { index, layout, hint: fabric.layout_hint ?? null };
}

const W = 1200;
const H = 800;

describe("zoomPath", () => {
  const { index, layout, hint } = build("cells23");
  const at = (id: string) => index.groupIndexOf.get(id)!;
  const names = (path: { group: number; label: string }[]) => path.map((p) => p.label);

  it("is empty in the fit view", () => {
    const view = fitView(layout.world, W, H);
    expect(zoomPath(index, layout, hint, view, W, H)).toEqual([]);
  });

  it("names the cell the map is zoomed into", () => {
    const cell = layout.groups[at("cell007")];
    const view = fitRect(cell, W, H, 40, 40);
    const path = zoomPath(index, layout, hint, view, W, H);
    expect(names(path)).toEqual(["cell 7"]);
    expect(path[0].group).toBe(at("cell007"));
  });

  it("adds the leaf when the map is zoomed into one, outermost first", () => {
    const leaf = layout.groups[index.groups[at("cell007")].children[3]];
    const view = fitRect(leaf, W, H, 40, 40);
    expect(names(zoomPath(index, layout, hint, view, W, H))).toEqual(["cell 7", "leaf 7.4"]);
  });

  it("drops the crumbs again when the view zooms back out to a part of a cell", () => {
    const cell = layout.groups[at("cell007")];
    const view = fitRect(cell, W, H, 40, 40);
    const wide = { k: view.k / 4, x: view.x * 0.25 + W * 0.375, y: view.y * 0.25 + H * 0.375 };
    expect(zoomPath(index, layout, hint, wide, W, H)).toEqual([]);
  });
});

describe("zoomPath on other fabrics", () => {
  it("names a dragonfly group a group", () => {
    const { index, layout, hint } = build("dfly");
    const group = index.groups.findIndex((g) => g.level === 1);
    const view = fitRect(layout.groups[group], W, H, 40, 40);
    const path = zoomPath(index, layout, hint, view, W, H);
    expect(path[0].label).toMatch(/^group \d+$/);
  });

  it("is empty on a torus and on a flat lab, which have no groups to zoom into", () => {
    for (const name of ["torus", "lab4"]) {
      const { index, layout, hint } = build(name);
      const view = fitView(layout.world, W, H);
      expect(zoomPath(index, layout, hint, view, W, H)).toEqual([]);
    }
  });
});
