// Which map draws a fabric, and the zoom path of the new one. The scene map takes the trees (and a
// flat cluster, which is a tree of one level) whose tiers it can lay out, in every mode (its jobs,
// traffic and forecast overlays are drawn in the same canvas); a dragonfly, a torus and any unknown
// kind keep the old map, and so does a tree deeper than core, islands and leaves. Pure: no Vue, no
// canvas.

import type { Fabric } from "@/api/types";
import type { FabricMode } from "@/lib/fabricFacets";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { LayoutInput } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";
import { groupLabel } from "@/lib/fabricNames";
import { buildGeo, type SceneGeo } from "@/lib/fabricSceneGeo";
import { DEFAULT_ASPECT, layoutFor, type SceneLayout } from "@/lib/fabricSceneLayout";
import { buildScene, type Scene } from "@/lib/fabricSceneModel";
import type { ZoomCrumb } from "@/lib/fabricZoomPath";
import { DEFAULT_MARGIN, KEY_INSET, TOOLS_INSET, fitRect, fitView } from "@/lib/fabricMapView";
import { TILE_W } from "@/lib/fabricSceneLayout";

export interface SceneBundle {
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
  /** The stage shape the layout was made for. */
  aspect: number;
}

/** The scene, its layout and geometry for a fabric, or null when the old map keeps drawing it. */
export function buildSceneBundle(input: LayoutInput, aspect = DEFAULT_ASPECT): SceneBundle | null {
  const kind = input.hint;
  if (kind === undefined) return null;
  const strategy = layoutFor(kind);
  if (strategy === null) return null;
  const scene = buildScene({ layout_hint: kind } as Fabric, input.index);
  if (!scene.supported) return null;
  const layout = strategy(scene, aspect);
  return { scene, layout, geo: buildGeo(scene, layout, input.index), aspect };
}

/** The same scene laid out for a stage of another width over height. */
export function fitSceneBundle(
  input: LayoutInput,
  bundle: SceneBundle,
  aspect: number,
): SceneBundle {
  if (aspect === bundle.aspect) return bundle;
  const layout = layoutFor(bundle.scene.kind)!(bundle.scene, aspect);
  const geo = buildGeo(bundle.scene, layout, input.index);
  return { scene: bundle.scene, layout, geo, aspect };
}

/** Whether the scene map draws this fabric in this mode (all modes use it when it can lay it out). */
export function useSceneMap(bundle: SceneBundle | null, mode: FabricMode): boolean {
  void mode;
  return bundle !== null;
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
    layout.metrics.fitTilePx / TILE_W,
    TOOLS_INSET + layout.metrics.headroom,
    KEY_INSET,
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
  const ir = geo.islandRect[island.index];
  if (fills(ir) && !island.short) push(island.group);
  const islandFit = fitRect(
    { x: ir.x0, y: ir.y0, w: Math.max(1, ir.x1 - ir.x0), h: Math.max(1, ir.y1 - ir.y0) },
    width,
    height,
    40,
    60 / TILE_W,
  ).k;
  const pastIsland = island.short || island.leaves.length <= 1 || view.k > 1.12 * islandFit;
  const leaf = island.leaves.map((l) => scene.leaves[l]).find((l) => holds(geo.leafBox[l.index]));
  if (leaf !== undefined && pastIsland && fills(geo.leafBox[leaf.index])) push(leaf.group);
  return path;
}
