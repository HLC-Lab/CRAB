// Which map draws a fabric, and the zoom path of the new one. The scene map takes the trees (and a
// flat cluster, which is a tree of one level) whose tiers it can lay out; a dragonfly, a torus and
// any unknown kind keep the old map, and so does a tree deeper than core, islands and leaves. Until
// the overlays of Jobs and Traffic are drawn on the scene map (plan 162 step Q6), those two modes
// use the old map too. Pure: no Vue, no canvas.

import type { Fabric } from "@/api/types";
import type { FabricMode } from "@/lib/fabricFacets";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { LayoutInput } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";
import { groupLabel } from "@/lib/fabricNames";
import { buildGeo, type SceneGeo } from "@/lib/fabricSceneGeo";
import { layoutFor, type SceneLayout } from "@/lib/fabricSceneLayout";
import { buildScene, type Scene } from "@/lib/fabricSceneModel";
import { FIT_TILE_PX } from "@/lib/fabricSceneController";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import { DEFAULT_MARGIN, TOOLS_INSET, fitView } from "@/lib/fabricMapView";
import { TILE_W } from "@/lib/fabricSceneLayout";

export interface SceneBundle {
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
}

/** The scene, its layout and geometry for a fabric, or null when the old map keeps drawing it. */
export function buildSceneBundle(input: LayoutInput): SceneBundle | null {
  const kind = input.hint;
  if (kind === undefined) return null;
  const strategy = layoutFor(kind);
  if (strategy === null) return null;
  const scene = buildScene({ layout_hint: kind } as Fabric, input.index);
  if (!scene.supported) return null;
  const layout = strategy(scene);
  return { scene, layout, geo: buildGeo(scene, layout, input.index) };
}

/** Whether the scene map draws this fabric in this mode (Jobs and Traffic wait for step Q6). */
export function useSceneMap(bundle: SceneBundle | null, mode: FabricMode): boolean {
  return bundle !== null && mode === "state";
}

/** The groups the view is zoomed into, outermost first: an island, then the leaf under the centre. */
export function sceneZoomPath(
  index: FabricIndex,
  bundle: SceneBundle,
  view: View,
  width: number,
  height: number,
): ZoomCrumb[] {
  if (width <= 0 || height <= 0) return [];
  const { scene, layout, geo } = bundle;
  const b = layout.bounds;
  const fit = fitView(
    { w: Math.max(1, b.x1 - b.x0), h: Math.max(1, b.y1 - b.y0) },
    width,
    height,
    DEFAULT_MARGIN,
    FIT_TILE_PX / TILE_W,
    Math.max(TOOLS_INSET, DEFAULT_MARGIN),
  ).k;
  if (view.k < 1.8 * fit) return [];
  const cx = (width / 2 - view.x) / view.k;
  const cy = (height / 2 - view.y) / view.k;
  const fills = (r: { x0: number; y0: number; x1: number; y1: number }) =>
    Math.max(((r.x1 - r.x0) * view.k) / width, ((r.y1 - r.y0) * view.k) / height) >= 0.25;
  const holds = (r: { x0: number; y0: number; x1: number; y1: number }) =>
    cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1;
  const path: ZoomCrumb[] = [];
  const push = (group: number) => {
    const label = groupLabel(index, group, null);
    if (label !== "") path.push({ group, label });
  };
  const island = scene.islands.find((i) => holds(geo.islandRect[i.index]));
  if (island === undefined) return path;
  if (fills(geo.islandRect[island.index]) && !island.short) push(island.group);
  const leaf = island.leaves.map((l) => scene.leaves[l]).find((l) => holds(geo.leafBox[l.index]));
  if (leaf !== undefined && fills(geo.leafBox[leaf.index])) push(leaf.group);
  return path;
}
