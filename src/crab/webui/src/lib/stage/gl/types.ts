// What the controller hands the painter. Sizes are css px unless a field says world units (the
// layout's). Colours are CSS strings, so the page's theme tokens go in as they are.

import type { FacePart, FaceTone, Rect } from "@/lib/stage/types";

/** Screen css px = world * k + (x, y). */
export interface StageView {
  x: number;
  y: number;
  k: number;
}

/** How far the cables of each tier have opened, 0..1. `linkWeights` (levels.ts) makes them. */
export interface LinkWeights {
  /** Leaf to core and spine to core: trunks opened into switch pairs, then pairs onto ports. */
  corePair: number;
  corePort: number;
  /** The same two steps for the cables inside an island. */
  localPair: number;
  localPort: number;
  /** How much of the node cables shows: none while a tile is a speck. */
  drops: number;
}

/** A frame round something, on top of everything. */
export interface StageOutline extends Rect {
  /** `hover`: what the pointer is on. `selected`: part of the selection. `marquee`: a box drag. */
  kind: "hover" | "selected" | "marquee";
}

/** `auto`: a node opens when it fills the stage; `on`: as soon as its inside can be read. */
export type InternalsMode = "auto" | "on";

export interface StageFrame {
  view: StageView;
  width: number;
  height: number;
  dpr: number;
  weights: LinkWeights;
  outlines: readonly StageOutline[];
  /** A grid's links from the node pointed at, `LINK_VALUES` numbers a piece (see grid.ts). */
  links?: readonly number[];
  internals: InternalsMode;
  /** Lit core cables take their core group's hue (an island is pointed at). */
  hues: boolean;
  /** Parts of one open node that are pointed at, by `FacePart.id`: the rest of its inside dims. */
  part: { node: number; ids: ReadonlySet<string> } | null;
}

/** Where the painter gets what is inside a tile. */
export interface FaceProvider {
  /** The closed tile of a node at this width. The same array comes back for the same input. */
  face(node: number, tileCssPx: number): FacePart[];
  /** The open tile, or null while the node's inside is not known: the face stays. */
  inside(node: number, tileCssPx: number): FacePart[] | null;
}

export type LabelTone = "text" | "soft" | "accent";

/** A string over the map. Names are drawn in the frame they appear; detail lines may follow. */
export interface StageLabel {
  text: string;
  /** Anchor, in world units; in css px of the stage with `screen`. */
  x: number;
  y: number;
  screen?: boolean;
  /** Offset from the anchor, css px. */
  dx?: number;
  dy?: number;
  align: "left" | "center" | "right";
  /** Which line of the text box sits on the anchor. */
  baseline: "top" | "middle" | "bottom";
  /** Css px; taken down to the nearest step of 11, 13, 16, 20, 26, 34. */
  size: number;
  strong: boolean;
  font: "ui" | "mono";
  tone: LabelTone;
  /** Cut with an ellipsis past this many css px; dropped when not even two letters fit. */
  max?: number;
  /** A plate of the background behind it, for text over cables. */
  plate?: boolean;
  /** A second line, not a name. */
  detail?: boolean;
}

export interface StageTheme {
  bg: string;
  /** Island and core group frames. */
  frame: string;
  frameLine: string;
  bar: string;
  barLine: string;
  switch: string;
  switchLine: string;
  text: string;
  soft: string;
  /** Lit cables and switches. */
  accent: string;
  /** The thing under the pointer. */
  self: string;
  chosen: string;
  cable: string;
  /** Traffic: load 0, 0.5 and 1. */
  load: [string, string, string];
  /** Traffic not known: drawn dashed. */
  unknown: string;
  /** One hue per core group, taken in turn. */
  hues: readonly string[];
  face: Record<FaceTone, string>;
  /** How far the rest steps back while something is lit, 0..1. */
  dim: number;
  fontUi: string;
  fontMono: string;
}
