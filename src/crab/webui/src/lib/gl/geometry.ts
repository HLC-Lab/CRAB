// The static instances of the map, built once per bundle from the scene, its layout and geometry:
// one rectangle per tile, switch, port, frame and block, one curve per ribbon, pair, cable, lane and
// stub. World units. `ids` ties an instance back to the thing it draws, so the colours and the lit
// path (both dynamic) can be written without touching the geometry again. Pure.

import { linkPieces, pieceTone, type Route } from "@/lib/fabricSceneLink";
import type { SceneGeo } from "@/lib/fabricSceneGeo";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import { pairStroke, ribbonStroke } from "@/lib/fabricSceneLod";
import { CABLE_LEAF_SPINE, type Scene } from "@/lib/fabricSceneModel";

/** What an instance's id counts. */
export type Entity =
  "none" | "ribbon" | "pair" | "cable" | "lane" | "block" | "node" | "sw" | "leaf" | "island";

/** Floats per rectangle: x, y, w, h, and the screen width (world units) that lets it show. */
export const RECT_FLOATS = 5;
/**
 * Floats per curve: four control points, the width in css px, the rectangle it is clipped to, and
 * its tone (see `pieceTone`).
 */
export const CURVE_FLOATS = 14;

export interface Layer {
  n: number;
  data: Float32Array;
  ids: Int32Array;
  entity: Entity;
}

class Builder {
  private readonly data: number[] = [];
  private readonly ids: number[] = [];
  constructor(private readonly entity: Entity) {}
  add(id: number, ...floats: number[]): void {
    this.ids.push(id);
    this.data.push(...floats);
  }
  build(): Layer {
    return {
      n: this.ids.length,
      data: Float32Array.from(this.data),
      ids: Int32Array.from(this.ids),
      entity: this.entity,
    };
  }
}

export type CurveName =
  | "ribbons"
  | "pairsUpper"
  | "pairsLower"
  | "cablesUpper"
  | "cablesLower"
  | "lanes"
  | "buses"
  | "trunks"
  | "nodeCurves"
  | "stubs";

export type RectName =
  "frames" | "coreBoxes" | "hwBlocks" | "leafBlocks" | "switches" | "ports" | "tiles";

export interface Geometry {
  curves: Record<CurveName, Layer>;
  rects: Record<RectName, Layer>;
}

const NO_CLIP = [0, 0, 0, 0];

/** An S-curve that leaves and arrives vertically (a cable). */
function sCurve(
  b: Builder,
  id: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  w: number,
  clip = NO_CLIP,
  route: Route | null = null,
) {
  // A routed link is several instances of one id: colour and lit state follow the id.
  const pieces = linkPieces(x1, y1, x2, y2, route);
  pieces.forEach((piece, i) => b.add(id, ...piece, w, ...clip, pieceTone(i, pieces.length)));
}

/** A straight run as a cubic with evenly spaced control points. */
function line(b: Builder, id: number, x1: number, y1: number, x2: number, y2: number, w: number) {
  const dx = (x2 - x1) / 3;
  const dy = (y2 - y1) / 3;
  b.add(id, x1, y1, x1 + dx, y1 + dy, x2 - dx, y2 - dy, x2, y2, w, ...NO_CLIP, 0);
}

