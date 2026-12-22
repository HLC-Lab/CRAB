// Overlays of the scene map: the jobs and forecast marks, and traffic load mapped onto the scene's
// own cables, pairs and ribbons. The page still builds the job overlay and the cable load against
// the old layout (`Overlay`, `CableLoad`); this module translates them to the scene's port-level
// wiring and draws the marks in css pixels over the picture. Pure: no Vue, no canvas.

import type { CableLoad, FabColors, Overlay } from "@/lib/fabricDrawColors";
import type { FabricLayout } from "@/lib/fabricLayout";
import type { View } from "@/lib/fabricMapView";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { CABLE_SPINE_CORE, TIER_CORE, TIER_LEAF, type Scene } from "@/lib/fabricSceneModel";

/** Load per scene cable, pair and ribbon (0..1, dashed = no data), all indexed like the scene's arrays. */
export interface SceneTraffic {
  cableValue: Float32Array;
  cableDashed: Uint8Array;
  pairValue: Float32Array;
  pairDashed: Uint8Array;
  ribbonValue: Float32Array;
  ribbonDashed: Uint8Array;
  /** Per scene node: the load of its own cable, from measured traffic (absent otherwise). */
  nodeValue: Float32Array | null;
  nodeKnown: Uint8Array | null;
  /** Index into the old layout's cables for a scene pair / cable, -1 when the layout has none. */
  oldCableOfPair: Int32Array;
  oldCableOfCable: Int32Array;
}

/** The colour of a loaded link: the same steps the key shows. */
export function loadColor(colors: FabColors, value: number): string {
  const last = colors.ramp.length - 1;
  return colors.ramp[Math.max(0, Math.min(last, Math.floor(value * (last + 1))))];
}

/** The group id a switch stands for: its leaf, its island, or the core's root group. */
function groupOfSwitch(scene: Scene, sw: number): string | null {
  const tier = scene.switches.tier[sw];
  if (tier === TIER_LEAF) {
    const leaf = scene.leaves.find((l) => l.switchId === sw);
    return leaf ? scene.index.groups[leaf.group].id : null;
  }
  if (tier !== TIER_CORE) {
    const island = scene.switches.island[sw];
    return island >= 0 ? scene.index.groups[scene.islands[island].group].id : null;
  }
  // A core switch stands for the root group of the fabric.
  const roots = scene.index.roots;
  return roots.length === 1 ? scene.index.groups[roots[0]].id : null;
}

interface OldCableMap {
  /** `${from}\u0000${to}` -> old layout cable index. */
  byPair: Map<string, number[]>;
  /** Scene pair -> old cable index (first matching, -1 none). */
  pair: Int32Array;
  /** Scene cable -> old cable index. */
  cable: Int32Array;
}

const oldMaps = new WeakMap<Scene, WeakMap<FabricLayout, OldCableMap>>();

