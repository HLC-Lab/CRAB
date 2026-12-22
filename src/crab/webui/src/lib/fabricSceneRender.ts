// The Canvas 2D renderer of the scene map: one world, every zoom. The level of detail follows the
// width of one tile on screen and crossfades (`fabricSceneLod.ts`); batches are one path per style;
// the grids cull what is off screen (a cable that crosses the view with both ends off it is drawn);
// nothing is drawn smaller than about a css pixel. Colours come from the page's tokens
// (`FabColors`). `drawScene` is the picture that does not follow the pointer (and so can be kept as
// a bitmap); `drawTop` is the hover outline, the link label and the drag box.
//
// Seam for the later steps: `input.overlays` is a list of callbacks drawn after the map in css px
// with the camera, the scene and the layout (jobs, traffic and the forecast hang there).

import { linkPieces, linkSpan, type Route } from "@/lib/fabricSceneLink";
import { mixColor, parseColor, type Rgba } from "@/lib/gl/color";
import { SWITCH_BODY, type FabColors, type Overlay } from "@/lib/fabricDrawColors";
import { glyphPath, isFault } from "@/lib/fabricDrawNodes";
import { drawCards } from "@/lib/fabricSceneCards";
import { BUCKET_COUNT, UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { View } from "@/lib/fabricMapView";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import { queryCablesCrossing } from "@/lib/fabricSceneGrid";
import type { SceneLit } from "@/lib/fabricSceneFocus";
import { drawLabels } from "@/lib/fabricSceneLabels";
import { drawInteriorText, drawInteriors } from "@/lib/fabricSceneNodeDraw";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";
import {
  drawSceneJobMarks,
  jobColor,
  loadColor,
  type SceneTraffic,
} from "@/lib/fabricSceneOverlays";
import {
  TILE_H,
  TILE_W,
  barSpan,
  type SceneBlockBox,
  type SceneLayout,
} from "@/lib/fabricSceneLayout";
import {
  lodWeights,
  pairStroke,
  ribbonStroke,
  levelOf,
  type Level,
  type InternalsMode,
  type LodWeights,
} from "@/lib/fabricSceneLod";
import { CABLE_LEAF_SPINE, type Scene } from "@/lib/fabricSceneModel";
import type { NodeSelection } from "@/lib/selection";

/** Behind a lit path the rest of the map is eased back to this alpha. */
export const DIM_ALPHA = 0.6;

export interface OverlayFrame {
  scene: Scene;
  layout: SceneLayout;
  view: View;
  width: number;
  height: number;
  dpr: number;
  colors: FabColors;
}

/** A later step's drawing, called in css px after the map. */
export type SceneOverlay = (ctx: CanvasRenderingContext2D, frame: OverlayFrame) => void;

export interface SceneDrawInput {
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
  colors: FabColors;
  /** The states as drawn (nodes the facets hide already turned into "no state"). */
  states: AppliedStates | null;
  selection: NodeSelection | null;
  /** The lit path and its colour; the rest of the map is dimmed. */
  lit: SceneLit | null;
  litColor: string;
  /** The node interiors per kind, drawn in the tiles when one node nearly fills the stage. */
  interiors?: NodeInteriors | null;
  /** The "Internals" switch: `on` shows them from 220 px tiles. */
  internals?: InternalsMode;
  /** The part of a node's interior under the pointer (`gpu0`...), outlined. */
  hoverPart?: { node: number; id: string } | null;
  /** Jobs and forecast overlay, indexed by host (the page's own overlay). */
  overlay?: Overlay | null;
  /** 1 on the scene nodes of the highlighted job (rail or map hover). */
  jobLit?: Uint8Array | null;
  /** Traffic load on the scene's cables, pairs, ribbons and node wires. */
  traffic?: SceneTraffic | null;
  overlays?: SceneOverlay[];
}

export interface DrawStats {
  level: Level;
  tileWidth: number;
  tiles: number;
  cables: number;
  switches: number;
}

/** What the selection looks like on each leaf and island: 0 none, 1 some, 2 all. */
const selMemo = new WeakMap<
  SceneGeo,
  { selection: NodeSelection; version: number; leaf: Uint8Array; island: Uint8Array }
>();

export function selectionStates(
  scene: Scene,
  geo: SceneGeo,
  selection: NodeSelection | null,
): { leaf: Uint8Array; island: Uint8Array } | null {
  if (selection === null || selection.count() === 0) return null;
  const memo = selMemo.get(geo);
  if (memo && memo.selection === selection && memo.version === selection.version) return memo;
  const code = (s: string) => (s === "all" ? 2 : s === "partial" ? 1 : 0);
  const leaf = new Uint8Array(scene.leaves.length);
  const island = new Uint8Array(scene.islands.length);
  const groups = scene.index.groups;
  for (const l of scene.leaves) leaf[l.index] = code(selection.groupState(groups[l.group].ranges));
  for (const i of scene.islands)
    island[i.index] = code(selection.groupState(groups[i.group].ranges));
  const made = { selection, version: selection.version, leaf, island };
  selMemo.set(geo, made);
  return made;
}

/** The state bucket most of a leaf's nodes are in. */
export function dominantBucket(scene: Scene, states: AppliedStates | null, leaf: number): number {
  if (states === null) return UNKNOWN_BUCKET;
  const base = scene.leaves[leaf].group * BUCKET_COUNT;
  let best: number = UNKNOWN_BUCKET;
  let bestN = -1;
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const n = states.counts[base + b];
    if (n > bestN) {
      bestN = n;
      best = b;
    }
  }
  return best;
}

const cableIds: number[] = [];
const tileIds: number[] = [];
const switchIds: number[] = [];
let sorted = new Int32Array(0);
const bucketStart = new Int32Array(BUCKET_COUNT + 1);