export function buildGeometry(scene: Scene, layout: SceneLayout, geo: SceneGeo): Geometry {
  const clipOf = (island: number) => {
    if (island < 0) return NO_CLIP;
    const r = geo.islandRect[island];
    return [r.x0, r.y0, r.x1, r.y1];
  };

  const ribbons = new Builder("ribbon");
  const groups = Math.max(1, scene.coreGroups);
  for (const r of layout.ribbons) {
    const at = geo.ribbonAt[r.island * groups + r.group];
    sCurve(ribbons, at, r.x1, r.y1, r.x2, r.y2, ribbonStroke(r.count), NO_CLIP, r.route);
  }

  const pairsUpper = new Builder("pair");
  const pairsLower = new Builder("pair");
  const p = geo.pair;
  for (let i = 0; i < scene.pairs.n; i++) {
    const lower = scene.pairs.kind[i] === CABLE_LEAF_SPINE;
    sCurve(
      lower ? pairsLower : pairsUpper,
      i,
      p.x1[i],
      p.y1[i],
      p.x2[i],
      p.y2[i],
      pairStroke(scene.pairs.count[i]),
      clipOf(scene.pairs.island[i]),
      p.route[i],
    );
  }

  const cablesUpper = new Builder("cable");
  const cablesLower = new Builder("cable");
  const c = layout.cables;
  for (let i = 0; i < scene.cables.n; i++) {
    const lower = scene.cables.kind[i] === CABLE_LEAF_SPINE;
    sCurve(
      lower ? cablesLower : cablesUpper,
      i,
      c.x1[i],
      c.y1[i],
      c.x2[i],
      c.y2[i],
      1,
      clipOf(scene.cables.island[i]),
      layout.cableRoute[i],
    );
  }

  const lanes = new Builder("lane");
  for (let q = 0; q < geo.lanes.n; q++)
    line(lanes, q, geo.lanes.x[q], geo.lanes.y1[q] + 4, geo.lanes.x[q], geo.lanes.y2[q], 1.2);

  const buses = new Builder("block");
  const trunks = new Builder("block");
  const hwBlocks = new Builder("leaf");
  layout.blocks.forEach((b, i) => {
    const x0 = Math.min(b.busX1, b.trunkX);
    const x1 = Math.max(b.busX2, b.trunkX);
    if (x1 > x0) line(buses, i, x0, b.busY, x1, b.busY, 1.2);
    line(trunks, i, b.trunkX, b.trunkY1, b.trunkX, b.trunkY2, 2.4);
    hwBlocks.add(b.leaf, b.x, b.y, b.w, b.h, 0);
  });

  const nodeCurves = new Builder("node");
  const stubs = new Builder("node");
  const w = layout.nodeWires;
  for (const leaf of scene.leaves) {
    if (leaf.switchId < 0) continue;
    for (let k = geo.leafCable[leaf.index]; k < geo.leafCable[leaf.index + 1]; k++) {
      const node = scene.nodeCables.node[k];
      if (leaf.blocks.length === 0)
        nodeCurves.add(
          node,
          w.sx[k],
          w.sy[k],
          w.sx[k],
          w.sy[k] + 7,
          w.gx[k],
          w.sy[k] + 1,
          w.gx[k],
          w.sy[k] + 8,
          1.1,
          ...NO_CLIP,
          0,
        );
    }
  }
  for (let n = 0; n < scene.nodes.n; n++) {
    const k = geo.nodeCableOf[n];
    if (k >= 0) line(stubs, n, w.gx[k], w.ty[k], w.tx[k], w.ty[k], 1.1);
  }

  const frames = new Builder("island");
  for (const f of layout.frames) frames.add(f.island, f.x, f.y, f.w, f.h, 0);
  const coreBoxes = new Builder("none");
  for (const b of layout.coreBoxes) coreBoxes.add(-1, b.x, b.y, b.w, b.h, 0);

  const leafBlocks = new Builder("leaf");
  for (const leaf of scene.leaves) {
    const r = geo.leafBlock[leaf.index];
    leafBlocks.add(leaf.index, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 0);
  }

  const switches = new Builder("sw");
  const ports = new Builder("sw");
  const { sw } = layout;
  for (let s = 0; s < scene.switches.n; s++) {
    switches.add(s, sw.x[s], sw.y[s], sw.w[s], sw.h[s], 0);
    const up = scene.switches.up[s];
    const dn = scene.switches.dn[s];
    const pw = Math.min(0.45, (sw.w[s] / Math.max(up, dn, 1)) * 0.5);
    for (let j = 0; j < up; j++)
      ports.add(s, sw.x[s] + (sw.w[s] * (j + 0.5)) / up - pw / 2, sw.y[s] - 0.9, pw, 0.9, sw.w[s]);
    for (let j = 0; j < dn; j++)
      ports.add(
        s,
        sw.x[s] + (sw.w[s] * (j + 0.5)) / dn - pw / 2,
        sw.y[s] + sw.h[s],
        pw,
        0.9,
        sw.w[s],
      );
  }

  const tiles = new Builder("node");
  for (let n = 0; n < scene.nodes.n; n++)
    tiles.add(n, layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H, 0);

  return {
    curves: {
      ribbons: ribbons.build(),
      pairsUpper: pairsUpper.build(),
      pairsLower: pairsLower.build(),
      cablesUpper: cablesUpper.build(),
      cablesLower: cablesLower.build(),
      lanes: lanes.build(),
      buses: buses.build(),
      trunks: trunks.build(),
      nodeCurves: nodeCurves.build(),
      stubs: stubs.build(),
    },
    rects: {
      frames: frames.build(),
      coreBoxes: coreBoxes.build(),
      hwBlocks: hwBlocks.build(),
      leafBlocks: leafBlocks.build(),
      switches: switches.build(),
      ports: ports.build(),
      tiles: tiles.build(),
    },
  };
}

/** World units between neighbouring cables of an island: how crowded a layer of links is. */
export function linkSpacing(scene: Scene, geo: SceneGeo, count: number): number {
  const n = Math.max(1, scene.islands.length);
  let width = 0;
  for (let i = 0; i < scene.islands.length; i++)
    width += geo.islandRect[i].x1 - geo.islandRect[i].x0;
  return width / n / Math.max(1, count / n);
}

/** Thin links far out read as a calm bundle: alpha falls as they crowd within a pixel or two. */
export function densityAlpha(spacingPx: number): number {
  return Math.max(0.3, Math.min(1, Math.sqrt(spacingPx / 1.5)));
}
