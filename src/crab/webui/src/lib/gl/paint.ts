// The dynamic bytes of the instances: fill, stroke and width of every rectangle and curve, from the
// node states, the job overlay, the traffic load and the theme. Written only when one of those
// changes. Also the extra rectangles that exist only then: selection rings and job marks. Pure.

import { SWITCH_BODY, type FabColors, type Overlay } from "@/lib/fabricDrawColors";
import { UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { ribbonStroke } from "@/lib/fabricSceneLod";
import type { Scene } from "@/lib/fabricSceneModel";
import { jobColor, type SceneTraffic } from "@/lib/fabricSceneOverlays";
import { dominantBucket, selectionStates } from "@/lib/fabricSceneRender";
import type { NodeSelection } from "@/lib/selection";
import { fadeColor, mixColor, parseColor, type Rgba } from "@/lib/gl/color";
import {
  RECT_FLOATS,
  CURVE_FLOATS,
  type CurveName,
  type Geometry,
  type Layer,
  type RectName,
} from "@/lib/gl/geometry";

/** Bytes per rectangle: fill, stroke, then stroke width x16, dash, mode, pad x8 + 128. */
export const RECT_BYTES = 12;
/** Bytes per curve: colour, then width factor x32, dash, two spare. */
export const CURVE_BYTES = 8;
export const MODE_NOTCH = 1;

const CLEAR: Rgba = [0, 0, 0, 0];

export function setRect(
  out: Uint8Array,
  i: number,
  fill: Rgba,
  stroke: Rgba = CLEAR,
  width = 0,
  dash = false,
  pad = 0,
  mode = 0,
): void {
  const at = i * RECT_BYTES;
  out.set(fill, at);
  out.set(stroke, at + 4);
  out[at + 8] = Math.min(255, Math.round(width * 16));
  out[at + 9] = dash ? 255 : 0;
  out[at + 10] = mode;
  out[at + 11] = Math.round(pad * 8) + 128;
}

export function setCurve(
  out: Uint8Array,
  i: number,
  color: Rgba,
  widthFactor = 1,
  dash = false,
): void {
  const at = i * CURVE_BYTES;
  out.set(color, at);
  out[at + 4] = Math.min(255, Math.round(widthFactor * 32));
  out[at + 5] = dash ? 255 : 0;
}

export interface PaintInput {
  scene: Scene;
  layout: SceneLayout;
  geo: SceneGeo;
  colors: FabColors;
  states: AppliedStates | null;
  overlay: Overlay | null;
  /** 1 on the nodes of the highlighted job. */
  jobLit: Uint8Array | null;
  traffic: SceneTraffic | null;
}

export interface Painted {
  curves: Record<CurveName, Uint8Array>;
  rects: Record<RectName, Uint8Array>;
}

function leafLitOf(scene: Scene, jobLit: Uint8Array | null): Uint8Array | null {
  if (jobLit === null) return null;
  const out = new Uint8Array(scene.leaves.length);
  for (let n = 0; n < scene.nodes.n; n++) if (jobLit[n] === 1) out[scene.nodes.leaf[n]] = 1;
  return out;
}

function curveBytes(layer: Layer, write: (out: Uint8Array, i: number, id: number) => void) {
  const out = new Uint8Array(layer.n * CURVE_BYTES);
  for (let i = 0; i < layer.n; i++) write(out, i, layer.ids[i]);
  return out;
}

function rectBytes(layer: Layer, write: (out: Uint8Array, i: number, id: number) => void) {
  const out = new Uint8Array(layer.n * RECT_BYTES);
  for (let i = 0; i < layer.n; i++) write(out, i, layer.ids[i]);
  return out;
}

/** How strong an idle link stays under traffic. */
const LOAD_ALPHA = 0.35;

export function paint(geometry: Geometry, input: PaintInput): Painted {
  const { scene, colors, states, overlay, traffic } = input;
  const c = geometry.curves;
  const r = geometry.rects;
  const uplink = parseColor(colors.uplink);
  const global = parseColor(colors.global);
  const cable = parseColor(colors.cable);
  const bg = parseColor(colors.bg);
  const frame = parseColor(colors.frame);
  const border = parseColor(colors.frameBorder);
  const port = parseColor(colors.port);
  const stateRgb = colors.states.map(parseColor);
  const tiers = [parseColor(colors.barLeaf), parseColor(colors.barCell), parseColor(colors.barTop)];
  const ramp = colors.ramp.map(parseColor);
  const jobRgb = new Map<number, Rgba>();
  const jobOf = (id: number): Rgba => {
    let v = jobRgb.get(id);
    if (v === undefined) jobRgb.set(id, (v = parseColor(jobColor(colors, overlay!, id))));
    return v;
  };

  const hot = (v: number): Rgba =>
    ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor(v * ramp.length)))];

  /** A link with traffic: thicker and hotter as it fills, dashed and faint where nothing was read. */
  const loaded = (
    base: Rgba,
    value: number,
    unknown: boolean,
    width: (v: number) => number,
    dashedWidth: number,
    dashedAlpha: number,
  ): [Rgba, number, boolean] =>
    unknown
      ? [fadeColor(base, dashedAlpha), dashedWidth, true]
      : [fadeColor(hot(value), LOAD_ALPHA + (1 - LOAD_ALPHA) * value), width(value), false];

  const ribbons = curveBytes(c.ribbons, (out, i, id) => {
    if (traffic === null) return setCurve(out, i, fadeColor(global, 0.85));
    const own = c.ribbons.data[i * CURVE_FLOATS + 8];
    setCurve(
      out,
      i,
      ...loaded(
        global,
        traffic.ribbonValue[id],
        traffic.ribbonDashed[id] !== 0,
        (v) => (0.9 + ribbonStroke(1) * 2 * v) / own,
        0.7 / own,
        0.4,
      ),
    );
  });
  const pairs = (layer: Layer, base: Rgba, alpha: number) =>
    curveBytes(layer, (out, i, id) => {
      if (traffic === null) return setCurve(out, i, fadeColor(base, alpha));
      const own = layer.data[i * CURVE_FLOATS + 8];
      setCurve(
        out,
        i,
        ...loaded(
          base,
          traffic.pairValue[id],
          traffic.pairDashed[id] !== 0,
          (v) => 0.55 + 1.1 * v,
          0.8 / own,
          0.4,
        ),
      );
    });
  const cables = (layer: Layer, base: Rgba, alpha: number) =>
    curveBytes(layer, (out, i, id) => {
      if (traffic === null) return setCurve(out, i, fadeColor(base, alpha));
      setCurve(
        out,
        i,
        ...loaded(
          base,
          traffic.cableValue[id],
          traffic.cableDashed[id] !== 0,
          (v) => 0.6 + 1.8 * v,
          0.8,
          0.45,
        ),
      );
    });
  const flat = (layer: Layer, color: Rgba) =>
    curveBytes(layer, (out, i) => setCurve(out, i, color));
  const stubs = curveBytes(c.stubs, (out, i, n) => {
    if (traffic?.nodeValue == null || traffic.nodeKnown === null) return setCurve(out, i, cable);
    const v = traffic.nodeValue[n];
    if (traffic.nodeKnown[n] === 0) return setCurve(out, i, fadeColor(cable, 0.5), 0.9, true);
    setCurve(out, i, fadeColor(hot(v), LOAD_ALPHA + (1 - LOAD_ALPHA) * v), (0.8 + 2.2 * v) / 1.1);
  });

  const solidRects = (layer: Layer) =>
    rectBytes(layer, (out, i) => setRect(out, i, frame, border, 1));

  const nodeDim = traffic !== null ? 0.45 : 1;
  const leafBlocks = rectBytes(r.leafBlocks, (out, i, leaf) => {
    const g = scene.leaves[leaf].group;
    const id = overlay?.leafColor?.[g] ?? 0;
    const state = stateRgb[dominantBucket(scene, states, leaf)];
    if (overlay === null) return setRect(out, i, fadeColor(state, nodeDim));
    if (id === 0) return setRect(out, i, fadeColor(state, 0.5 * nodeDim));
    // Far out, a leaf is painted by the job that holds most of it, fuller the bigger its share.
    const share = overlay.leafShare?.[g] ?? 1;
    setRect(out, i, fadeColor(jobOf(id), 0.3 + 0.7 * share));
  });

  const tiles = rectBytes(r.tiles, (out, i, n) => {
    const host = scene.nodes.host[n];
    const code = states === null ? UNKNOWN_BUCKET : states.codes[host];
    const id = overlay?.colors[host] ?? 0;
    let fill = stateRgb[code];
    if (overlay !== null) {
      fill = id === 0 ? fadeColor(fill, 0.45) : jobOf(id);
    }
    setRect(out, i, fadeColor(fill, nodeDim), fadeColor(bg, overlay !== null ? 0.6 : 1), 1);
  });

  return {
    curves: {
      ribbons,
      pairsUpper: pairs(c.pairsUpper, global, 0.4),
      pairsLower: pairs(c.pairsLower, uplink, 0.55),
      cablesUpper: cables(c.cablesUpper, global, 0.6),
      cablesLower: cables(c.cablesLower, uplink, 0.4),
      lanes: flat(c.lanes, cable),
      buses: flat(c.buses, cable),
      trunks: flat(c.trunks, uplink),
      nodeCurves: flat(c.nodeCurves, cable),
      stubs,
    },
    rects: {
      frames: solidRects(r.frames),
      coreBoxes: solidRects(r.coreBoxes),
      hwBlocks: solidRects(r.hwBlocks),
      leafBlocks,
      switches: rectBytes(r.switches, (out, i, s) => {
        const edge = tiers[scene.switches.tier[s]];
        setRect(out, i, mixColor(frame, edge, SWITCH_BODY), edge, 1);
      }),
      ports: rectBytes(r.ports, (out, i) => setRect(out, i, port)),
      tiles,
    },
  };
}