interface Frame {
  ctx: CanvasRenderingContext2D;
  input: SceneDrawInput;
  view: View;
  width: number;
  height: number;
  dpr: number;
  k: number;
  hair: number;
  tw: number;
  wt: LodWeights;
  dim: number;
  /** Node tiles, blocks and interiors step back while traffic load is the loudest thing. */
  nodeDim: number;
  /** The padded view in world units. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  stats: DrawStats;
}

const meets = (f: Frame, x0: number, y0: number, x1: number, y1: number) =>
  x1 >= f.x0 && x0 <= f.x1 && y1 >= f.y0 && y0 <= f.y1;

function worldTransform(f: Frame): void {
  const { ctx, view, dpr } = f;
  ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
}

function screenTransform(f: Frame): void {
  f.ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
}

function curve(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  route: Route | null = null,
) {
  ctx.moveTo(x1, y1);
  for (const p of linkPieces(x1, y1, x2, y2, route))
    ctx.bezierCurveTo(p[2], p[3], p[4], p[5], p[6], p[7]);
}

/** Draw the map for `view` into a context whose unit is the css px (the device pixel ratio is `dpr`). */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  view: View,
  width: number,
  height: number,
  dpr: number,
  stats?: DrawStats,
): DrawStats {
  const k = view.k;
  const tw = TILE_W * k;
  const pad = 8 / k;
  const f: Frame = {
    ctx,
    input,
    view,
    width,
    height,
    dpr,
    k,
    hair: 1 / k,
    tw,
    wt: lodWeights(tw, { width, height, internals: input.internals }),
    dim: input.lit !== null ? DIM_ALPHA : 1,
    nodeDim: input.traffic != null ? 0.45 : 1,
    x0: -view.x / k - pad,
    y0: -view.y / k - pad,
    x1: (width - view.x) / k + pad,
    y1: (height - view.y) / k + pad,
    stats: stats ?? { level: levelOf(tw), tileWidth: tw, tiles: 0, cables: 0, switches: 0 },
  };
  f.stats.level = levelOf(tw);
  f.stats.tileWidth = tw;
  f.stats.tiles = f.stats.cables = f.stats.switches = 0;

  screenTransform(f);
  ctx.fillStyle = input.colors.bg;
  ctx.fillRect(0, 0, width, height);
  worldTransform(f);
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";

  // Ribbons go first: an island frame is opaque, so a ribbon to a lower row passes behind the
  // frames above it instead of cutting through their blocks.
  collectCables(f);
  drawRibbons(f);
  drawPairs(f, "behind");
  drawCables(f, "behind");
  drawFrames(f);
  drawBlocks(f);
  drawPairs(f, "lower");
  drawCables(f, "lower");
  drawPairs(f, "own");
  drawCables(f, "own");
  drawNodeWires(f);
  drawSwitches(f);
  const nTiles = collectTiles(f);
  drawTiles(f, nTiles);
  const card = input.scene.small ? f.wt.D : f.wt.card;
  if (card > 0.01 && nTiles > 0) {
    // Tiles are cards until the interior comes in over them.
    screenTransform(f);
    drawCards({
      ctx,
      input,
      view,
      wt: f.wt,
      weight: card,
      dim: f.dim * f.nodeDim,
      tileIds,
      tileCount: nTiles,
    });
    worldTransform(f);
  }
  if (input.interiors != null && f.wt.E1 > 0.01) {
    drawInteriors({
      ctx,
      scene: input.scene,
      layout: input.layout,
      colors: input.colors,
      view,
      width,
      height,
      wt: f.wt,
      dim: f.dim * f.nodeDim,
      interiors: input.interiors,
      internals: input.internals,
      states: input.states,
      hoverPart: input.hoverPart ?? null,
      tileIds,
      tileCount: nTiles,
    });
  }
  drawSelection(f, nTiles);
  drawGlyphs(f, nTiles);
  if (input.lit !== null) drawLit(f, nTiles);

  screenTransform(f);
  ctx.globalAlpha = 1;
  drawLabels(ctx, input, view, width, height, f.wt, tileIds, nTiles);
  if (input.interiors != null && f.wt.E1 > 0.01) {
    drawInteriorText(ctx, {
      scene: input.scene,
      layout: input.layout,
      colors: input.colors,
      view,
      width,
      height,
      dim: f.dim * f.nodeDim,
      interiors: input.interiors,
      internals: input.internals,
      states: input.states,
      hoverPart: input.hoverPart ?? null,
      tileIds,
      tileCount: nTiles,
      wt: f.wt,
      dpr,
    });
  }
  const tileVisible = f.wt.tile > 0.3 && nTiles > 0;
  const jobLit = input.jobLit ?? null;
  if (jobLit !== null) veilExcluding(f, nTiles, tileVisible);
  if (input.overlay) marksOf(f, nTiles, tileVisible);
  if (input.overlays) {
    const frame: OverlayFrame = {
      scene: input.scene,
      layout: input.layout,
      view,
      width,
      height,
      dpr,
      colors: input.colors,
    };
    for (const overlay of input.overlays) overlay(ctx, frame);
  }
  ctx.globalAlpha = 1;
  return f.stats;
}

/** The tile or leaf-block rectangles that stay bright through the dimming veil. */
function veilHoles(f: Frame, nTiles: number, tileVisible: boolean): number[][] {
  const { input, view, k } = f;
  const { scene, layout, geo } = input;
  const lit = input.lit;
  const jl = input.jobLit ?? null;
  const holes: number[][] = [];
  if (tileVisible) {
    for (let i = 0; i < nTiles && holes.length < 2048; i++) {
      const n = tileIds[i];
      if ((lit !== null && lit.node[n] === 1) || (jl !== null && jl[n] === 1)) {
        holes.push([
          layout.nodes.x[n] * k + view.x,
          layout.nodes.y[n] * k + view.y,
          TILE_W * k,
          TILE_H * k,
        ]);
      }
    }
    return holes;
  }
  for (const leaf of scene.leaves) {
    let hit = lit !== null && lit.leaf[leaf.index] === 1;
    if (!hit && jl !== null) {
      for (let n = leaf.nodeStart; n < leaf.nodeEnd; n++) {
        if (jl[n] === 1) {
          hit = true;
          break;
        }
      }
    }
    if (!hit) continue;
    const b = geo.leafBlock[leaf.index];
    holes.push([b.x0 * k + view.x, b.y0 * k + view.y, (b.x1 - b.x0) * k, (b.y1 - b.y0) * k]);
  }
  return holes;
}

/** Dimming veil over the whole stage except the tile/leaf rectangles that stay bright. */
function veilExcluding(f: Frame, nTiles: number, tileVisible: boolean): void {
  const { ctx, input, width, height } = f;
  screenTransform(f);
  ctx.globalAlpha = 1 - DIM_ALPHA;
  ctx.fillStyle = input.colors.bg;
  const holes = veilHoles(f, nTiles, tileVisible);
  if (holes.length === 0) {
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    for (const h of holes) ctx.rect(h[0], h[1], h[2], h[3]);
    ctx.fill("evenodd");
  }
  ctx.globalAlpha = 1;
}

