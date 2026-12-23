// What the page's data looks like on the map: the theme's colours, one fill per node, the load of
// every cable, and what is lit when a hover, a pinned switch, a job and the selection meet.

import { jobColor } from "@/lib/fabricJobColor";
import { MINE_COLOR } from "@/lib/jobOverlay";
import type { CableLoad, FabColors, Overlay } from "@/lib/fabricDrawColors";
import type { FabricLayout } from "@/lib/fabricLayout";
import { UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabricMode } from "@/lib/fabricFacets";
import { TIER_CORE, TIER_LEAF, type Scene } from "@/lib/fabricSceneModel";
import { mix, parseColor, type Rgba } from "@/lib/stage/gl/color";
import type { StageTheme } from "@/lib/stage/gl/types";
import { lookupOf } from "@/lib/stage/lookup";
import type { Lit, Paint } from "@/lib/stage/types";

const css = (c: Rgba) =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${c[3]})`;
const between = (a: string, b: string, t: number) => css(mix(parseColor(a), parseColor(b), t));

/** Parts of a node's inside, which the page has no tokens for. */
const PARTS_DARK = {
  cpu: "#2d5f9a",
  memory: "#1f6f6a",
  gpu: "#2e7d4f",
  nvlink: "#b794f6",
  nic: "#8a5a22",
  net: "#ff8a5c",
  pcie: "#6b7399",
};
const PARTS_LIGHT = {
  cpu: "#c3dcf5",
  memory: "#c0ebe7",
  gpu: "#c9ecd6",
  nvlink: "#7b54c9",
  nic: "#f8ddb4",
  net: "#c2501c",
  pcie: "#6b7399",
};

export function stageTheme(colors: FabColors, chosen: string, fontUi: string): StageTheme {
  const [r, g, b] = parseColor(colors.bg);
  const light = r + g + b > 1.5;
  const bg = colors.bg;
  return {
    bg,
    frame: colors.frame,
    frameLine: colors.frameBorder,
    bar: between(bg, colors.barLeaf, 0.4),
    barLine: colors.barLeaf,
    switch: between(bg, colors.frameHot, light ? 0.18 : 0.34),
    switchLine: colors.frameHot,
    text: colors.text,
    soft: colors.text2,
    accent: colors.select,
    self: colors.hover,
    chosen,
    cable: between(colors.text3, bg, 0.2),
    load: [colors.ramp[0], colors.ramp[2], colors.ramp[colors.ramp.length - 1]],
    unknown: colors.text3,
    hues: colors.jobs.slice(1, 6),
    face: {
      panel: light ? bg : colors.frame,
      well: between(bg, colors.frame, 0.5),
      edge: colors.frameBorder,
      text: colors.text,
      soft: colors.text2,
      state: colors.states[2],
      ...(light ? PARTS_LIGHT : PARTS_DARK),
    },
    dim: light ? 0.72 : 0.68,
    fontUi,
    fontMono: colors.mono,
  };
}

export interface PaintInput {
  colors: FabColors;
  mode: FabricMode;
  states: AppliedStates | null;
  overlay: Overlay | null;
  /** 1 on the hosts that pass the page's facets; null when all do. */
  match: Uint8Array | null;
  load: SceneLoad | null;
}

/** Fill the RGBA bytes of every node tile. */
export function paintNodes(scene: Scene, input: PaintInput): Uint8Array {
  const { colors, states, mode, match } = input;
  const overlay = mode === "jobs" ? input.overlay : null;
  const out = new Uint8Array(scene.nodes.n * 4);
  const bg = parseColor(colors.bg);
  const text = parseColor(colors.text);
  const parsed = new Map<string, Rgba>();
  const rgba = (c: string) => {
    let v = parsed.get(c);
    if (v === undefined) parsed.set(c, (v = parseColor(c)));
    return v;
  };
  for (let n = 0; n < scene.nodes.n; n++) {
    const host = scene.nodes.host[n];
    const code = states === null ? UNKNOWN_BUCKET : states.codes[host];
    const id = overlay?.colors[host] ?? 0;
    let c = rgba(id > 0 ? jobColor(colors, overlay!, id) : colors.states[code]);
    // Your own jobs keep one colour; the others are shaded against their neighbours, and the job
    // or user pointed at in the rail comes forward.
    if (id > 0 && id !== MINE_COLOR) {
      const shade = overlay!.shade?.[host] ?? 0;
      if (shade === 1) c = mix(c, bg, 0.24);
      else if (shade === 2) c = mix(c, text, 0.14);
      if (overlay!.focus?.[host] === 1) c = mix(c, text, 0.45);
    }
    // Jobs: a node without a job stands back. Traffic: the load on the cables is the picture.
    if (id === 0 && mode !== "state") c = mix(c, bg, mode === "jobs" ? 0.55 : 0.6);
    // Planned and forecast nodes are lifted toward the text colour, the forecast most.
    if (overlay?.forecast?.[host] === 1) c = mix(c, text, 0.75);
    else if (overlay?.expected?.[host] === 1) c = mix(c, text, 0.4);
    if (match !== null && match[host] !== 1) c = mix(c, bg, 0.75);
    out[4 * n] = c[0] * 255;
    out[4 * n + 1] = c[1] * 255;
    out[4 * n + 2] = c[2] * 255;
    // The alpha byte is not a colour: it tells the tile's shader that the node is shared.
    out[4 * n + 3] = overlay?.shared?.[host] === 1 ? 128 : 255;
  }
  return out;
}

/** Load per scene cable and node cable, 0..1, NaN where there is no data. */
export interface SceneLoad {
  cable: Float32Array;
  drop: Float32Array | null;
  /** Index into the old layout's cables per scene cable, -1 when it has none. */
  oldCable: Int32Array;
}

/** The group id a switch stands for: its leaf, its island, or the fabric's root. */
function groupOfSwitch(scene: Scene, leafOfSwitch: Int32Array, sw: number): string | null {
  const tier = scene.switches.tier[sw];
  if (tier === TIER_LEAF) {
    const leaf = leafOfSwitch[sw];
    return leaf < 0 ? null : scene.index.groups[scene.leaves[leaf].group].id;
  }
  if (tier !== TIER_CORE) {
    const island = scene.switches.island[sw];
    return island >= 0 ? scene.index.groups[scene.islands[island].group].id : null;
  }
  const { roots } = scene.index;
  return roots.length === 1 ? scene.index.groups[roots[0]].id : null;
}

/** The page's cable load is per cable of the old layout: spread it over the scene's own cables. */
export function sceneLoad(scene: Scene, layout: FabricLayout, load: CableLoad): SceneLoad {
  const byPair = new Map<string, number>();
  layout.cables.forEach((c, i) => {
    for (const key of [`${c.from}\u0000${c.to}`, `${c.to}\u0000${c.from}`]) {
      if (!byPair.has(key)) byPair.set(key, i);
    }
  });
  const { leafOfSwitch } = lookupOf(scene);
  const cable = new Float32Array(scene.cables.n).fill(NaN);
  const oldCable = new Int32Array(scene.cables.n).fill(-1);
  for (let c = 0; c < scene.cables.n; c++) {
    const from = groupOfSwitch(scene, leafOfSwitch, scene.cables.a[c]);
    const to = groupOfSwitch(scene, leafOfSwitch, scene.cables.b[c]);
    const at = from === null || to === null ? undefined : byPair.get(`${from}\u0000${to}`);
    if (at === undefined) continue;
    oldCable[c] = at;
    if (!load.dashed[at]) cable[c] = load.value[at];
  }
  let drop: Float32Array | null = null;
  if (load.node != null) {
    drop = new Float32Array(scene.nodeCables.n).fill(NaN);
    for (let k = 0; k < drop.length; k++) {
      const host = scene.nodes.host[scene.nodeCables.node[k]];
      if (load.nodeKnown == null || load.nodeKnown[host]) drop[k] = load.node[host];
    }
  }
  return { cable, drop, oldCable };
}

export function paintOf(scene: Scene, input: PaintInput): Paint {
  const traffic = input.mode === "traffic" ? input.load : null;
  return {
    node: paintNodes(scene, input),
    load: traffic?.cable ?? null,
    dropLoad: traffic?.drop ?? null,
  };
}

/** Keep the brighter of two lightings, in `into`. */
export function mergeLit(into: Lit, other: Lit): Lit {
  if (!other.any) return into;
  into.any = true;
  for (const key of ["node", "sw", "cable", "drop", "island", "core"] as const) {
    const a = into[key];
    const b = other[key];
    for (let i = 0; i < a.length; i++) if (b[i] > a[i]) a[i] = b[i];
  }
  return into;
}

/** How many switches are lit: what the tests and the key read. */
export function litSwitches(lit: Lit): number {
  let n = 0;
  for (let i = 0; i < lit.sw.length; i++) if (lit.sw[i] > 1) n += 1;
  return n;
}
