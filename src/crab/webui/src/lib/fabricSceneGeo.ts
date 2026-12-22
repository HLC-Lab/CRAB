// Derived geometry of a scene and its layout, built once: the box of each leaf's tiles, the island
// rectangles, the straight ends of each switch pair, the lanes of the node cables and the lookups
// between index groups, leaves and islands that the renderer, the hit test and the lit path share.
// Pure: no canvas.

import type { Route } from "@/lib/fabricSceneLink";
import type { FabricIndex } from "@/lib/fabricIndex";
import { TILE_H, TILE_W, type Rect, type SceneLayout } from "@/lib/fabricSceneLayout";
import { buildSceneGrids, type SceneGrids } from "@/lib/fabricSceneGrid";
import type { Scene } from "@/lib/fabricSceneModel";

/** An x-extent that is the cable lane of one column of a leaf's tiles. */
export interface Lanes {
  n: number;
  x: Float32Array;
  y1: Float32Array;
  y2: Float32Array;
  leaf: Int32Array;
}

export interface SceneGeo {
  /** The box of each leaf's tiles. */
  leafBlock: Rect[];
  /** The box of each leaf with its switch bar: what a zoom to the leaf frames. */
  leafBox: Rect[];
  /** The frame of each island, or the box of its content when no frame is drawn. */
  islandRect: Rect[];
  /** Each switch pair as a straight run: lower switch's top centre to upper switch's bottom centre. */
  pair: {
    x1: Float32Array;
    y1: Float32Array;
    x2: Float32Array;
    y2: Float32Array;
    route: (Route | null)[];
  };
  /** Index into the node cables of each node's cable, -1 when its leaf has no switch. */
  nodeCableOf: Int32Array;
  /** The node cables of leaf `l` are `[leafCable[l], leafCable[l + 1])`. */
  leafCable: Int32Array;
  lanes: Lanes;
  /** Index into `lanes` of each node's lane, -1 when it has none. */
  laneOf: Int32Array;
  /** Index into `scene.ribbons` of (island, core group): `island * coreGroups + group`, or -1. */
  ribbonAt: Int32Array;
  /** Scene node of each host (index into `FabricIndex.hosts`), or -1 when the scene places none. */
  nodeOfHost: Int32Array;
  /** Index into `scene.leaves` of an index group, or -1. */
  leafOfGroup: Int32Array;
  /** Index into `scene.islands` of an index group, or -1. */
  islandOfGroup: Int32Array;
  grids: SceneGrids;
}