/** Jobs, forecast and job-hover marks, in css px over the picture. */
function marksOf(f: Frame, nTiles: number, tileVisible: boolean): void {
  const overlay = f.input.overlay;
  if (!overlay) return;
  screenTransform(f);
  drawSceneJobMarks(f.ctx, {
    ctx: f.ctx,
    scene: f.input.scene,
    layout: f.input.layout,
    geo: f.input.geo,
    view: f.view,
    colors: f.input.colors,
    overlay,
    jobLit: f.input.jobLit ?? null,
    tileIds,
    tileCount: nTiles,
    tileVisible,
  });
}

/**
 * Only the lit path or the highlighted job changed (a hover): draw the veil over the picture that
 * is kept and the lit path on top of it, in css px. No text and no map: `drawScene` draws the whole
 * picture again when the camera settles. The hovered or opened node tiles are punched out of the
 * veil so they stay at full brightness. Does nothing without a lit path or a highlighted job.
 */
export function drawHighlight(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  view: View,
  width: number,
  height: number,
  dpr: number,
): void {
  if (input.lit === null && (input.jobLit ?? null) === null) return;
  const k = view.k;
  const tw = TILE_W * k;
  const pad = 8 / k;
  const f: Frame = {
    ctx,
    input,
    view,
    width,
    height,
    dpr,
    k,
    hair: 1 / k,
    tw,
    wt: lodWeights(tw, { width, height, internals: input.internals }),
    dim: DIM_ALPHA,
    nodeDim: input.traffic != null ? 0.45 : 1,
    x0: -view.x / k - pad,
    y0: -view.y / k - pad,
    x1: (width - view.x) / k + pad,
    y1: (height - view.y) / k + pad,
    stats: { level: levelOf(tw), tileWidth: tw, tiles: 0, cables: 0, switches: 0 },
  };
  collectCables(f);
  const nTiles = collectTiles(f);
  const tileVisible = f.wt.tile > 0.3 && nTiles > 0;
  veilExcluding(f, nTiles, tileVisible);
  worldTransform(f);
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  if (input.lit !== null) drawLit(f, nTiles);
  screenTransform(f);
  ctx.globalAlpha = 1;
  if (input.overlay) marksOf(f, nTiles, tileVisible);
}

function drawFrames(f: Frame): void {
  const { ctx, input, hair } = f;
  const { layout, colors } = input;
  ctx.globalAlpha = f.dim === 1 ? 1 : 0.6;
  ctx.lineWidth = hair;
  ctx.fillStyle = colors.frame;
  ctx.strokeStyle = colors.frameBorder;
  const rect = (x: number, y: number, w: number, h: number) => {
    if (!meets(f, x, y, x + w, y + h) || w * f.k < 1.5) return false;
    ctx.rect(x, y, w, h);
    return true;
  };
  ctx.beginPath();
  for (const fr of layout.frames) rect(fr.x, fr.y, fr.w, fr.h);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  for (const b of layout.coreBoxes) rect(b.x, b.y, b.w, b.h);
  ctx.fill();
  ctx.stroke();
  // The hardware blocks of a small cluster: a frame each, with the tiles on it.
  if (layout.blocks.length > 0 && f.wt.lane > 0.01) {
    ctx.globalAlpha = f.wt.lane * (f.dim === 1 ? 1 : 0.6);
    ctx.beginPath();
    for (const b of layout.blocks) rect(b.x, b.y, b.w, b.h);
    ctx.fill();
    ctx.stroke();
  }
}

/** The block of a leaf's tiles: strong far out, a faint backing while the tiles are small. */
function drawBlocks(f: Frame): void {
  const { ctx, input } = f;
  const { scene, geo, colors, states, overlay } = input;
  const alpha = f.wt.block * f.dim * f.nodeDim;
  if (alpha < 0.01) return;
  const light = input.jobLit ?? null;
  const leafLit = light !== null ? new Uint8Array(scene.leaves.length) : null;
  if (light !== null) {
    for (let n = 0; n < scene.nodes.n; n++) {
      if (light[n] === 1) leafLit![scene.nodes.leaf[n]] = 1;
    }
  }
  const byBucket: number[][] = Array.from({ length: BUCKET_COUNT }, () => []);
  for (const leaf of scene.leaves) {
    const b = geo.leafBlock[leaf.index];
    if (!meets(f, b.x0, b.y0, b.x1, b.y1)) continue;
    byBucket[dominantBucket(scene, states, leaf.index)].push(leaf.index);
  }
  ctx.globalAlpha = alpha * (overlay ? 0.5 : 1);
  // A block a few px wide is snapped to whole device pixels, so its edges stay crisp (and keep
  // the pure state colour) instead of shimmering as a blend with the frame behind it.
  const { k, dpr, view } = f;
  const px = 1 / (k * dpr);
  const snapX = (x: number) => (Math.round((x * k + view.x) * dpr) / dpr - view.x) / k;
  const snapY = (y: number) => (Math.round((y * k + view.y) * dpr) / dpr - view.y) / k;
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const list = byBucket[b];
    if (list.length === 0) continue;
    ctx.fillStyle = colors.states[b];
    ctx.beginPath();
    for (const l of list) {
      const r = geo.leafBlock[l];
      const x0 = snapX(r.x0);
      const y0 = snapY(r.y0);
      ctx.rect(x0, y0, Math.max(snapX(r.x1) - x0, px), Math.max(snapY(r.y1) - y0, px));
    }
    ctx.fill();
  }
  if (overlay) {
    // Jobs far out: each leaf block is painted by the job that holds most of it, fuller the bigger
    // its share; the hovered job pushes the others back.
    for (const leaf of scene.leaves) {
      const g = leaf.group;
      const id = overlay.leafColor?.[g] ?? 0;
      if (id === 0) continue;
      const r = geo.leafBlock[leaf.index];
      if (!meets(f, r.x0, r.y0, r.x1, r.y1)) continue;
      const x0 = snapX(r.x0);
      const y0 = snapY(r.y0);
      const share = overlay.leafShare?.[g] ?? 1;
      const lit = light === null || leafLit![leaf.index] === 1;
      ctx.globalAlpha = alpha * (0.3 + 0.7 * share) * (lit ? 1 : 0.2);
      ctx.fillStyle = jobColor(colors, overlay, id);
      ctx.fillRect(x0, y0, Math.max(snapX(r.x1) - x0, px), Math.max(snapY(r.y1) - y0, px));
    }
  }
  ctx.globalAlpha = 1;
}

