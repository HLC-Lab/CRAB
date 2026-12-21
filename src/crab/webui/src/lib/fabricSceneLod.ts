// The levels of detail of the scene map, chosen by the width of one node tile on screen (`tw`, css
// px). A level fades in and out over a x1.3 zoom change (a smoothstep on the log scale), so one
// level never replaces another in a single frame. Pure: no canvas.
//
//   A  tw < 4.5       islands, core boxes, island-to-core-group ribbons
//   B  4.5 to 13      switch glyphs, one curve per pair of switches
//   C  13 to 34       every cable, ports, lanes and stubs, tiles with edges
//   D  34 to 110      glyph of the state in each tile, node names from 52
//   E  110 and up     the inside of the node, in the tile: sockets, NUMA cells, GPUs, NICs and the
//                     memory strip from 110 (E1); cores, NVLink, PCIe, wires to the leaf, disks and
//                     text from 240 (E2)

export const T_B = 4.5;
export const T_C = 13;
export const T_D = 34;
export const T_NAME = 52;
export const T_E1 = 110;
export const T_E2 = 240;
/** Each level crossfades over a zoom change of this factor (about one wheel notch). */
export const CROSSFADE = 1.3;

export type Level = "A" | "B" | "C" | "D" | "E";

/** 0 below `edge / sqrt(XF)`, 1 above `edge * sqrt(XF)`, a smoothstep of the log scale between. */
export function fade(tw: number, edge: number): number {
  if (tw <= 0) return 0;
  const x = Math.log(tw / edge) / Math.log(CROSSFADE) + 0.5;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x * x * (3 - 2 * x);
}

export interface LodWeights {
  /** Ribbons of an island to a core group. */
  A: number;
  /** One curve per pair of switches. */
  B: number;
  /** Single cables. */
  C: number;
  /** Tile sketch: the state glyph. */
  D: number;
  /** The state glyph as drawn: it gives way to the interior as that comes in. */
  stateGlyph: number;
  /** The inside of the node: sockets, NUMA cells, GPUs, NICs, memory (E1); cores, links, text (E2). */
  E1: number;
  E2: number;
  /** Node tiles, drawn from the first levels as small squares. */
  tile: number;
  /** Tile outline and the lanes of the cables. */
  tileEdge: number;
  lane: number;
  stub: number;
  glyph: number;
  name: number;
  /** The coarse block of a leaf's tiles: strong far out, a faint backing while the tiles are small. */
  block: number;
}

export function lodWeights(tw: number): LodWeights {
  const b = fade(tw, T_B);
  const c = fade(tw, T_C);
  const tile = fade(tw, T_B * 0.85);
  const tileEdge = fade(tw, T_C);
  const d = fade(tw, T_D);
  const e1 = fade(tw, T_E1);
  return {
    A: 1 - b,
    B: b * (1 - c),
    C: c,
    D: d,
    stateGlyph: d * (1 - e1),
    E1: e1,
    E2: fade(tw, T_E2),
    tile,
    tileEdge,
    lane: fade(tw, T_B),
    stub: fade(tw, T_C * 0.8),
    glyph: fade(tw, 0.6),
    name: fade(tw, T_NAME),
    // Mid zoom must not look empty between the columns: the block stays as a backing under the tiles
    // until they are big enough to be seen one by one.
    block: 1 - tile + tile * 0.28 * (1 - tileEdge),
  };
}

/** The level that dominates at this tile width. */
export function levelOf(tw: number): Level {
  if (tw < T_B) return "A";
  if (tw < T_C) return "B";
  if (tw < T_D) return "C";
  return tw < T_E1 ? "D" : "E";
}

/** Stroke width of a bundle of `count` cables between two switches, in css px (level B). */
export function pairStroke(count: number): number {
  return Math.min(3, 0.55 + 0.3 * Math.sqrt(count));
}

/** Stroke width of an island-to-core-group ribbon, in css px (level A). */
export function ribbonStroke(count: number): number {
  return Math.min(6, 0.9 + Math.floor(count / 8) * 1.2);
}