/** Rectangles made on demand, with their bytes. */
export interface Extra {
  layer: Layer;
  bytes: Uint8Array;
}

class Rects {
  private readonly data: number[] = [];
  private readonly ids: number[] = [];
  private readonly styles: Parameters<typeof setRect>[] = [];
  add(
    id: number,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: Rgba,
    stroke: Rgba = CLEAR,
    width = 0,
    dash = false,
    pad = 0,
    mode = 0,
  ): void {
    const i = this.ids.length;
    this.ids.push(id);
    this.data.push(x, y, w, h, 0);
    this.styles.push([new Uint8Array(0), i, fill, stroke, width, dash, pad, mode]);
  }
  build(entity: Layer["entity"]): Extra {
    const bytes = new Uint8Array(this.ids.length * RECT_BYTES);
    for (const s of this.styles) setRect(bytes, s[1], s[2], s[3], s[4], s[5], s[6], s[7]);
    const data = Float32Array.from(this.data);
    return {
      layer: { n: this.ids.length, data, ids: Int32Array.from(this.ids), entity },
      bytes,
    };
  }
}

export interface SelectionRects {
  /** Rings round the selected tiles (the shader sets their width by the zoom). */
  tiles: Extra;
  /** Leaf blocks, then island frames: solid when whole, dashed when partial. */
  leaves: Extra;
  islands: Extra;
}