function keyOf(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

function oldCableMap(scene: Scene, layout: FabricLayout): OldCableMap {
  let byScene = oldMaps.get(scene);
  if (byScene === undefined) {
    byScene = new WeakMap();
    oldMaps.set(scene, byScene);
  }
  const cached = byScene.get(layout);
  if (cached !== undefined) return cached;
  const byPair = new Map<string, number[]>();
  layout.cables.forEach((c, i) => {
    const key = keyOf(c.from, c.to);
    const list = byPair.get(key);
    if (list) list.push(i);
    else byPair.set(key, [i]);
  });
  const cable = new Int32Array(scene.cables.n).fill(-1);
  for (let c = 0; c < scene.cables.n; c++) {
    const from = groupOfSwitch(scene, scene.cables.a[c]);
    const to = groupOfSwitch(scene, scene.cables.b[c]);
    if (from === null || to === null) continue;
    const found = byPair.get(keyOf(from, to)) ?? byPair.get(keyOf(to, from));
    if (found && found.length > 0) cable[c] = found[0];
  }
  const pair = new Int32Array(scene.pairs.n).fill(-1);
  for (let p = 0; p < scene.pairs.n; p++) {
    const from = groupOfSwitch(scene, scene.pairs.a[p]);
    const to = groupOfSwitch(scene, scene.pairs.b[p]);
    if (from === null || to === null) continue;
    const found = byPair.get(keyOf(from, to)) ?? byPair.get(keyOf(to, from));
    if (found && found.length > 0) pair[p] = found[0];
  }
  const made = { byPair, pair, cable };
  byScene.set(layout, made);
  return made;
}

/** Old layout cable index a scene target maps to, or -1 when traffic has no row for it. */
export function sceneOldCableIndex(
  scene: Scene,
  layout: FabricLayout,
  target: SceneTarget,
): number {
  if (target.kind !== "pair") return -1;
  const map = oldCableMap(scene, layout);
  if (target.cable !== undefined && target.cable >= 0 && target.cable < map.cable.length) {
    const at = map.cable[target.cable];
    if (at >= 0) return at;
  }
  return target.pair >= 0 && target.pair < map.pair.length ? map.pair[target.pair] : -1;
}

/** Translate the old layout's cable load to the scene's cables, pairs and ribbons. */
export function buildSceneTraffic(
  scene: Scene,
  layout: FabricLayout,
  load: CableLoad,
): SceneTraffic {
  const map = oldCableMap(scene, layout);
  const cableValue = new Float32Array(scene.cables.n);
  const cableDashed = new Uint8Array(scene.cables.n).fill(1);
  for (let c = 0; c < scene.cables.n; c++) {
    const at = map.cable[c];
    if (at < 0) continue;
    cableValue[c] = load.value[at] ?? 0;
    cableDashed[c] = load.dashed[at] ? 1 : 0;
  }
  const pairValue = new Float32Array(scene.pairs.n);
  const pairDashed = new Uint8Array(scene.pairs.n).fill(1);
  for (let p = 0; p < scene.pairs.n; p++) {
    let best = 0;
    let known = false;
    for (let c = 0; c < scene.cables.n; c++) {
      if (scene.cables.pair[c] !== p) continue;
      if (cableDashed[c] === 0) {
        known = true;
        best = Math.max(best, cableValue[c]);
      }
    }
    pairValue[p] = best;
    pairDashed[p] = known ? 0 : 1;
  }
  const ribbonValue = new Float32Array(scene.ribbons.n);
  const ribbonDashed = new Uint8Array(scene.ribbons.n).fill(1);
  for (let c = 0; c < scene.cables.n; c++) {
    const g = scene.cables.group[c];
    const isl = scene.cables.island[c];
    if (g < 0 || scene.cables.kind[c] !== CABLE_SPINE_CORE) continue;
    const groups = Math.max(1, scene.coreGroups);
    const r = isl * groups + g;
    if (r < 0 || r >= scene.ribbons.n) continue;
    if (cableDashed[c] === 0) {
      ribbonDashed[r] = 0;
      ribbonValue[r] = Math.max(ribbonValue[r], cableValue[c]);
    }
  }
  // Ribbons whose island has no spine-to-core cables (short islands) still follow their pair loads.
  for (let r = 0; r < scene.ribbons.n; r++) {
    if (ribbonDashed[r] === 0) continue;
    const isl = scene.ribbons.island[r];
    const g = scene.ribbons.group[r];
    for (let c = 0; c < scene.cables.n; c++) {
      if (scene.cables.island[c] !== isl || scene.cables.group[c] !== g) continue;
      if (cableDashed[c] === 0) {
        ribbonDashed[r] = 0;
        ribbonValue[r] = Math.max(ribbonValue[r], cableValue[c]);
      }
    }
  }
  let nodeValue: Float32Array | null = null;
  let nodeKnown: Uint8Array | null = null;
  if (load.node != null) {
    nodeValue = new Float32Array(scene.nodes.n);
    nodeKnown = new Uint8Array(scene.nodes.n);
    for (let n = 0; n < scene.nodes.n; n++) {
      const host = scene.nodes.host[n];
      if (host < 0 || host >= load.node.length) continue;
      nodeValue[n] = load.node[host] ?? 0;
      nodeKnown[n] = load.nodeKnown ? (load.nodeKnown[host] ?? 0) : 1;
    }
  }
  return {
    cableValue,
    cableDashed,
    pairValue,
    pairDashed,
    ribbonValue,
    ribbonDashed,
    nodeValue,
    nodeKnown,
    oldCableOfPair: map.pair,
    oldCableOfCable: map.cable,
  };
}

/** The colour of a job colour id. */
export function jobColor(colors: FabColors, overlay: Overlay, id: number): string {
  return overlay.palette?.[id] || colors.jobs[id] || colors.jobs[colors.jobs.length - 1];
}

/** Scene node mask of the host nodes passed in `nodes`, or null when there are none. */
export function sceneNodeMask(
  scene: Scene,
  geo: SceneGeo,
  nodes: ArrayLike<number> | null,
): Uint8Array | null {
  if (nodes === null || nodes.length === 0) return null;
  const mask = new Uint8Array(scene.nodes.n);
  let any = false;
  for (let i = 0; i < nodes.length; i++) {
    const host = nodes[i];
    const n = host >= 0 && host < geo.nodeOfHost.length ? geo.nodeOfHost[host] : -1;
    if (n < 0) continue;
    mask[n] = 1;
    any = true;
  }
  return any ? mask : null;
}

export interface MarksFrame {
  ctx: CanvasRenderingContext2D;
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
  view: View;
  colors: FabColors;
  overlay: Overlay;
  /** 1 on the highlighted job's scene nodes. */
  jobLit: Uint8Array | null;
  /** The scene nodes in view (scene node indices), and whether individual tiles are drawn. */
  tileIds: number[];
  tileCount: number;
  tileVisible: boolean;
}

/**
 * Own-job outlines, CRAB marks, planned nodes (dashed), forecast boxes (dashed, bolder), and the
 * hovered job's ring. Drawn in css px over the picture (the context's transform is dpr).
 */
export function drawSceneJobMarks(ctx: CanvasRenderingContext2D, f: MarksFrame): void {
  const { scene, layout, geo, view, colors, overlay, jobLit } = f;
  const k = view.k;
  const sx = (x: number) => x * k + view.x;
  const sy = (y: number) => y * k + view.y;
  const tx = (x: number) => sx(layout.nodes.x[x]);
  const ty = (y: number) => sy(layout.nodes.y[y]);
  const tw = TILE_W * k;
  const th = TILE_H * k;
  const visibleNodes: number[] = f.tileVisible ? f.tileIds.slice(0, f.tileCount) : [];
  const planned: number[] = [];
  const ahead: number[] = [];
  const own: number[] = [];
  const hot: number[] = [];
  const crab: number[] = [];
  if (f.tileVisible) {
    for (const n of visibleNodes) {
      const host = scene.nodes.host[n];
      if (overlay.expected && overlay.expected[host] === 1) planned.push(n);
      if (overlay.forecast && overlay.forecast[host] === 1) ahead.push(n);
      if (overlay.outline && overlay.outline[host] === 1) own.push(n);
      if (overlay.crab && overlay.crab[host] === 1) crab.push(n);
      if (jobLit !== null && jobLit[n] === 1) hot.push(n);
    }
  } else {
    // Far out: mark the leaf blocks that hold any of these nodes.
    const leafLit = jobLit !== null ? new Uint8Array(scene.leaves.length) : null;
    if (jobLit !== null) {
      for (let n = 0; n < scene.nodes.n; n++)
        if (jobLit[n] === 1) leafLit![scene.nodes.leaf[n]] = 1;
    }
    for (const leaf of scene.leaves) {
      const g = leaf.group;
      const b = geo.leafBlock[leaf.index];
      if (overlay.leafExpected && overlay.leafExpected[g] === 1) planned.push(-leaf.index - 1);
      if (overlay.leafForecast && overlay.leafForecast[g] === 1) ahead.push(-leaf.index - 1);
      if (overlay.leafMine && overlay.leafMine[g] === 1) own.push(-leaf.index - 1);
      if (overlay.leafCrab && overlay.leafCrab[g] === 1) crab.push(-leaf.index - 1);
      if (leafLit !== null && leafLit[leaf.index] === 1) hot.push(-leaf.index - 1);
      void b;
    }
  }

  const rectOf = (ref: number): { x: number; y: number; w: number; h: number } => {
    if (ref >= 0) return { x: tx(ref), y: ty(ref), w: tw, h: th };
    const b = geo.leafBlock[-ref - 1];
    return { x: sx(b.x0), y: sy(b.y0), w: (b.x1 - b.x0) * k, h: (b.y1 - b.y0) * k };
  };
  const strokeRects = (
    refs: number[],
    color: string,
    width: number,
    padPx: number,
    dash: number[],
  ) => {
    if (refs.length === 0) return;
    ctx.beginPath();
    for (const ref of refs) {
      const r = rectOf(ref);
      const px = padPx;
      ctx.rect(r.x - px, r.y - px, Math.max(1, r.w + 2 * px), Math.max(1, r.h + 2 * px));
    }
    if (dash.length > 0) ctx.setLineDash(dash);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
    if (dash.length > 0) ctx.setLineDash([]);
  };
  ctx.globalAlpha = 1;
  strokeRects(planned, colors.text2, 1.25, 1.5, [3, 2]);
  strokeRects(ahead, colors.text, 2, 2.5, [5, 3]);
  strokeRects(own, colors.mine, 1.5, 1, []);
  strokeRects(hot, colors.hover, 1.75, 2, []);
  // CRAB jobs: a small filled corner notch, so they read apart from other jobs.
  if (crab.length > 0) {
    ctx.fillStyle = colors.ink;
    ctx.globalAlpha = 0.9;
    for (const ref of crab) {
      const r = rectOf(ref);
      const s = Math.max(2, Math.min(6, Math.min(r.w, r.h) * 0.32));
      ctx.beginPath();
      ctx.moveTo(r.x + r.w - s, r.y);
      ctx.lineTo(r.x + r.w, r.y);
      ctx.lineTo(r.x + r.w, r.y + s);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/** The extra rows of a scene target in Jobs mode (forecast boxes say what they are). */
export function sceneJobCardRows(
  overlay: Overlay | null,
  target: SceneTarget,
): { label: string; value: string }[] {
  if (overlay === null) return [];
  if (target.kind !== "node" && target.kind !== "leaf" && target.kind !== "group") return [];
  if (target.kind === "node") {
    return overlay.forecast?.[target.node] === 1
      ? [{ label: "forecast", value: "a job of this shape would land here" }]
      : [];
  }
  return [];
}