/** Level A: one ribbon per island and core group, as wide as its link count. */
function drawRibbons(f: Frame): void {
  const { ctx, input, hair } = f;
  if (f.wt.uA < 0.01 || input.layout.ribbons.length === 0) return;
  const traffic = input.traffic;
  if (traffic != null) {
    const visible: number[] = [];
    input.layout.ribbons.forEach((r, q) => {
      if (
        meets(
          f,
          Math.min(r.x1, r.x2),
          Math.min(r.y1, r.y2),
          Math.max(r.x1, r.x2),
          Math.max(r.y1, r.y2),
        )
      )
        visible.push(q);
    });
    const BINS = 5;
    for (let pass = 0; pass <= BINS; pass++) {
      const dashedPass = pass === BINS;
      ctx.beginPath();
      let any = false;
      for (const q of visible) {
        const dashed = traffic.ribbonDashed[q] !== 0;
        if (dashed !== dashedPass) continue;
        const v = dashed ? 0 : traffic.ribbonValue[q];
        if (!dashed && Math.min(BINS - 1, Math.floor(v * BINS)) !== pass) continue;
        const r = input.layout.ribbons[q];
        curve(ctx, r.x1, r.y1, r.x2, r.y2, r.route);
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = dashedPass
        ? input.colors.global
        : loadColor(input.colors, (pass + 0.5) / BINS);
      if (dashedPass) {
        ctx.setLineDash([4 * hair, 3 * hair]);
        ctx.lineWidth = 0.7 * hair;
        ctx.globalAlpha = f.wt.A * f.dim * 0.4;
      } else {
        const v = (pass + 0.5) / BINS;
        ctx.lineWidth = (0.9 + ribbonStroke(1) * 2 * v) * hair;
        ctx.globalAlpha = f.wt.A * f.dim * (0.35 + 0.65 * v);
      }
      ctx.stroke();
      if (dashedPass) ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    return;
  }
  ctx.globalAlpha = f.wt.uA * f.dim * 0.85;
  ctx.strokeStyle = quietMiddle(f, input.colors.global);
  const byWidth = new Map<number, number[]>();
  input.layout.ribbons.forEach((r, q) => {
    if (
      !meets(
        f,
        Math.min(r.x1, r.x2),
        Math.min(r.y1, r.y2),
        Math.max(r.x1, r.x2),
        Math.max(r.y1, r.y2),
      )
    )
      return;
    const w = ribbonStroke(r.count);
    const list = byWidth.get(w);
    if (list) list.push(q);
    else byWidth.set(w, [q]);
  });
  for (const [w, list] of byWidth) {
    ctx.lineWidth = w * hair;
    ctx.beginPath();
    for (const q of list) {
      const r = input.layout.ribbons[q];
      curve(ctx, r.x1, r.y1, r.x2, r.y2, r.route);
    }
    ctx.stroke();
  }
}

const css = ([r, g, b, a]: Rgba) => `rgba(${r}, ${g}, ${b}, ${a / 255})`;

/**
 * A link colour that fades between the islands and the core, so many long links read at their ends
 * and stay quiet where they cross. The colour itself where the context has no gradients.
 */
function quietMiddle(f: Frame, color: string): string | CanvasGradient {
  const { scene, layout, geo } = f.input;
  if (!scene.hasCore || typeof f.ctx.createLinearGradient !== "function") return color;
  const low = Math.min(...geo.islandRect.map((r) => r.y0));
  const core = scene.coreIds[0];
  const gradient = f.ctx.createLinearGradient(0, layout.sw.y[core] + layout.sw.h[core], 0, low);
  const [r, g, b, a] = parseColor(color);
  const at = (share: number) => css([r, g, b, a * share]);
  gradient.addColorStop(0, at(1));
  gradient.addColorStop(0.5, at(0.2));
  gradient.addColorStop(1, at(1));
  return gradient;
}

/**
 * Which cables a pass draws. An island's own cables (leaf to spine) go over its frame. The cables
 * that leave it for the core go twice: first behind every frame, so one that passes another island
 * is hidden there instead of cutting through its blocks, then clipped to its own island's frame, so
 * the part between a spine and the frame's edge is still seen.
 */
type LinkPass = "lower" | "behind" | "own";

const pairIds: number[] = [];

/** Draw `ids` once, or once per island with the clip set to that island's frame. */
function strokeIn(
  f: Frame,
  pass: LinkPass,
  ids: number[],
  islandOf: Int32Array,
  draw: (list: number[]) => void,
): void {
  if (pass !== "own") {
    draw(ids);
    return;
  }
  const byIsland = new Map<number, number[]>();
  for (const i of ids) {
    const isl = islandOf[i];
    if (isl < 0) continue;
    const list = byIsland.get(isl);
    if (list) list.push(i);
    else byIsland.set(isl, [i]);
  }
  for (const [isl, list] of byIsland) {
    const r = f.input.geo.islandRect[isl];
    f.ctx.save();
    f.ctx.beginPath();
    f.ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    f.ctx.clip();
    draw(list);
    f.ctx.restore();
  }
}

/** Level B: one curve per pair of switches, its stroke by the number of cables. */
function drawPairs(f: Frame, pass: LinkPass): void {
  const { ctx, input, hair } = f;
  const { scene, geo, colors } = input;
  const p = geo.pair;
  const lower = pass === "lower";
  const weight = lower ? f.wt.B : f.wt.uB;
  if (weight < 0.01) return;
  pairIds.length = 0;
  for (let i = 0; i < scene.pairs.n; i++) {
    if ((scene.pairs.kind[i] === CABLE_LEAF_SPINE) !== lower) continue;
    const [xa, xb] = linkSpan(p.x1[i], p.x2[i], p.route[i]);
    if (!meets(f, xa, p.y2[i], xb, p.y1[i])) continue;
    if ((xb - xa) * f.k < 0.5 && (p.y1[i] - p.y2[i]) * f.k < 1) continue;
    pairIds.push(i);
  }
  const traffic = input.traffic;
  if (traffic != null) {
    strokeIn(f, pass, pairIds, scene.pairs.island, (list) => {
      const BINS = 5;
      for (let bin = 0; bin <= BINS; bin++) {
        const dashedPass = bin === BINS;
        const group: number[] = [];
        for (const i of list) {
          const dashed = traffic.pairDashed[i] !== 0;
          if (dashed !== dashedPass) continue;
          if (!dashed && Math.min(BINS - 1, Math.floor(traffic.pairValue[i] * BINS)) !== bin)
            continue;
          group.push(i);
        }
        if (group.length === 0) continue;
        ctx.beginPath();
        for (const i of group) curve(ctx, p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i]);
        ctx.strokeStyle = !dashedPass
          ? loadColor(colors, (bin + 0.5) / BINS)
          : lower
            ? colors.uplink
            : colors.global;
        if (dashedPass) {
          ctx.setLineDash([4 * hair, 3 * hair]);
          ctx.lineWidth = 0.8 * hair;
          ctx.globalAlpha = f.wt.B * f.dim * 0.4;
        } else {
          const v = (bin + 0.5) / BINS;
          let count = 0;
          for (const i of group) count = Math.max(count, scene.pairs.count[i]);
          ctx.lineWidth = pairStroke(count) * (0.55 + 1.1 * v) * hair;
          ctx.globalAlpha = f.wt.B * f.dim * (0.35 + 0.65 * v);
        }
        ctx.stroke();
        if (dashedPass) ctx.setLineDash([]);
      }
    });
    ctx.globalAlpha = 1;
    return;
  }
  ctx.strokeStyle = lower ? colors.uplink : quietMiddle(f, colors.global);
  ctx.globalAlpha = weight * f.dim * (lower ? 0.55 : 0.4);
  strokeIn(f, pass, pairIds, scene.pairs.island, (list) => {
    const byCount = new Map<number, number[]>();
    for (const i of list) {
      const group = byCount.get(scene.pairs.count[i]);
      if (group) group.push(i);
      else byCount.set(scene.pairs.count[i], [i]);
    }
    for (const [count, group] of byCount) {
      ctx.lineWidth = pairStroke(count) * hair;
      ctx.beginPath();
      for (const i of group) curve(ctx, p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i]);
      ctx.stroke();
    }
  });
}