function union(a: Rect, b: Rect): Rect {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

export function buildGeo(scene: Scene, layout: SceneLayout, index?: FabricIndex): SceneGeo {
  const idx = index ?? scene.index;
  const nL = scene.leaves.length;
  const nodeX = layout.nodes.x;
  const nodeY = layout.nodes.y;
  const sw = layout.sw;

  const leafBlock: Rect[] = [];
  const leafBox: Rect[] = [];
  for (const leaf of scene.leaves) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
      x0 = Math.min(x0, nodeX[n]);
      y0 = Math.min(y0, nodeY[n]);
      x1 = Math.max(x1, nodeX[n] + TILE_W);
      y1 = Math.max(y1, nodeY[n] + TILE_H);
    }
    if (!Number.isFinite(x0)) {
      x0 = y0 = 0;
      x1 = y1 = 1;
    }
    const block = { x0, y0, x1, y1 };
    leafBlock.push(block);
    const s = leaf.switchId;
    leafBox.push(
      s >= 0
        ? union(block, { x0: sw.x[s], y0: sw.y[s], x1: sw.x[s] + sw.w[s], y1: sw.y[s] + sw.h[s] })
        : block,
    );
  }

  const islandRect: Rect[] = scene.islands.map((island) => {
    const frame = layout.frames.find((f) => f.island === island.index);
    if (frame) return { x0: frame.x, y0: frame.y, x1: frame.x + frame.w, y1: frame.y + frame.h };
    let box: Rect | null = null;
    for (const li of island.leaves) box = box === null ? leafBox[li] : union(box, leafBox[li]);
    for (const s of island.spines) {
      if (s === undefined) continue;
      const r = { x0: sw.x[s], y0: sw.y[s], x1: sw.x[s] + sw.w[s], y1: sw.y[s] + sw.h[s] };
      box = box === null ? r : union(box, r);
    }
    return box ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  });

  const nP = scene.pairs.n;
  const pair = {
    x1: new Float32Array(nP),
    y1: new Float32Array(nP),
    x2: new Float32Array(nP),
    y2: new Float32Array(nP),
    route: new Array<Route | null>(nP).fill(null),
  };
  // A pair's upper end is the middle of its cables' ports there, so pairs do not pile on one point.
  const sum = Array.from({ length: nP }, () => ({ x2: 0, n: 0 }));
  for (let c = 0; c < scene.cables.n; c++) {
    const at = sum[scene.cables.pair[c]];
    at.x2 += layout.cables.x2[c];
    at.n += 1;
    pair.route[scene.cables.pair[c]] = layout.cableRoute[c];
  }
  for (let p = 0; p < nP; p++) {
    const a = scene.pairs.a[p];
    const b = scene.pairs.b[p];
    pair.x1[p] = sw.x[a] + sw.w[a] / 2;
    pair.y1[p] = sw.y[a];
    pair.x2[p] = sum[p].n > 0 ? sum[p].x2 / sum[p].n : sw.x[b] + sw.w[b] / 2;
    pair.y2[p] = sw.y[b] + sw.h[b];
  }

  const nodeCableOf = new Int32Array(scene.nodes.n).fill(-1);
  const leafCable = new Int32Array(nL + 1);
  const nc = scene.nodeCables;
  for (let k = 0; k < nc.n; k++) {
    const node = nc.node[k];
    nodeCableOf[node] = k;
    leafCable[scene.nodes.leaf[node] + 1] += 1;
  }
  for (let l = 0; l < nL; l++) leafCable[l + 1] += leafCable[l];

  // Lanes: one per (leaf, column) with a switch; it runs from the leaf bar to the last anchor.
  const laneKey = new Map<number, number>();
  const lx: number[] = [];
  const ly1: number[] = [];
  const ly2: number[] = [];
  const lleaf: number[] = [];
  const laneOf = new Int32Array(scene.nodes.n).fill(-1);
  const w = layout.nodeWires;
  for (let k = 0; k < nc.n; k++) {
    const node = nc.node[k];
    const leaf = scene.nodes.leaf[node];
    // A column of the grid as laid out: the nodes that share a lane x.
    const key = leaf * 1000003 + Math.round(w.gx[k] * 2);
    let q = laneKey.get(key);
    if (q === undefined) {
      q = lx.length;
      laneKey.set(key, q);
      lx.push(w.gx[k]);
      ly1.push(w.sy[k]);
      ly2.push(w.ty[k]);
      lleaf.push(leaf);
    } else {
      ly2[q] = Math.max(ly2[q], w.ty[k]);
    }
    laneOf[node] = q;
  }
  const lanes: Lanes = {
    n: lx.length,
    x: Float32Array.from(lx),
    y1: Float32Array.from(ly1),
    y2: Float32Array.from(ly2),
    leaf: Int32Array.from(lleaf),
  };

  const groups = Math.max(1, scene.coreGroups);
  const ribbonAt = new Int32Array(Math.max(1, scene.islands.length) * groups).fill(-1);
  for (let r = 0; r < scene.ribbons.n; r++)
    ribbonAt[scene.ribbons.island[r] * groups + scene.ribbons.group[r]] = r;

  const nodeOfHost = new Int32Array(idx.hosts.length).fill(-1);
  for (let n = 0; n < scene.nodes.n; n++) nodeOfHost[scene.nodes.host[n]] = n;
  const leafOfGroup = new Int32Array(idx.groups.length).fill(-1);
  for (const leaf of scene.leaves) leafOfGroup[leaf.group] = leaf.index;
  const islandOfGroup = new Int32Array(idx.groups.length).fill(-1);
  for (const island of scene.islands) islandOfGroup[island.group] = island.index;

  return {
    leafBlock,
    leafBox,
    islandRect,
    pair,
    nodeCableOf,
    leafCable,
    lanes,
    laneOf,
    ribbonAt,
    nodeOfHost,
    leafOfGroup,
    islandOfGroup,
    grids: buildSceneGrids(layout),
  };
}

/** The rectangle a zoom to an index group frames, or null when the scene does not place it. */
export function groupRect(
  scene: Scene,
  layout: SceneLayout,
  geo: SceneGeo,
  group: number,
): Rect | null {
  const leaf = geo.leafOfGroup[group];
  if (leaf >= 0) return geo.leafBox[leaf];
  const island = geo.islandOfGroup[group];
  if (island >= 0) return geo.islandRect[island];
  if (scene.hasCore && scene.index.roots.length === 1 && scene.index.roots[0] === group)
    return layout.bounds;
  return null;
}

/** The group the root core box stands for, or -1 when the map has no core band. */
export function rootGroup(scene: Scene): number {
  return scene.hasCore && scene.index.roots.length === 1 ? scene.index.roots[0] : -1;
}
