// What the pointer can land on in the scene map: a node tile, a leaf (its bar or its block of tiles),
// a spine or core switch, a cable pair or cable, an island frame or the core box. The targets keep the
// shape of the old map's `HoverTarget` where they overlap (`node`, `leaf`, `group`) so the card and
// the page's job hover keep working; `switch` and `pair` are new. Pure: no canvas.

import { linkPieces, linkSpan, type Route } from "@/lib/fabricSceneLink";
import type { Hit } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";
import { CABLE_LEAF_SPINE } from "@/lib/fabricSceneModel";
import { rootGroup, type SceneGeo } from "@/lib/fabricSceneGeo";
import { queryCablesCrossing } from "@/lib/fabricSceneGrid";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { T_B, T_C, T_UPPER_B, T_UPPER_C } from "@/lib/fabricSceneLod";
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

/** How near, in css px, the pointer must be to a thin switch bar. */
export const SLOP_PX = 4;
/** A cable or bundle is caught from this close, and let go only this far (css px). */
export const LINK_CATCH_PX = 5;
export const LINK_RELEASE_PX = 10;
/** Among crossing links the held one wins unless another is this much nearer (css px). */
export const LINK_SWITCH_PX = 4;
/** A held tile or switch keeps the pointer this far past its edge (css px). */
const STICK_PX = 3;
/** With more switch pairs than this, a single one is not aimed at while the pairs are thin. */
const MANY_PAIRS = 500;

/** A rectangle in css px of the stage. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HitOptions {
  /** The target the pointer is already on: it keeps the pointer until another is clearly nearer. */
  keep?: SceneTarget | null;
  /** A hover, not a click: far out it does not pick one wire among thousands. */
  hover?: boolean;
}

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