/** The cables that cross the view, once per frame, for the passes that draw them and the lit pass. */
function collectCables(f: Frame): void {
  cableIds.length = 0;
  if (f.wt.C < 0.01) return;
  const { layout, geo } = f.input;
  queryCablesCrossing(geo.grids.cables, layout, f.x0, f.y0, f.x1, f.y1, cableIds);
  f.stats.cables = cableIds.length;
}

/** Level C and up: every cable on its port slots. */
function drawCables(f: Frame, pass: LinkPass): void {
  const { ctx, input, hair } = f;
  const { scene, layout, colors } = input;
  const c = layout.cables;
  const lower = pass === "lower";
  const weight = lower ? f.wt.C : f.wt.uC;
  if (weight < 0.01) return;
  const wanted: number[] = [];
  for (const i of cableIds)
    if ((scene.cables.kind[i] === CABLE_LEAF_SPINE) === lower) wanted.push(i);
  const traffic = input.traffic;
  strokeIn(f, pass, wanted, scene.cables.island, (list) => {
    if (traffic != null) {
      const base = (f.tw > 110 ? 1.5 : 1) * hair;
      const BINS = 5;
      for (let bin = 0; bin <= BINS; bin++) {
        const dashedPass = bin === BINS;
        ctx.beginPath();
        let any = false;
        for (const i of list) {
          const dashed = traffic.cableDashed[i] !== 0;
          if (dashed !== dashedPass) continue;
          if (!dashed && Math.min(BINS - 1, Math.floor(traffic.cableValue[i] * BINS)) !== bin)
            continue;
          curve(ctx, c.x1[i], c.y1[i], c.x2[i], c.y2[i], layout.cableRoute[i]);
          any = true;
        }
        if (!any) continue;
        ctx.strokeStyle = !dashedPass
          ? loadColor(colors, (bin + 0.5) / BINS)
          : lower
            ? colors.uplink
            : colors.global;
        if (dashedPass) {
          ctx.setLineDash([4 * hair, 3 * hair]);
          ctx.lineWidth = 0.8 * base;
          ctx.globalAlpha = f.wt.C * f.dim * 0.45;
        } else {
          const v = (bin + 0.5) / BINS;
          ctx.lineWidth = base * (0.6 + 1.8 * v);
          ctx.globalAlpha = f.wt.C * f.dim * (0.35 + 0.65 * v);
        }
        ctx.stroke();
        if (dashedPass) ctx.setLineDash([]);
      }
      return;
    }
    ctx.beginPath();
    for (const i of list) curve(ctx, c.x1[i], c.y1[i], c.x2[i], c.y2[i], layout.cableRoute[i]);
    ctx.lineWidth = (f.tw > 110 ? 1.5 : 1) * hair;
    ctx.strokeStyle = lower ? colors.uplink : quietMiddle(f, colors.global);
    ctx.globalAlpha = weight * f.dim * (lower ? 0.4 : 0.6);
    ctx.stroke();
  });
  ctx.globalAlpha = 1;
}

