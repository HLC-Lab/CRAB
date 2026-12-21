// What the pointer can land on in the scene map: a node tile, a leaf (its bar or its block of tiles),
// a spine or core switch, a cable pair or cable, an island frame or the core box. The targets keep the
// shape of the old map's `HoverTarget` where they overlap (`node`, `leaf`, `group`) so the card and
// the page's job hover keep working; `switch` and `pair` are new. Pure: no canvas.

import type { Hit } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";
import { rootGroup, type SceneGeo } from "@/lib/fabricSceneGeo";
import { queryCablesCrossing } from "@/lib/fabricSceneGrid";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { T_B } from "@/lib/fabricSceneLod";
import { TIER_LEAF, type Scene } from "@/lib/fabricSceneModel";

/** A hit on a spine or a core switch (a leaf's bar is a `leaf` hit). */
export interface SwitchHit {
  kind: "switch";
  sw: number;
}

/** A hit on the cables between two switches; `cable` is the single cable when one is drawn. */
export interface PairHit {
  kind: "pair";
  pair: number;
  cable?: number;
}

export type SceneTarget = Hit | SwitchHit | PairHit;

/** How near, in css px, the pointer must be to a cable or a thin switch bar. */
export const SLOP_PX = 4;

export interface SceneRig {
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
}

export function sameSceneTarget(a: SceneTarget | null, b: SceneTarget | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "node":
      return a.node === (b as typeof a).node;
    case "switch":
      return a.sw === (b as typeof a).sw;
    case "pair":
      return a.pair === (b as typeof a).pair && a.cable === (b as typeof a).cable;
    default:
      return a.group === (b as typeof a).group;
  }
}

/** A stable text for a target, to key the lit path. */
export function targetKey(target: SceneTarget | null): string {
  if (target === null) return "";
  switch (target.kind) {
    case "node":
      return `n${target.node}`;
    case "switch":
      return `s${target.sw}`;
    case "pair":
      return `p${target.pair}`;
    case "leaf":
      return `l${target.group}`;
    default:
      return `g${target.group}`;
  }
}

/** Squared distance from a point to a segment. */
function segment2(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  const ex = x1 + t * dx - px;
  const ey = y1 + t * dy - py;
  return ex * ex + ey * ey;
}

/** Squared distance from a point to the cubic curve with vertical tangents between two ends. */
export function curveDistance2(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const ym = (y1 + y2) / 2;
  let best = Infinity;
  let lx = x1;
  let ly = y1;
  for (let s = 1; s <= 16; s++) {
    const t = s / 16;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    const x = a * x1 + b * x1 + c * x2 + d * x2;
    const y = a * y1 + b * ym + c * ym + d * y2;
    best = Math.min(best, segment2(px, py, lx, ly, x, y));
    lx = x;
    ly = y;
  }
  return best;
}

/**
 * The target under a pixel of the stage, or null. `k` and the level decide what is hittable: a tile
 * from 6 px wide (smaller, the leaf block is the target), a switch bar always, a cable pair while the
 * pairs are drawn and a single cable once cables are.
 */