/** Squared distance from a point to a link: the nearest of its pieces. */
export function curveDistance2(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  route: Route | null = null,
): number {
  let best = Infinity;
  for (const [ax, ay, bx, by, cx, cy, dx, dy] of linkPieces(x1, y1, x2, y2, route)) {
    let lx = ax;
    let ly = ay;
    for (let s = 1; s <= 16; s++) {
      const t = s / 16;
      const u = 1 - t;
      const a = u * u * u;
      const b = 3 * u * u * t;
      const c = 3 * u * t * t;
      const d = t * t * t;
      const x = a * ax + b * bx + c * cx + d * dx;
      const y = a * ay + b * by + c * cy + d * dy;
      best = Math.min(best, segment2(px, py, lx, ly, x, y));
      lx = x;
      ly = y;
    }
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
  { keep = null, hover = false }: HitOptions = {},
): SceneTarget | null {
  const { scene, layout, geo } = rig;
  const x = (px - view.x) / view.k;
  const y = (py - view.y) / view.k;
  const tol = SLOP_PX / view.k;

  // Switch bars first: they are thin, and a tile or frame under them must not steal the hover.
  const stick = STICK_PX / view.k;
  const reach = tol + stick;
  const swIds = geo.grids.switches.query(x - reach, y - reach, x + reach, y + reach, []);
  const minH = 2 / view.k;
  let bestSw = -1;
  let bestD = Infinity;
  const { sw } = layout;
  const held = keep?.kind === "switch" ? keep.sw : -1;
  for (const s of swIds) {
    const h = Math.max(sw.h[s], minH);
    const dx = Math.max(sw.x[s] - x, 0, x - (sw.x[s] + sw.w[s]));
    const cy = sw.y[s] + sw.h[s] / 2;
    const dy = Math.max(cy - h / 2 - y, 0, y - (cy + h / 2));
    const d = Math.max(0, Math.hypot(dx, dy) - (s === held ? stick : 0));
    if (d <= tol && d < bestD) {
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

  // The gutter around a held tile is still that tile.
  if (keep?.kind === "node" && tileWidth >= 6) {
    const n = geo.nodeOfHost[keep.node];
    if (n >= 0) {
      const t = tileRect(layout, n);
      const inX = x >= t.x - stick && x <= t.x + t.w + stick;
      if (inX && y >= t.y - stick && y <= t.y + t.h + stick) return keep;
    }
  }

  const thin = tileWidth < T_B || (tileWidth < T_C && scene.pairs.n > MANY_PAIRS);
  const cable = hover && thin ? null : hitPair(rig, view, x, y, tileWidth, keep);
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

/** The curve of a cable, or of the bundle of a pair of switches, in world units. */
function curveOf(rig: SceneRig, target: PairHit): [number, number, number, number, Route | null] {
  const c = target.cable !== undefined ? rig.layout.cables : rig.geo.pair;
  const i = target.cable ?? target.pair;
  const route = target.cable !== undefined ? rig.layout.cableRoute : rig.geo.pair.route;
  return [c.x1[i], c.y1[i], c.x2[i], c.y2[i], route[i]];
}

/** The nearest link, with the held one kept until it is let go or clearly beaten. */
function hitPair(
  rig: SceneRig,
  view: View,
  x: number,
  y: number,
  tileWidth: number,
  keep: SceneTarget | null,
): PairHit | null {
  const { scene, layout, geo } = rig;
  // Cables are drawn one by one from here; below, one curve per pair of switches.
  const single = tileWidth >= T_C;
  if (!single && tileWidth < T_B * 0.6) return null;
  const tol = LINK_CATCH_PX / view.k;
  // What is drawn as single cables here, and what as one curve per pair of switches.
  const lower = (pair: number) => scene.pairs.kind[pair] === CABLE_LEAF_SPINE;
  const asCable = (pair: number) => single && (lower(pair) || tileWidth >= T_UPPER_C);
  const asPair = (pair: number) =>
    lower(pair) ? !single : !asCable(pair) && tileWidth >= T_UPPER_B;
  const distance = (t: PairHit) => Math.sqrt(curveDistance2(x, y, ...curveOf(rig, t)));
  let best: PairHit | null = null;
  let bestD = Infinity;
  const consider = (t: PairHit) => {
    const d = distance(t);
    if (d <= tol && d < bestD) {
      bestD = d;
      best = t;
    }
  };
  if (single) {
    const box = [x - tol, y - tol, x + tol, y + tol] as const;
    for (const i of queryCablesCrossing(geo.grids.cables, layout, ...box, [])) {
      const pair = scene.cables.pair[i];
      if (asCable(pair)) consider({ kind: "pair", pair, cable: i });
    }
  }
  {
    const p = geo.pair;
    for (let i = 0; i < scene.pairs.n; i++) {
      if (!asPair(i)) continue;
      const [left, right] = linkSpan(p.x1[i], p.x2[i], p.route[i]);
      const lo = left - tol;
      const hi = right + tol;
      if (x < lo || x > hi || y < p.y2[i] - tol || y > p.y1[i] + tol) continue;
      consider({ kind: "pair", pair: i });
    }
  }
  // The held link counts only while it is what is drawn here (a cable near in, a bundle far out).
  const drawn = (t: PairHit) => (t.cable !== undefined ? asCable(t.pair) : asPair(t.pair));
  if (keep?.kind === "pair" && drawn(keep)) {
    const d = distance(keep);
    const beaten = bestD <= d - LINK_SWITCH_PX / view.k;
    if (d <= LINK_RELEASE_PX / view.k && !beaten) return keep;
  }
  return best;
}

/** The point of a curve nearest to a point, in world units. */
function nearestOnCurve(
  px: number,
  py: number,
  [x1, y1, x2, y2, route]: [number, number, number, number, Route | null],
): [number, number] {
  let best: [number, number] = [x1, y1];
  let bestD = Infinity;
  for (const [ax, ay, bx, by, cx, cy, dx, dy] of linkPieces(x1, y1, x2, y2, route)) {
    for (let s = 0; s <= 64; s++) {
      const t = s / 64;
      const u = 1 - t;
      const x = u * u * u * ax + 3 * u * u * t * bx + 3 * u * t * t * cx + t * t * t * dx;
      const y = u * u * u * ay + 3 * u * u * t * by + 3 * u * t * t * cy + t * t * t * dy;
      const d = (x - px) * (x - px) + (y - py) * (y - py);
      if (d < bestD) {
        bestD = d;
        best = [x, y];
      }
    }
  }
  return best;
}

/**
 * Where a target is on the stage, for what is placed beside it: its tile, bar or block, or for a
 * link the point of it nearest to the pointer (`px`, `py`).
 */
export function targetBox(
  rig: SceneRig,
  view: View,
  target: SceneTarget,
  px: number,
  py: number,
): Box {
  const { layout, geo, scene } = rig;
  const at = (x0: number, y0: number, x1: number, y1: number): Box => ({
    x: x0 * view.k + view.x,
    y: y0 * view.k + view.y,
    w: (x1 - x0) * view.k,
    h: (y1 - y0) * view.k,
  });
  const point: Box = { x: px, y: py, w: 0, h: 0 };
  switch (target.kind) {
    case "node": {
      const n = geo.nodeOfHost[target.node];
      if (n < 0) return point;
      const t = tileRect(layout, n);
      return at(t.x, t.y, t.x + t.w, t.y + t.h);
    }
    case "switch": {
      const { sw } = layout;
      const s = target.sw;
      return at(sw.x[s], sw.y[s], sw.x[s] + sw.w[s], sw.y[s] + sw.h[s]);
    }
    case "pair": {
      const world = nearestOnCurve(
        (px - view.x) / view.k,
        (py - view.y) / view.k,
        curveOf(rig, target),
      );
      return at(...world, ...world);
    }
    case "leaf": {
      const l = geo.leafOfGroup[target.group];
      if (l < 0) return point;
      const b = geo.leafBox[l];
      return at(b.x0, b.y0, b.x1, b.y1);
    }
    default: {
      const island = geo.islandOfGroup[target.group];
      if (island >= 0) {
        const r = geo.islandRect[island];
        return at(r.x0, r.y0, r.x1, r.y1);
      }
      const core = target.group === rootGroup(scene) ? layout.coreBoxes : [];
      if (core.length === 0) return point;
      return at(
        Math.min(...core.map((c) => c.x)),
        Math.min(...core.map((c) => c.y)),
        Math.max(...core.map((c) => c.x + c.w)),
        Math.max(...core.map((c) => c.y + c.h)),
      );
    }
  }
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
