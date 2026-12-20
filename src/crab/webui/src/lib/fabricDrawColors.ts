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
  /** Cable load, low to high. */
  ramp: string[];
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
    "#242840",
  ],
  ramp: ["#3b4a8a", "#4a78c9", "#4fc9c0", "#ecc94b", "#f56565"],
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
    mono: pick("--mono", d.mono),
  };
}

/** The glyph each state bucket carries inside its chip, for the key and the hover card. */
export const STATE_GLYPHS = ["○", "◐", "●", "◆", "╱", "✕", "−", "?", "·"];

export interface Overlay {
  /** Colour id per node; 0 is no colour (the node keeps its state colour). */
  colors: Uint16Array;
  /** Nonzero draws a ring in the "mine" colour round the node. */
  outline?: Uint8Array;
  /** CSS colour per id; ids past the end get a generated hue. */
  palette?: string[];
}

export interface CableLoad {
  /** 0..1 per `layout.cables` entry. */
  value: Float32Array;
  /** Nonzero: drawn dashed, as an estimate rather than a measurement. */
  dashed: Uint8Array;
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