export function hitScene(
  rig: SceneRig,
  view: View,
  px: number,
  py: number,
  tileWidth = TILE_W * view.k,
): SceneTarget | null {
  const { scene, layout, geo } = rig;
  const x = (px - view.x) / view.k;
  const y = (py - view.y) / view.k;
  const tol = SLOP_PX / view.k;

  // Switch bars first: they are thin, and a tile or frame under them must not steal the hover.
  const swIds = geo.grids.switches.query(x - tol, y - tol, x + tol, y + tol, []);
  const minH = 2 / view.k;
  let bestSw = -1;
  let bestD = Infinity;
  const { sw } = layout;
  for (const s of swIds) {
    const h = Math.max(sw.h[s], minH);
    const dx = Math.max(sw.x[s] - x, 0, x - (sw.x[s] + sw.w[s]));
    const cy = sw.y[s] + sw.h[s] / 2;
    const dy = Math.max(cy - h / 2 - y, 0, y - (cy + h / 2));
    const d = dx * dx + dy * dy;
    if (d <= tol * tol && d < bestD) {
      bestD = d;
      bestSw = s;
    }
  }
  if (bestSw >= 0 && (tileWidth >= T_B * 0.3 || scene.switches.n <= 16)) {
    if (scene.switches.tier[bestSw] === TIER_LEAF) {
      const leaf = scene.leaves.find((l) => l.switchId === bestSw);
      if (leaf) return { kind: "leaf", group: leaf.group };
    }
    return { kind: "switch", sw: bestSw };
  }

  // A tile, once it is wide enough to aim at.
  if (tileWidth >= 6) {
    const hits = geo.grids.tiles.query(x, y, x, y, []);
    if (hits.length > 0) return { kind: "node", node: scene.nodes.host[hits[0]] };
  } else {
    for (const leaf of scene.leaves) {
      const b = geo.leafBlock[leaf.index];
      if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) {
        return { kind: "leaf", group: leaf.group };
      }
    }
  }

  const cable = hitPair(rig, view, x, y, tol, tileWidth);
  if (cable !== null) return cable;

  // Leaf block in the gutters between the tiles.
  for (const leaf of scene.leaves) {
    const b = geo.leafBlock[leaf.index];
    if (x >= b.x0 - 3 && x <= b.x1 + 1 && y >= b.y0 - 1 && y <= b.y1 + 1) {
      return { kind: "leaf", group: leaf.group };
    }
  }

  // Core box, then the island frames.
  const root = rootGroup(scene);
  for (const box of layout.coreBoxes) {
    if (root >= 0 && x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
      return { kind: "group", group: root };
    }
  }
  if (layout.frames.length > 0) {
    for (const f of layout.frames) {
      if (x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h) {
        return { kind: "group", group: scene.islands[f.island].group };
      }
    }
  }
  return null;
}

function hitPair(
  rig: SceneRig,
  view: View,
  x: number,
  y: number,
  tol: number,
  tileWidth: number,
): PairHit | null {
  const { scene, layout, geo } = rig;
  const tol2 = tol * tol;
  if (tileWidth >= 13) {
    // Cables are drawn one by one: the nearest one.
    const ids = queryCablesCrossing(
      geo.grids.cables,
      layout,
      x - tol,
      y - tol,
      x + tol,
      y + tol,
      [],
    );
    let best = -1;
    let bestD = Infinity;
    const c = layout.cables;
    for (const i of ids) {
      const d = curveDistance2(x, y, c.x1[i], c.y1[i], c.x2[i], c.y2[i]);
      if (d <= tol2 && d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best < 0 ? null : { kind: "pair", pair: scene.cables.pair[best], cable: best };
  }
  if (tileWidth < T_B * 0.6) return null;
  // Bundles: one curve per pair of switches.
  const p = geo.pair;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < scene.pairs.n; i++) {
    const lo = Math.min(p.x1[i], p.x2[i]) - tol;
    const hi = Math.max(p.x1[i], p.x2[i]) + tol;
    if (x < lo || x > hi || y < p.y2[i] - tol || y > p.y1[i] + tol) continue;
    const d = curveDistance2(x, y, p.x1[i], p.y1[i], p.x2[i], p.y2[i]);
    if (d <= tol2 && d < bestD) {
      bestD = d;
      best = i;
    }
  }
  void view;
  return best < 0 ? null : { kind: "pair", pair: best };
}

/** Host indices (into `FabricIndex.hosts`) of the nodes whose tiles meet a world rectangle. */
export function nodesInRect(
  rig: SceneRig,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number[] {
  const { grids } = rig.geo;
  const found = grids.tiles.query(
    Math.min(x0, x1),
    Math.min(y0, y1),
    Math.max(x0, x1),
    Math.max(y0, y1),
    [],
  );
  return found.map((n) => rig.scene.nodes.host[n]).sort((a, b) => a - b);
}

/** The rectangle of a scene node's tile, in world units. */
export function tileRect(layout: SceneLayout, sceneNode: number) {
  return { x: layout.nodes.x[sceneNode], y: layout.nodes.y[sceneNode], w: TILE_W, h: TILE_H };
}
