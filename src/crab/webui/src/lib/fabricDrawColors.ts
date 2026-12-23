// Palette, state glyphs and the data the drawing takes: the colours read from the page's custom
// properties, the optional job overlay and cable load, and the frame `drawFabric` is given.

import { type AppliedStates, type FabricIndex } from "@/lib/fabricIndex";
import type { FabricLayout } from "@/lib/fabricLayout";
import type { HoverTarget } from "@/lib/fabricMapHit";
import type { View } from "@/lib/fabricMapView";
import type { NodeSelection } from "@/lib/selection";

export interface FabColors {
  bg: string;
  frame: string;
  frameBorder: string;
  frameHot: string;
  barTop: string;
  barCell: string;
  barLeaf: string;
  port: string;
  uplink: string;
  cable: string;
  local: string;
  global: string;
  /** A global link at rest, when no group is hovered or selected: faint. */
  globalQuiet: string;
  torus: string;
  select: string;
  hover: string;
  ink: string;
  mine: string;
  text: string;
  text2: string;
  text3: string;
  /** One colour per state bucket, then one for "no state". */
  states: string[];
  /** Cable load, low to high: one hue, never red (`--fab-load-0` ..). */
  ramp: string[];
  /** The job colours by colour id: [0] is unused, then as `--fab-job-N` (see `jobOverlay.ts`). */
  jobs: string[];
  mono: string;
}

export const DEFAULT_COLORS: FabColors = {
  bg: "#0c0d12",
  frame: "#131521",
  frameBorder: "#2f3450",
  frameHot: "#5a6395",
  barTop: "#a0a8c8",
  barCell: "#7a84b4",
  barLeaf: "#56608f",
  port: "#c4cbef",
  uplink: "rgba(150, 160, 224, 0.62)",
  cable: "rgba(160, 168, 200, 0.42)",
  local: "rgba(160, 168, 200, 0.4)",
  global: "rgba(200, 206, 232, 0.6)",
  globalQuiet: "rgba(200, 206, 232, 0.12)",
  torus: "rgba(160, 168, 200, 0.55)",
  select: "#ff6b8a",
  hover: "#eceef6",
  ink: "#0c0d12",
  mine: "#f0a0b4",
  text: "#eceef6",
  text2: "#a0a8c8",
  text3: "#8a92b0",
  states: [
    "#009e73",
    "#e69f00",
    "#3a8fd6",
    "#9b7fe0",
    "#d55e00",
    "#cc79a7",
    "#5b6385",
    "#8a92b0",
    "#2f3556",
  ],
  ramp: ["#6d4829", "#86501f", "#ad631a", "#d27616", "#f08a14", "#ffa21f"],
  jobs: [
    "",
    "#56b4e9",
    "#e69f00",
    "#f0e442",
    "#e0661c",
    "#d98cb8",
    "#74d68a",
    "#ffffff",
    "#5d6383",
    "#5d6383",
    "#5d6383",
    "#5d6383",
    "#5d6383",
    "#5d6383",
  ],
  mono: 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, monospace',
};

const STATE_TOKENS = [
  "idle",
  "mixed",
  "allocated",
  "reserved",
  "drained",
  "down",
  "off",
  "other",
  "unknown",
];

/** Read the palette from the page's custom properties; a missing one keeps its default. */
/** The share of the tier colour in a switch's body; its edge has all of it. */
export const SWITCH_BODY = 0.45;

export function readColors(get: (name: string) => string): FabColors {
  const d = DEFAULT_COLORS;
  const pick = (name: string, fallback: string) => get(name).trim() || fallback;
  return {
    bg: pick("--bg", d.bg),
    frame: pick("--bg1", d.frame),
    frameBorder: pick("--border", d.frameBorder),
    frameHot: pick("--fab-frame-hot", d.frameHot),
    barTop: pick("--fab-bar-top", d.barTop),
    barCell: pick("--fab-bar-cell", d.barCell),
    barLeaf: pick("--fab-bar-leaf", d.barLeaf),
    port: pick("--fab-port", d.port),
    uplink: pick("--fab-uplink", d.uplink),
    cable: pick("--fab-cable", d.cable),
    local: pick("--fab-local", d.local),
    global: pick("--fab-global", d.global),
    globalQuiet: pick("--fab-global-quiet", d.globalQuiet),
    torus: pick("--fab-torus", d.torus),
    select: pick("--fab-select", d.select),
    hover: pick("--fab-hover", d.hover),
    ink: pick("--fab-ink", d.ink),
    mine: pick("--fab-mine", d.mine),
    text: pick("--text", d.text),
    text2: pick("--text2", d.text2),
    text3: pick("--text3", d.text3),
    states: STATE_TOKENS.map((name, i) => pick(`--fab-${name}`, d.states[i])),
    ramp: d.ramp.map((color, i) => pick(`--fab-load-${i}`, color)),
    jobs: d.jobs.map((color, i) =>
      i === 0 ? "" : pick(i === d.jobs.length - 1 ? "--fab-job-other" : `--fab-job-${i}`, color),
    ),
    mono: pick("--mono", d.mono),
  };
}

