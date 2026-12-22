// The levels of detail of the scene map, chosen by the width of one node tile on screen (`tw`, css
// px). A level fades in and out over a x1.3 zoom change (a smoothstep on the log scale), so one
// level never replaces another in a single frame. Pure: no canvas.
//
//   A  tw < 4.5       islands, core boxes, island-to-core-group ribbons
//   B  4.5 to 13      switch glyphs, one curve per pair of switches
//   C  13 to 34       every cable, ports, lanes and stubs, tiles with edges
//   D  34 to 110      glyph of the state in each tile, node names from 52
//   E  110 and up     the node as a card: name, state, one line of hardware
//
// The inside of the node (a wiring diagram in the tile) is not a level of the tile's width alone: it
// comes in when one node nearly fills the stage, or from 220 px wide with the switch `on`
// (`internalsWeight`).

import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";

export const T_B = 4.5;
// Links to the core are long and many: they stay bands of an island until the view is well inside
// the machine, then one curve per switch pair, and single cables only near a node.
export const T_UPPER_B = 24;
export const T_UPPER_C = 56;
export const T_C = 13;
export const T_D = 34;
/** Drained and down nodes carry their mark from here, so colour is not the only sign. */
export const T_FAULT = 9;
export const T_NAME = 52;
export const T_E1 = 110;
/** A large cluster's tiles turn into cards from here; a small cluster's from `T_D`. */
export const T_CARD = 100;
/** With internals `on`, the crossfade is centred here: a tile 220 px wide shows them in full. */
export const T_INTERNALS_ON = 190;
/** With internals `auto`, the tile's height as a share of the stage's. */
export const INTERNALS_SHARE = 0.45;

export type InternalsMode = "auto" | "on";

/** The size of the stage and the state of the "Internals" switch. */
export interface Stage {
  width: number;
  height: number;
  internals?: InternalsMode;
}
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
  /** The same three for the links to the core. */
  uA: number;
  uB: number;
  uC: number;
  /** Tile sketch: the state glyph. */
  D: number;
  /** The state glyph as drawn: it gives way to the card and to the interior. */
  /** The same glyph on drained and down nodes, shown from much further out. */
  faultGlyph: number;
  stateGlyph: number;
  /** A large cluster's card; a small cluster's card starts at `D`. */
  card: number;
  /** The inside of the node (E1) and, once the tile is wide enough, its words (E2). */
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

/**
 * How strongly the internals show for a tile `tw` css px wide on a `stageW` x `stageH` stage, 0 to 1
 * with a short crossfade. `auto`: when the tile's height is 45% of the stage's (less on a narrow
 * stage, where the width stops the camera first). `on`: also from a tile 220 px wide.
 */
export function internalsWeight(
  tw: number,
  stageW: number,
  stageH: number,
  mode: InternalsMode,
): number {
  const share = Math.min(INTERNALS_SHARE * stageH, (0.75 * stageW * TILE_H) / TILE_W);
  const auto = fade((tw * TILE_H) / TILE_W, share);
  return mode === "on" ? Math.max(auto, fade(tw, T_INTERNALS_ON)) : auto;
}

/** Without a `stage` the internals weight is the earliest one any stage could give. */
export function lodWeights(tw: number, stage?: Stage): LodWeights {
  const b = fade(tw, T_B);
  const c = fade(tw, T_C);
  const ub = fade(tw, T_UPPER_B);
  const uc = fade(tw, T_UPPER_C);
  const tile = fade(tw, T_B * 0.85);
  const tileEdge = fade(tw, T_C);
  const d = fade(tw, T_D);
  const card = fade(tw, T_CARD);
  const e1 = stage
    ? internalsWeight(tw, stage.width, stage.height, stage.internals ?? "auto")
    : fade(tw, T_INTERNALS_ON);
  return {
    A: 1 - b,
    B: b * (1 - c),
    C: c,
    uA: 1 - ub,
    uB: ub * (1 - uc),
    uC: uc,
    D: d,
    stateGlyph: d * (1 - Math.max(card, e1)),
    faultGlyph: fade(tw, T_FAULT) * (1 - Math.max(card, e1)),
    card,
    E1: e1,
    E2: e1 * fade(tw, 360),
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
  return Math.min(5, Math.max(1, 0.4 * Math.sqrt(count)));
}
