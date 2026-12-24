// What the parts of the map agree on. `StageLayout` is plain geometry in world units, made once per
// scene and stage shape; the picker, the painter and the labels only read it. The camera, the hover
// and the zoom never change it: they are uniforms and one small byte texture.

import type { Scene } from "@/lib/fabricSceneModel";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Rectangles as columns, one per thing. */
export interface Rects {
  n: number;
  x: Float32Array;
  y: Float32Array;
  w: Float32Array;
  h: Float32Array;
}

/**
 * One end of every cable, three times: at the trunk of its two groups, at the middle of its two
 * switches, and on its own port. The painter blends them by zoom, so a trunk opens into its cables.
 */
export interface CableEnds {
  trunkX: Float32Array;
  trunkY: Float32Array;
  pairX: Float32Array;
  pairY: Float32Array;
  portX: Float32Array;
  portY: Float32Array;
}

/** A line of cables drawn as one where every one of them reaches everything on the bar. */
export interface Bar extends Rect {
  /** `spine`: under the spines of island `of`; `core`: under core group `of`. */
  kind: "spine" | "core";
  of: number;
}

/** The cables between two groups, as one. */
export interface Trunk {
  island: number;
  /** Core group. */
  group: number;
  /** How many cables it stands for: the sum of the cables whose `trunk` is this one. */
  count: number;
}

export interface StageLayout {
  bounds: Rect;
  /** Size of every node tile. */
  tileW: number;
  tileH: number;
  /** By scene node. */
  nodes: { x: Float32Array; y: Float32Array };
  /** By switch id: core, spine and leaf switches, all real boxes. */
  switches: Rects;
  /** By leaf: the switch, its nodes and half the gap to the next leaf. Leaves of an island tile it. */
  leaves: Rects;
  /** By island: the frame with its spines, leaves and title. */
  islands: Rects;
  /** By core group: the frame around its switches. Empty without a core. */
  cores: Rects;
  /** Hardware blocks of a small cluster, by `SceneBlock` in leaf order. */
  blocks: Rects;
  /** Nested frames above the islands, parents first; absent without any. */
  frames?: Rects;
  bars: Bar[];
  trunks: Trunk[];
  /** By scene cable. `lower` is the end at the lower switch. */
  cables: {
    lower: CableEnds;
    upper: CableEnds;
    /**
     * Down the tray: the x of the vertical lane the cable takes past the leaves above its own, for the
     * blend `trunk / pair / port`, and the y where the lane starts (its curve to the upper switch
     * ends there). NaN: a plain curve from end to end.
     */
    laneTrunkX: Float32Array;
    lanePortX: Float32Array;
    laneY: Float32Array;
    /** Index into `trunks`, or -1 for a cable inside an island. */
    trunk: Int32Array;
    /**
     * Optional free handles of the cable's curve, 4 world units per cable: from the upper end, then
     * from the other end of its first curve. All zero, or no array: it leaves and arrives upright.
     */
    bend?: Float32Array;
  };
  /** By scene node cable: port on the leaf switch, lane beside the tile, anchor on the tile. */
  drops: {
    portX: Float32Array;
    portY: Float32Array;
    laneX: Float32Array;
    tileX: Float32Array;
    tileY: Float32Array;
  };
  /** By island: 1 when it is drawn upside down, over the mesh bar. */
  flipped: Uint8Array;
  /** Css px the fit leaves free above the bounds for titles. */
  headroom: number;
  /** A tile is never fitted wider than this many css px. */
  fitTilePx: number;
  /**
   * Set when the groups stand on a ring with a chord between every two (see layoutRing): the middle
   * of the ring, and `calm` when the chords are too many to be told apart at rest.
   */
  ring?: { calm: boolean; x: number; y: number };
}

export type LayoutStage = (scene: Scene, aspect: number) => StageLayout;

/** What the pointer can pick, by zoom: the big things first. */
export type Tier = "machine" | "island" | "node" | "part";

/**
 * How bright each thing is. While anything is lit, 0 is drawn dimmed; 1 keeps its rest colours, 2 is
 * lit as part of a path, 3 is the thing itself, 4 is selected. One byte a thing, uploaded as one
 * small texture when the hover, the selection or a job changes.
 */
export interface Lit {
  /** Something is lit: everything at 0 is drawn dimmed. */
  any: boolean;
  node: Uint8Array;
  sw: Uint8Array;
  cable: Uint8Array;
  drop: Uint8Array;
  island: Uint8Array;
  core: Uint8Array;
}
export const REST = 0;
export const KEPT = 1;
export const PATH = 2;
export const SELF = 3;
export const CHOSEN = 4;

/** What fills the tiles: one RGBA per node, and one load (0 to 1, NaN: unknown) per cable. */
export interface Paint {
  /** Fill of each tile, 4 bytes a node. */
  node: Uint8Array;
  /** Traffic mode only. */
  load: Float32Array | null;
  /** Load of each node's own cable, traffic mode only. */
  dropLoad: Float32Array | null;
}

/**
 * A piece of a node's face or inside, in tile units: 0..1 across the tile, 0..1 down it. Parts are
 * painted in array order. A text's `y` is the middle of its line, `x` the edge `align` names, and
 * `size` its font size. A box outline and a wire are never thinner than 1 css px.
 */
export type FacePart =
  | {
      type: "box";
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
      /** Names of the palette, not colours: `Palette` turns them into the theme's. */
      fill: FaceTone;
      line: FaceTone | null;
      /** Corner radius as a share of the tile's height. */
      r: number;
    }
  | {
      type: "wire";
      id: string;
      /** Corners of the line, x and y in turn. Right angles; the painter rounds them. */
      points: number[];
      tone: FaceTone;
      /** Width as a share of the tile's height; never drawn under 1 css px. */
      w: number;
      dashed: boolean;
    }
  | {
      type: "text";
      id: string;
      text: string;
      x: number;
      y: number;
      /** Height of the text as a share of the tile's height. Hidden while that is under 11 css px. */
      size: number;
      align: "left" | "center" | "right";
      tone: FaceTone;
      font: "ui" | "mono";
      strong: boolean;
      /** The text is cut with an ellipsis past this share of the tile's width. */
      max: number;
      /** An open node's words: they fade in with the rest of the sheet, never hidden by size. */
      keep?: boolean;
    };

export type FaceTone =
  | "panel"
  | "well"
  | "edge"
  | "text"
  | "soft"
  | "state"
  | "cpu"
  | "memory"
  | "gpu"
  | "nvlink"
  | "nic"
  | "net"
  | "pcie";

/** A rectangle in the map's own pixels: where a node's tile stands on screen. */
export interface ZoomBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