export function selectionRects(
  scene: Scene,
  layout: SceneLayout,
  geo: SceneGeo,
  colors: FabColors,
  selection: NodeSelection | null,
): SelectionRects {
  const tiles = new Rects();
  const leaves = new Rects();
  const islands = new Rects();
  const st = selectionStates(scene, geo, selection);
  if (st !== null && selection !== null) {
    const ink = parseColor(colors.select);
    for (let n = 0; n < scene.nodes.n; n++) {
      if (!selection.has(scene.nodes.host[n])) continue;
      tiles.add(n, layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H, CLEAR, ink, 1.5, false, 1);
    }
    for (const leaf of scene.leaves) {
      if (st.leaf[leaf.index] === 0) continue;
      const b = geo.leafBlock[leaf.index];
      leaves.add(
        leaf.index,
        b.x0,
        b.y0,
        b.x1 - b.x0,
        b.y1 - b.y0,
        CLEAR,
        ink,
        1.5,
        st.leaf[leaf.index] !== 2,
        2.25,
      );
    }
    for (const f of layout.frames) {
      if (st.island[f.island] === 0) continue;
      islands.add(f.island, f.x, f.y, f.w, f.h, CLEAR, ink, 1.5, st.island[f.island] !== 2, 0.75);
    }
  }
  return {
    tiles: tiles.build("node"),
    leaves: leaves.build("leaf"),
    islands: islands.build("island"),
  };
}

/**
 * Own-job outlines, CRAB marks, planned and forecast nodes and the highlighted job's ring: per tile
 * while the tiles show, per leaf block far out.
 */
export function markRects(input: PaintInput): { tiles: Extra; leaves: Extra } {
  const { scene, layout, geo, colors, overlay, jobLit } = input;
  const tiles = new Rects();
  const leaves = new Rects();
  if (overlay !== null) {
    const planned = parseColor(colors.text2);
    const ahead = parseColor(colors.text);
    const mine = parseColor(colors.mine);
    // Soft, like the hovered path: the job under the pointer is ringed, nothing else changes.
    const hot = mixColor(parseColor(colors.select), parseColor(colors.text), 0.45);
    const ink = fadeColor(parseColor(colors.ink), 0.9);
    const add = (
      to: Rects,
      id: number,
      box: [number, number, number, number],
      flags: [unknown, unknown, unknown, unknown, unknown],
    ) => {
      const [p, a, o, h, crab] = flags;
      if (!(p || a || o || h || crab)) return;
      if (p) to.add(id, ...box, CLEAR, planned, 1.25, true, 1.5);
      if (a) to.add(id, ...box, CLEAR, ahead, 2, true, 2.5);
      if (o) to.add(id, ...box, CLEAR, mine, 1.5, false, 1);
      if (h) to.add(id, ...box, CLEAR, hot, 1.75, false, 2);
      if (crab) to.add(id, ...box, ink, CLEAR, 0, false, 0, MODE_NOTCH);
    };
    for (let n = 0; n < scene.nodes.n; n++) {
      const host = scene.nodes.host[n];
      add(
        tiles,
        n,
        [layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H],
        [
          overlay.expected?.[host],
          overlay.forecast?.[host],
          overlay.outline?.[host],
          jobLit?.[n],
          overlay.crab?.[host],
        ],
      );
    }
    const leafLit = leafLitOf(scene, jobLit);
    for (const leaf of scene.leaves) {
      const g = leaf.group;
      const b = geo.leafBlock[leaf.index];
      add(
        leaves,
        leaf.index,
        [b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0],
        [
          overlay.leafExpected?.[g],
          overlay.leafForecast?.[g],
          overlay.leafMine?.[g],
          leafLit?.[leaf.index],
          overlay.leafCrab?.[g],
        ],
      );
    }
  }
  return { tiles: tiles.build("node"), leaves: leaves.build("leaf") };
}

export { RECT_FLOATS };