/** Node cables: the S-curve off the leaf bar, the lane down a column and the stub into a tile. */
function drawNodeWires(f: Frame): void {
  const { ctx, input, hair } = f;
  const { scene, layout, geo, colors } = input;
  if (f.wt.lane < 0.01) return;
  const lanes = geo.lanes;
  ctx.globalAlpha = f.wt.lane * f.dim;
  ctx.strokeStyle = colors.cable;
  ctx.lineWidth = 1.2 * hair;
  ctx.beginPath();
  for (let q = 0; q < lanes.n; q++) {
    if (lanes.x[q] < f.x0 || lanes.x[q] > f.x1 || lanes.y2[q] < f.y0 || lanes.y1[q] > f.y1)
      continue;
    ctx.moveTo(lanes.x[q], lanes.y1[q] + 4);
    ctx.lineTo(lanes.x[q], lanes.y2[q]);
  }
  ctx.stroke();
  drawTrunks(f);
  if (f.wt.stub < 0.01) return;
  const w = layout.nodeWires;
  ctx.globalAlpha = f.wt.stub * f.dim;
  ctx.lineWidth = 1.1 * hair;
  ctx.beginPath();
  // S-curves of every leaf whose bar is in view (its tiles may be far below the view).
  switchIds.length = 0;
  input.geo.grids.switches.query(f.x0, f.y0, f.x1, f.y1, switchIds);
  for (const s of switchIds) {
    if (scene.switches.tier[s] !== 0) continue;
    const leaf = scene.leaves.find((l) => l.switchId === s);
    if (!leaf || leaf.blocks.length > 0) continue;
    for (let k = geo.leafCable[leaf.index]; k < geo.leafCable[leaf.index + 1]; k++) {
      ctx.moveTo(w.sx[k], w.sy[k]);
      ctx.bezierCurveTo(w.sx[k], w.sy[k] + 7, w.gx[k], w.sy[k] + 1, w.gx[k], w.sy[k] + 8);
    }
  }
  // The stub into each visible tile.
  tileIds.length = 0;
  geo.grids.tiles.query(f.x0, f.y0, f.x1, f.y1, tileIds);
  for (const n of tileIds) {
    const k = geo.nodeCableOf[n];
    if (k < 0) continue;
    ctx.moveTo(w.gx[k], w.ty[k]);
    ctx.lineTo(w.tx[k], w.ty[k]);
  }
  ctx.stroke();
  const traffic = input.traffic;
  if (traffic?.nodeValue != null && traffic.nodeKnown != null) {
    // Measured node cables: thicker and brighter as the NIC fills, dashed where nothing was read.
    const BINS = 4;
    for (let bin = 0; bin <= BINS; bin++) {
      const dashedPass = bin === BINS;
      ctx.beginPath();
      let any = false;
      for (const n of tileIds) {
        const k = geo.nodeCableOf[n];
        if (k < 0) continue;
        const known = traffic.nodeKnown[n] !== 0;
        if (dashedPass === known) continue;
        if (!dashedPass && Math.min(BINS - 1, Math.floor(traffic.nodeValue[n] * BINS)) !== bin)
          continue;
        ctx.moveTo(w.gx[k], w.ty[k]);
        ctx.lineTo(w.tx[k], w.ty[k]);
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = dashedPass ? colors.cable : loadColor(colors, (bin + 0.5) / BINS);
      if (dashedPass) {
        ctx.setLineDash([2.5 * hair, 2.5 * hair]);
        ctx.lineWidth = 1 * hair;
        ctx.globalAlpha = f.wt.stub * f.dim * 0.5;
      } else {
        const v = (bin + 0.5) / BINS;
        ctx.lineWidth = (0.8 + 2.2 * v) * hair;
        ctx.globalAlpha = f.wt.stub * f.dim * (0.35 + 0.65 * v);
      }
      ctx.stroke();
      if (dashedPass) ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }
}

/** The trunk from a leaf bar to the bus of each hardware block, and the bus the lanes hang from. */
function trunkPath(ctx: CanvasRenderingContext2D, b: SceneBlockBox): void {
  ctx.moveTo(b.trunkX, b.trunkY1);
  ctx.lineTo(b.trunkX, b.trunkY2);
}

function busPath(ctx: CanvasRenderingContext2D, b: SceneBlockBox): void {
  const x0 = Math.min(b.busX1, b.trunkX);
  const x1 = Math.max(b.busX2, b.trunkX);
  if (x1 > x0) {
    ctx.moveTo(x0, b.busY);
    ctx.lineTo(x1, b.busY);
  }
}

function drawTrunks(f: Frame): void {
  const { ctx, input, hair } = f;
  const { layout, colors } = input;
  if (layout.blocks.length === 0) return;
  const visible = layout.blocks.filter((b) => meets(f, b.busX1, b.trunkY1, b.busX2, b.busY));
  if (visible.length === 0) return;
  ctx.globalAlpha = f.wt.lane * f.dim;
  ctx.strokeStyle = colors.cable;
  ctx.lineWidth = 1.2 * hair;
  ctx.beginPath();
  for (const b of visible) busPath(ctx, b);
  ctx.stroke();
  // The trunk is the bundle: stronger than a lane.
  ctx.strokeStyle = colors.uplink;
  ctx.lineWidth = 2.4 * hair;
  ctx.beginPath();
  for (const b of visible) trunkPath(ctx, b);
  ctx.stroke();
}

/** Switch glyphs by tier; a bar is at least 2 css px high, so it shows at machine zoom. */
function drawSwitches(f: Frame): void {
  const { ctx, input } = f;
  const { scene, layout, geo, colors } = input;
  switchIds.length = 0;
  geo.grids.switches.query(f.x0, f.y0, f.x1, f.y1, switchIds);
  f.stats.switches = switchIds.length;
  const { sw } = layout;
  const minH = 2 / f.k;
  const minW = 1.5 / f.k;
  ctx.globalAlpha = f.dim;
  const edges = [colors.barLeaf, colors.barCell, colors.barTop];
  for (let tier = 0; tier < 3; tier++) {
    ctx.fillStyle = css(mixColor(parseColor(colors.frame), parseColor(edges[tier]), SWITCH_BODY));
    ctx.strokeStyle = edges[tier];
    ctx.lineWidth = f.hair;
    ctx.beginPath();
    for (const s of switchIds) {
      if (scene.switches.tier[s] !== tier) continue;
      const [y, h] = barSpan(layout, s, f.k, minH);
      const w = Math.max(sw.w[s], minW);
      // Rounded where the bar is big enough to show it.
      if (h * f.k >= 6 && typeof ctx.roundRect === "function")
        ctx.roundRect(sw.x[s], y, w, h, 2 / f.k);
      else ctx.rect(sw.x[s], y, w, h);
    }
    ctx.fill();
    ctx.stroke();
  }
  // Ports, where a bar is wide enough to show its slots.
  if (f.wt.C > 0.01) {
    ctx.globalAlpha = f.wt.C * f.dim;
    ctx.fillStyle = colors.port;
    ctx.beginPath();
    for (const s of switchIds) {
      if (sw.w[s] * f.k < 36) continue;
      const up = scene.switches.up[s];
      const dn = scene.switches.dn[s];
      const pw = Math.min(0.45, (sw.w[s] / Math.max(up, dn, 1)) * 0.5);
      for (let j = 0; j < up; j++)
        ctx.rect(sw.x[s] + (sw.w[s] * (j + 0.5)) / up - pw / 2, sw.y[s] - 0.9, pw, 0.9);
      const cap = layout.metrics.barCapPx / 5 / f.k;
      const ph = cap > 0 ? Math.min(0.9, cap) : 0.9;
      for (let j = 0; j < dn; j++)
        ctx.rect(sw.x[s] + (sw.w[s] * (j + 0.5)) / dn - pw / 2, sw.y[s] + sw.h[s], pw, ph);
    }
    ctx.fill();
  }
}

function collectTiles(f: Frame): number {
  tileIds.length = 0;
  if (f.wt.tile < 0.01) return 0;
  f.input.geo.grids.tiles.query(f.x0, f.y0, f.x1, f.y1, tileIds);
  f.stats.tiles = tileIds.length;
  return tileIds.length;
}

function codeOf(input: SceneDrawInput, n: number): number {
  const states = input.states;
  return states === null ? UNKNOWN_BUCKET : states.codes[input.scene.nodes.host[n]];
}

/** The visible tiles ordered by state (a counting sort), so each state is one path. */
function sortByState(input: SceneDrawInput, count: number): Int32Array {
  if (sorted.length < count) sorted = new Int32Array(count * 2);
  bucketStart.fill(0);
  for (let i = 0; i < count; i++) bucketStart[codeOf(input, tileIds[i]) + 1] += 1;
  for (let b = 0; b < BUCKET_COUNT; b++) bucketStart[b + 1] += bucketStart[b];
  const next = bucketStart.slice(0, BUCKET_COUNT);
  for (let i = 0; i < count; i++) sorted[next[codeOf(input, tileIds[i])]++] = tileIds[i];
  return sorted;
}

function drawTiles(f: Frame, count: number): void {
  if (count === 0) return;
  const { ctx, input, hair } = f;
  const { layout, colors, overlay } = input;
  const light = input.jobLit ?? null;
  const minSide = hair;
  // The solid tile gives way to the card.
  const solid = 1 - (input.scene.small ? f.wt.D : f.wt.card);
  const base = f.wt.tile * f.dim * f.nodeDim * solid;
  if (overlay != null) {
    // Jobs: nodes of a job take the job colour, the rest step back; a highlighted job dims the rest.
    const plain: number[] = [];
    const jobs = new Map<number, number[]>();
    const jobsDim: number[] = [];
    for (let i = 0; i < count; i++) {
      const n = tileIds[i];
      const host = input.scene.nodes.host[n];
      const id = overlay.colors[host] ?? 0;
      if (id === 0) {
        plain.push(n);
        continue;
      }
      if (light !== null && light[n] !== 1) {
        jobsDim.push(n);
        continue;
      }
      const list = jobs.get(id);
      if (list) list.push(n);
      else jobs.set(id, [n]);
    }
    const rect = (n: number) =>
      ctx.rect(
        layout.nodes.x[n],
        layout.nodes.y[n],
        Math.max(TILE_W, minSide),
        Math.max(TILE_H, minSide),
      );
    if (plain.length > 0) {
      ctx.globalAlpha = base * (light !== null ? 0.15 : 0.45);
      const buckets: number[][] = Array.from({ length: BUCKET_COUNT }, () => []);
      for (const n of plain) buckets[codeOf(input, n)].push(n);
      for (let b = 0; b < BUCKET_COUNT; b++) {
        const list = buckets[b];
        if (list.length === 0) continue;
        ctx.fillStyle = colors.states[b];
        ctx.beginPath();
        for (const n of list) rect(n);
        ctx.fill();
      }
    }
    for (const [id, list] of jobs) {
      ctx.globalAlpha = base;
      ctx.fillStyle = jobColor(colors, overlay, id);
      ctx.beginPath();
      for (const n of list) rect(n);
      ctx.fill();
    }
    if (jobsDim.length > 0) {
      ctx.globalAlpha = base * 0.2;
      // Batch the dimmed job nodes by colour id.
      const byId = new Map<number, number[]>();
      for (const n of jobsDim) {
        const id = overlay.colors[input.scene.nodes.host[n]] ?? 0;
        const list = byId.get(id);
        if (list) list.push(n);
        else byId.set(id, [n]);
      }
      for (const [id, list] of byId) {
        ctx.fillStyle = jobColor(colors, overlay, id);
        ctx.beginPath();
        for (const n of list) rect(n);
        ctx.fill();
      }
    }
  } else {
    const order = sortByState(input, count);
    const starts = bucketStart.slice();
    ctx.globalAlpha = base;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      if (starts[b] === starts[b + 1]) continue;
      ctx.fillStyle = colors.states[b];
      ctx.beginPath();
      for (let at = starts[b]; at < starts[b + 1]; at++) {
        const n = order[at];
        ctx.rect(
          layout.nodes.x[n],
          layout.nodes.y[n],
          Math.max(TILE_W, minSide),
          Math.max(TILE_H, minSide),
        );
      }
      ctx.fill();
    }
  }
  if (f.wt.tileEdge * solid > 0.01) {
    ctx.globalAlpha = f.wt.tileEdge * solid * f.dim * f.nodeDim * (overlay ? 0.6 : 1);
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = hair;
    ctx.beginPath();
    for (let i = 0; i < count; i++)
      ctx.rect(layout.nodes.x[tileIds[i]], layout.nodes.y[tileIds[i]], TILE_W, TILE_H);
    ctx.stroke();
  }
}

/** Selected tiles get a ring; far out, a selected leaf or island is outlined instead. */
function drawSelection(f: Frame, count: number): void {
  const { ctx, input, hair } = f;
  const st = selectionStates(input.scene, input.geo, input.selection);
  if (st === null) return;
  const { scene, geo, layout, colors, selection } = input;
  ctx.strokeStyle = colors.select;
  ctx.globalAlpha = 1;
  if (f.wt.tile > 0.3 && selection !== null) {
    // A ring, not a slab: a big tile keeps a thin one.
    ctx.lineWidth = Math.min(2.5, Math.max(1.5, f.tw * 0.06)) * hair;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const n = tileIds[i];
      if (!selection.has(scene.nodes.host[n])) continue;
      ctx.rect(
        layout.nodes.x[n] - hair,
        layout.nodes.y[n] - hair,
        TILE_W + 2 * hair,
        TILE_H + 2 * hair,
      );
    }
    ctx.stroke();
  }
  // Leaf blocks and island frames, solid when whole, dashed when partly selected.
  for (const whole of [true, false]) {
    ctx.setLineDash(whole ? [] : [4 * hair, 3 * hair]);
    ctx.lineWidth = 1.5 * hair;
    ctx.beginPath();
    if (f.wt.tile < 0.7) {
      for (const leaf of scene.leaves) {
        if ((st.leaf[leaf.index] === 2) !== whole || st.leaf[leaf.index] === 0) continue;
        const b = geo.leafBlock[leaf.index];
        if (!meets(f, b.x0, b.y0, b.x1, b.y1)) continue;
        ctx.rect(
          b.x0 - 1.5 * hair,
          b.y0 - 1.5 * hair,
          b.x1 - b.x0 + 3 * hair,
          b.y1 - b.y0 + 3 * hair,
        );
      }
    }
    for (const fr of layout.frames) {
      if ((st.island[fr.island] === 2) !== whole || st.island[fr.island] === 0) continue;
      if (meets(f, fr.x, fr.y, fr.x + fr.w, fr.y + fr.h)) ctx.rect(fr.x, fr.y, fr.w, fr.h);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** The state glyph inside a tile that is wide enough to show it; faults show it earlier. */
function drawGlyphs(f: Frame, count: number): void {
  const all = f.wt.stateGlyph >= 0.02 && count <= 4000;
  if ((!all && f.wt.faultGlyph < 0.02) || count === 0) return;
  // A small cluster's cards carry their own glyph (`fabricSceneCards.ts`).
  if (f.input.scene.small) return;
  const { ctx, input } = f;
  const { layout, colors } = input;
  const r = Math.min(8, Math.max(2, f.tw * 0.13)) / f.k;
  ctx.lineWidth = Math.max(1, f.tw * 0.05) * f.hair;
  ctx.lineCap = "round";
  for (let b = 0; b < BUCKET_COUNT; b++) {
    if (!all && !isFault(b)) continue;
    ctx.globalAlpha = (isFault(b) ? f.wt.faultGlyph : f.wt.stateGlyph) * f.dim * f.nodeDim;
    for (const solid of [false, true]) {
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < count; i++) {
        const n = tileIds[i];
        if (codeOf(input, n) !== b) continue;
        glyphPath(ctx, b, layout.nodes.x[n] + TILE_W / 2, layout.nodes.y[n] + TILE_H / 2, r, solid);
        any = true;
      }
      if (!any) continue;
      const ink = b === UNKNOWN_BUCKET ? colors.text3 : colors.ink;
      if (solid) {
        ctx.fillStyle = ink;
        ctx.fill();
      } else {
        ctx.strokeStyle = ink;
        ctx.stroke();
      }
    }
  }
  ctx.lineCap = "butt";
}

/** The lit path, bright over the dimmed picture. */
function drawLit(f: Frame, count: number): void {
  const lit = f.input.lit as SceneLit;
  const { ctx, input, hair } = f;
  const { scene, layout, geo, colors } = input;
  const color = input.litColor;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.8 * hair;
  if (f.wt.uA > 0.01) {
    ctx.globalAlpha = f.wt.uA;
    ctx.beginPath();
    layout.ribbons.forEach((r) => {
      const at = geo.ribbonAt[r.island * Math.max(1, scene.coreGroups) + r.group];
      if (at >= 0 && lit.ribbon[at]) curve(ctx, r.x1, r.y1, r.x2, r.y2, r.route);
    });
    ctx.lineWidth = 2.6 * hair;
    ctx.stroke();
    ctx.lineWidth = 1.8 * hair;
  }
  // Links to the core and links inside an island come in at their own zoom.
  for (const lower of [false, true]) {
    const b = lower ? f.wt.B : f.wt.uB;
    if (b > 0.01) {
      ctx.globalAlpha = b;
      ctx.beginPath();
      const p = geo.pair;
      for (let i = 0; i < scene.pairs.n; i++) {
        if (!lit.pair[i] || (scene.pairs.kind[i] === CABLE_LEAF_SPINE) !== lower) continue;
        const [xa, xb] = linkSpan(p.x1[i], p.x2[i], p.route[i]);
        if (!meets(f, xa, p.y2[i], xb, p.y1[i])) continue;
        curve(ctx, p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i]);
      }
      ctx.stroke();
    }
    const single = lower ? f.wt.C : f.wt.uC;
    if (single > 0.01) {
      ctx.globalAlpha = single;
      ctx.beginPath();
      const c = layout.cables;
      for (const i of cableIds)
        if (lit.cable[i] && (scene.cables.kind[i] === CABLE_LEAF_SPINE) === lower)
          curve(ctx, c.x1[i], c.y1[i], c.x2[i], c.y2[i], layout.cableRoute[i]);
      ctx.stroke();
    }
  }
  if (f.wt.lane > 0.01) {
    ctx.globalAlpha = f.wt.lane;
    ctx.beginPath();
    for (let q = 0; q < geo.lanes.n; q++) {
      if (!lit.lane[q]) continue;
      if (geo.lanes.x[q] < f.x0 || geo.lanes.x[q] > f.x1) continue;
      ctx.moveTo(geo.lanes.x[q], geo.lanes.y1[q] + 4);
      ctx.lineTo(geo.lanes.x[q], geo.lanes.y2[q]);
    }
    ctx.stroke();
  }
  if (f.wt.lane > 0.01 && layout.blocks.length > 0) {
    // The trunk and bus of every block that holds a lit node.
    const hot = new Set<number>();
    for (let n = 0; n < scene.nodes.n; n++) {
      if (lit.node[n]) hot.add(scene.nodes.leaf[n] * 10007 + scene.nodes.block[n]);
    }
    ctx.globalAlpha = f.wt.lane;
    ctx.beginPath();
    for (const b of layout.blocks) {
      if (!hot.has(b.leaf * 10007 + b.block)) continue;
      trunkPath(ctx, b);
      busPath(ctx, b);
    }
    ctx.stroke();
  }
  // Switches on the path.
  ctx.globalAlpha = 1;
  ctx.beginPath();
  const minH = 2 / f.k;
  const minW = 1.5 / f.k;
  switchIds.length = 0;
  geo.grids.switches.query(f.x0, f.y0, f.x1, f.y1, switchIds);
  for (const s of switchIds) {
    if (!lit.sw[s]) continue;
    const [y, h] = barSpan(layout, s, f.k, minH);
    ctx.rect(layout.sw.x[s], y, Math.max(layout.sw.w[s], minW), h);
  }
  ctx.fill();
  // Tiles (or, far out, the blocks of the lit leaves).
  if (f.wt.tile > 0.3 && count > 0) {
    // Not round an opened node: its drawing is not framed.
    ctx.globalAlpha = f.wt.tile * (1 - f.wt.E1);
    ctx.lineWidth = 1.5 * hair;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const n = tileIds[i];
      if (lit.node[n]) ctx.rect(layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H);
    }
    ctx.stroke();
  } else {
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    for (const leaf of scene.leaves) {
      if (!lit.leaf[leaf.index]) continue;
      const b = geo.leafBlock[leaf.index];
      if (!meets(f, b.x0, b.y0, b.x1, b.y1)) continue;
      ctx.rect(b.x0, b.y0, Math.max(b.x1 - b.x0, hair), Math.max(b.y1 - b.y0, hair));
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5 * hair;
  ctx.beginPath();
  for (const fr of layout.frames) if (lit.island[fr.island]) ctx.rect(fr.x, fr.y, fr.w, fr.h);
  ctx.stroke();
  void colors;
}