/** The glyph each state bucket carries inside its chip, for the key and the hover card. */
export const STATE_GLYPHS = ["○", "◐", "●", "◆", "╱", "✕", "−", "?", "·"];

export interface Overlay {
  /** Colour id per node; 0 is no colour (the node keeps its state colour). */
  colors: Uint16Array;
  /** Shade per node (0, 1 darker, 2 lighter): neighbouring jobs of one colour are told apart. */
  shade?: Uint8Array;
  /** 1 on the nodes that run more than one job, marked on their tile. */
  shared?: Uint8Array;
  /** 1 on the nodes of the job or user pointed at in the jobs rail: drawn brighter. */
  focus?: Uint8Array;
  /** Nonzero draws a ring in the "mine" colour round the node. */
  outline?: Uint8Array;
  /** Per node: 1 on the nodes of a job CRAB submitted (`crab_` name), marked on the map. */
  crab?: Uint8Array;
  /** Per group index (leaves only): 1 on the leaves that hold a node of a CRAB job. */
  leafCrab?: Uint8Array;
  /** CSS colour per id; without it the theme's job palette (`FabColors.jobs`) is used. */
  palette?: string[];
  /**
   * The hovered job: its nodes (1 = in the job) and the leaves it touches (per group index). The
   * rest of the map is dimmed, and `curves` join the parts of a job that spans several groups.
   */
  highlight?: Highlight | null;
  /** Per node: 1 on the planned nodes of pending jobs, drawn dashed. */
  expected?: Uint8Array;
  /**
   * Per node, and per group index for the leaves that hold one: 1 on the nodes Slurm would give a
   * job shape the visitor asked about ("where would it land?"), drawn dashed in the text colour.
   */
  forecast?: Uint8Array;
  leafForecast?: Uint8Array;
  /**
   * Per group index (leaves only): the colour id of the job that holds most of the leaf, the share
   * of the leaf's nodes it holds, whether the leaf has nodes of your own jobs, and whether it has
   * planned nodes of a pending job. Drawn where a node is too small to show by itself.
   */
  leafColor?: Uint16Array;
  leafShare?: Float32Array;
  leafMine?: Uint8Array;
  leafExpected?: Uint8Array;
}

export interface Curve {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Highlight {
  nodes: Uint8Array;
  /** Per group index: 1 on the leaves that hold a node of the job. */
  leaves: Uint8Array;
  /** World coordinates, from the biggest part of the job to each other part. */
  curves: Curve[];
}

export interface CableLoad {
  /** 0..1 per `layout.cables` entry. */
  value: Float32Array;
  /** Nonzero: drawn dashed, because there is no data for the cable (a cable at zero is solid and thin). */
  dashed: Uint8Array;
  /** Per node, 0..1: the load of the node's own cable. Absent: node cables are drawn plainly. */
  node?: Float32Array;
  /** Per node: nonzero when `node` holds data; the cables of the others are dashed. */
  nodeKnown?: Uint8Array;
}

export interface DrawFrame {
  layout: FabricLayout;
  index: FabricIndex;
  view: View;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
  dpr: number;
  colors: FabColors;
  states: AppliedStates | null;
  selection: NodeSelection | null;
  hover: HoverTarget | null;
  overlay?: Overlay | null;
  cableLoad?: CableLoad | null;
  /** The drag box in pixels. */
  box?: { x0: number; y0: number; x1: number; y1: number } | null;
}
