// The words over the map: islands as the page's group list names them, core groups, switches, the
// hardware blocks of a small cluster, and the names at the edge of the view for lit cables that
// leave it.

import { shapeText } from "@/lib/stage/grid";
import { RAIL_NAMED } from "@/lib/stage/gl/shapes";
import { countOf } from "@/lib/plural";
import { groupTitle, levelNoun, nounHint, pluralNoun } from "@/lib/fabricNames";
import { hardwareParts } from "@/lib/fabricSceneGroups";
import { upLinksText } from "@/lib/fabricPhysical";
import { cablesOfNode, cablesOnSwitch, ratesText } from "@/lib/nodeCables";
import {
  countedLinks,
  FORM_BOX,
  hasBoxCore,
  TIER_CORE,
  TIER_LEAF,
  TIER_SPINE,
  type Scene,
} from "@/lib/fabricSceneModel";
import type { StageLabel, StageView } from "@/lib/stage/gl/types";
import type { Lit, Rect, Rects, StageLayout } from "@/lib/stage/types";

export interface Stage {
  view: StageView;
  width: number;
  height: number;
  /** What floats over the stage (the key, the tag, the tools), css px: no name goes under it. */
  avoid?: readonly Rect[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function onStage(r: Rects, i: number, { view }: Stage): Rect {
  return {
    x: r.x[i] * view.k + view.x,
    y: r.y[i] * view.k + view.y,
    w: r.w[i] * view.k,
    h: r.h[i] * view.k,
  };
}

const seen = (r: Rect, s: Stage) =>
  r.x < s.width && r.x + r.w > 0 && r.y < s.height && r.y + r.h > 0;

export function islandName(scene: Scene, i: number): string {
  const island = scene.islands[i];
  const group = island.short ? scene.leaves[island.leaves[0]].group : island.group;
  return groupTitle(scene.index, group, nounHint(scene.kind));
}

function nodesOfIsland(scene: Scene, i: number): number {
  return scene.islands[i].leaves.reduce(
    (sum, l) => sum + scene.leaves[l].nodeEnd - scene.leaves[l].nodeStart,
    0,
  );
}

/** "cell", "group": what the groups under the mesh bar are called. */
export function meshNoun(scene: Scene): string {
  return levelNoun(scene.index, scene.mesh!.level, nounHint(scene.kind));
}

/** What the bar says: who reaches whom and, when somebody counted them, over how many links. */
export function meshCaption(scene: Scene): string {
  const { links, total } = scene.mesh!;
  const who = `every ${meshNoun(scene)} to every other, directly`;
  if (links === null) return who;
  const n = (v: number) => v.toLocaleString("en-US");
  return `${who} · ${n(links)} ${links === 1 ? "link" : "links"} per pair · ${n(total!)} links`;
}

/** The name of what stands for the whole core band. */
export function coreName(scene: Scene, group: number): string {
  if (hasBoxCore(scene)) return `core group ${group + 1}`;
  if (scene.mesh !== null) return `links between ${pluralNoun(meshNoun(scene))}`;
  return "joint over the groups";
}

/** "leaf 7.4", "CPU island 2, spine 7", "spine 3 of core group 2". */
export function switchName(scene: Scene, sw: number): string {
  const s = scene.switches;
  if (s.form[sw] !== FORM_BOX) {
    if (s.tier[sw] === TIER_CORE) return coreName(scene, 0);
    return islandName(scene, s.island[sw]);
  }
  if (s.tier[sw] === TIER_CORE) return scene.labelOf(sw);
  if (s.tier[sw] === TIER_SPINE) {
    const island = s.island[sw];
    const name = `spine ${s.index[sw] + 1}`;
    return island >= 0 ? `${islandName(scene, island)}, ${name}` : name;
  }
  const leaf = scene.leaves.find((l) => l.switchId === sw);
  return leaf
    ? groupTitle(scene.index, leaf.group, nounHint(scene.kind)) || "switch"
    : scene.labelOf(sw);
}

/** The switch that stands alone over a flat cluster: what the preset says of it. */
function aloneSwitch(scene: Scene): string | null {
  if (scene.hasCore || scene.hasMid) return null;
  const leaf = scene.leaves.find((l) => l.switchId >= 0);
  if (!leaf || !scene.index.physical?.kinds[leaf.kind]?.node_links) return null;
  const { gbps } = cablesOfNode(scene.index, scene.nodes.host[leaf.nodeStart], leaf.kind);
  const ports = cablesOnSwitch(scene, leaf.switchId);
  return `switch · ${ports} ports · ${ratesText([...new Set(gbps)])}`;
}

/** The mean letter of a strong name, per px of its size. */
export const LETTER = 0.58;

/**
 * The most of an island's name that fits in `letters`: "GPU island 4 · 160 nodes", then without the
 * count, then "GPU 4", then "4". A name cut to "GP…" says nothing.
 */
function islandTitle(name: string, count: string, letters: number): string {
  const full = count === "" ? name : `${name} · ${count}`;
  const forms = [full, name, name.replace(/ (island|cell)\b/, "")];
  return forms.find((f) => f.length <= letters) ?? name.split(" ").pop()!;
}

/** The mean letter of the mono face, per px of its size. */
const MONO_LETTER = 0.62;

/** "72 nodes, 18 × 400 Gb/s up": what a leaf switch serves and how it reaches up. */
function leafFactsText(scene: Scene, sw: number): string {
  const leaf = scene.leaves.find((l) => l.switchId === sw);
  if (leaf === undefined) return "";
  const nodes = countOf(leaf.nodeEnd - leaf.nodeStart, "node");
  const up = scene.index.physical?.kinds[leaf.kind]?.up_links;
  if (up) return `${nodes}, ${upLinksText(up)} up`;
  const uplinks = countedLinks(scene, sw, "up");
  return uplinks ? `${nodes}, ${countOf(uplinks, "uplink")} up` : nodes;
}

/** A leaf switch's name at its box's left, and beside it what it serves when there is room. */
function leafLabel(
  add: (l: Partial<StageLabel> & Pick<StageLabel, "text" | "x" | "y" | "size">) => void,
  scene: Scene,
  layout: StageLayout,
  sw: number,
  r: Rect,
): void {
  const S = layout.switches;
  const size = Math.min(20, r.h * 0.55);
  const pad = size * 0.8;
  const name = switchName(scene, sw);
  const at = { x: S.x[sw], y: S.y[sw] + S.h[sw] / 2, align: "left" as const, detail: true };
  const wide = name.length * MONO_LETTER * size;
  add({ ...at, text: name, dx: pad, size, strong: true, font: "mono", max: r.w - 2 * pad });
  const facts = leafFactsText(scene, sw);
  const small = Math.max(11, size * 0.8);
  const from = pad + wide + pad;
  if (from + facts.length * LETTER * small + pad > r.w) return;
  add({ ...at, text: facts, dx: from, size: small, tone: "soft" });
}

export function mapLabels(scene: Scene, layout: StageLayout, stage: Stage): StageLabel[] {
  const out: StageLabel[] = [];
  const { view } = stage;
  const { k } = view;
  const size = (world: number) => clamp(world * k, 11, 26);
  const add = (l: Partial<StageLabel> & Pick<StageLabel, "text" | "x" | "y" | "size">) =>
    out.push({
      align: "center",
      baseline: "middle",
      strong: false,
      font: "ui",
      tone: "text",
      ...l,
    });

  if (scene.grid) return gridLabels(scene, layout, stage);
  if (layout.frames) frameLabels(scene, layout.frames, stage, out);
  // No link is drawn where none is known, and the map says why.
  if (scene.nodeCables.n === 0 && scene.cables.n === 0) {
    out.push({
      text: "wiring not described",
      x: layout.bounds.x + layout.bounds.w / 2,
      y: layout.bounds.y,
      dy: -10,
      align: "center",
      baseline: "bottom",
      size: 13,
      strong: false,
      font: "ui",
      tone: "soft",
    });
  }
  const px = size(layout.tileH * 1.5);
  // A lone leaf under a core has room beside it; on the mesh bar the next group starts there.
  const room = (i: number, r: Rect) =>
    Math.max(r.w - 6, scene.islands[i].short && scene.mesh === null ? 140 : 0);
  // Groups of one size say it all alike or not at all: a count on some of them reads as a difference.
  const sizes = scene.islands.map((_, i) => nodesOfIsland(scene, i));
  const unsaid = new Set<number>();
  scene.islands.forEach((_, i) => {
    const r = onStage(layout.islands, i, stage);
    const full = `${islandName(scene, i)} · ${countOf(sizes[i], "node")}`;
    if (seen(r, stage) && full.length > room(i, r) / (px * LETTER)) unsaid.add(sizes[i]);
  });
  // Titles hang outside a lone leaf's frame only while there is one row: under two, the legend and the
  // bar take that room.
  const rows = layout.flipped.includes(1) ? 2 : 1;
  scene.islands.forEach((island, i) => {
    const r = onStage(layout.islands, i, stage);
    // The one group of a flat cluster ("all") has nothing to say: the header counts its nodes.
    const whole = !scene.hasCore && !scene.hasMid && scene.islands.length === 1;
    if (whole || !seen(r, stage) || r.w < 28) return;
    const name = islandName(scene, i);
    const count = unsaid.has(sizes[i]) ? "" : countOf(sizes[i], "node");
    const max = room(i, r);
    // An island drawn upside down has its title over it.
    const flipped = layout.flipped[i] === 1;
    const out = island.short && rows === 1 ? px : -4;
    add({
      text: islandTitle(name, count, max / (px * LETTER)),
      x: layout.islands.x[i] + layout.islands.w[i] / 2,
      y: layout.islands.y[i] + (flipped ? 0 : layout.islands.h[i]),
      dy: flipped ? -out : out,
      baseline: flipped ? "top" : "bottom",
      size: px,
      strong: true,
      max,
    });
  });

  if (scene.mesh !== null && layout.ring) {
    // Too many chords to tell apart: the middle of the ring says what they are.
    if (layout.ring.calm) {
      add({
        text: meshCaption(scene),
        x: layout.ring.x * k + view.x,
        y: layout.ring.y * k + view.y,
        screen: true,
        dy: 0,
        baseline: "middle",
        size: 13,
        plate: false,
      });
    }
  } else if (scene.mesh !== null) {
    const id = scene.coreIds[0];
    const r = onStage(layout.switches, id, stage);
    const px = clamp(layout.tileH * 2 * k, 11, 20);
    // Kept in view while the bar runs past the edges.
    const left = Math.max(0, r.x);
    const right = Math.min(stage.width, r.x + r.w);
    const text = meshCaption(scene);
    const half = (text.length * px * LETTER) / 2;
    if (right > left && r.y < stage.height && r.y > -px) {
      const mid = clamp((left + right) / 2, Math.min(half, stage.width / 2), stage.width - half);
      // Between the two lines of the mesh, which no trunk crosses; above it when they are close.
      const between = r.h >= px + 6;
      add({
        text,
        x: mid,
        y: between ? r.y + r.h / 2 : r.y,
        screen: true,
        dy: between ? 0 : -6,
        baseline: between ? "middle" : "bottom",
        size: px,
        plate: !between,
      });
    }
  }

  const C = layout.cores;
  for (let g = 0; g < (hasBoxCore(scene) ? C.n : 0); g++) {
    const r = onStage(C, g, stage);
    if (!seen(r, stage) || r.h < 8) continue;
    const first = scene.coreIds[g * scene.coreWidth];
    if (onStage(layout.switches, first, stage).h >= RAIL_NAMED) continue;
    const px = size(layout.tileH * 0.8);
    add({
      text: `core group ${g + 1} · ${countOf(scene.coreWidth, "switch", "switches")}`,
      x: C.x[g],
      y: C.y[g] + C.h[g] / 2,
      dx: clamp(-r.x, 0, r.w) + 8,
      align: "left",
      size: px,
      tone: "soft",
      plate: true,
    });
  }

  const S = layout.switches;
  const alone = aloneSwitch(scene);
  for (let s = 0; s < S.n; s++) {
    if (scene.switches.form[s] !== FORM_BOX) continue;
    const r = onStage(S, s, stage);
    if (r.h < 12 || r.w < 16 || !seen(r, stage)) continue;
    const tier = scene.switches.tier[s];
    const rail = tier === TIER_CORE && S.w[s] > layout.bounds.w * 0.9;
    // The painter names the rails, all along each one.
    if (rail) continue;
    if (tier === TIER_LEAF && alone === null) {
      leafLabel(add, scene, layout, s, r);
      continue;
    }
    let text = scene.labelOf(s);
    if (tier === TIER_SPINE) {
      const n = scene.switches.index[s] + 1;
      text = r.w < 64 ? String(n) : `spine ${n}`;
    } else if (tier === TIER_LEAF) {
      text = alone!;
    }
    add({
      text,
      x: S.x[s] + S.w[s] / 2,
      y: S.y[s] + S.h[s] / 2,
      size: Math.min(20, r.h * 0.55),
      strong: true,
      font: "mono",
      max: r.w - 6,
      detail: true,
    });
  }

  if (scene.hardware !== null) {
    let at = 0;
    for (const leaf of scene.leaves) {
      for (const block of leaf.blocks) {
        const r = onStage(layout.blocks, at, stage);
        const i = at++;
        if (!seen(r, stage) || r.w < 40) continue;
        const parts = hardwareParts(
          scene.hardware.classes[block.cls],
          block.nodeEnd - block.nodeStart,
        );
        const lines = linesOf(parts, Math.max(r.w, 120) / 6.6);
        lines.forEach((text, line) =>
          add({
            text,
            x: layout.blocks.x[i],
            y: layout.blocks.y[i] + layout.blocks.h[i],
            dy: 4 + line * 15,
            align: "left",
            baseline: "top",
            size: 11,
            tone: line === 0 ? "text" : "soft",
            max: Math.max(r.w, 120),
          }),
        );
      }
    }
  }
  return out;
}

/** The name of every nested frame that has room for it, at its top left. */
function frameLabels(scene: Scene, frames: Rects, { view }: Stage, out: StageLabel[]): void {
  const { index } = scene;
  for (const frame of scene.frames) {
    const i = frame.index;
    const wide = frames.w[i] * view.k;
    if (wide < 60) continue;
    const g = index.groups[frame.group];
    const name = groupTitle(index, frame.group, nounHint(scene.kind));
    out.push({
      text: wide < 200 ? name : `${name} · ${countOf(g.count, "node")}`,
      x: frames.x[i],
      y: frames.y[i],
      dx: 8,
      dy: 5,
      align: "left",
      baseline: "top",
      size: clamp(frames.h[i] * view.k * 0.04, 12, 20),
      strong: true,
      font: "ui",
      tone: "text",
      max: wide - 12,
    });
  }
}

/** A grid: each plane's name over it, the shape once over the whole. */
function gridLabels(scene: Scene, layout: StageLayout, { view }: Stage): StageLabel[] {
  const grid = scene.grid!;
  const { k } = view;
  const out: StageLabel[] = [];
  const units = grid.unitCols * grid.unitRows;
  const inner = grid.dims.slice(3).join(" × ");
  const b = layout.bounds;
  const first =
    grid.planes > 1 ? `${shapeText(grid)} · planes of x and y, one per z` : shapeText(grid);
  out.push({
    text: units > 1 ? `${first} · units of ${units} (${inner})` : first,
    x: b.x + b.w / 2,
    y: b.y,
    dy: -10,
    align: "center",
    baseline: "bottom",
    size: 13,
    strong: false,
    font: "ui",
    tone: "soft",
  });
  if (grid.planes < 2) return out;
  const { islands } = layout;
  const room = islands.w[0] * k;
  if (room < 24) return out;
  const tall = layout.islands.h[0] * k;
  const px = clamp(tall * 0.05, 11, 22);
  for (let z = 0; z < grid.planes; z++) {
    out.push({
      text: room >= 64 ? `z ${z}` : String(z),
      x: islands.x[z] + islands.w[z] / 2,
      y: islands.y[z],
      dy: 4,
      align: "center",
      baseline: "top",
      size: px,
      strong: true,
      font: "ui",
      tone: "text",
    });
  }
  return out;
}

/** The parts of a title packed into at most three lines of about `room` characters. */
export function linesOf(parts: string[], room: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + part.length + 3 <= room) {
      lines[lines.length - 1] = `${last} · ${part}`;
    } else lines.push(part);
  }
  return lines.slice(0, 3);
}

/** A lit thing outside the view, named at the edge the way to it. */
export interface EdgeLabel {
  sw: number;
  text: string;
  /** Centre of the label, css px of the stage. */
  x: number;
  y: number;
}

/** Room kept at the edges: the network tag and the zoom tools stand at the top. */
const EDGE_PAD = { x: 130, top: 56, bottom: 56 };
const MAX_EDGE_LABELS = 6;

export function edgeLabels(scene: Scene, layout: StageLayout, lit: Lit, stage: Stage): EdgeLabel[] {
  if (!lit.any) return [];
  const S = layout.switches;
  const inside = new Int8Array(scene.switches.n).fill(-1);
  const isIn = (s: number) => {
    if (inside[s] < 0) inside[s] = seen(onStage(S, s, stage), stage) ? 1 : 0;
    return inside[s] === 1;
  };
  const cables = new Map<number, number>();
  const uncounted = new Set<number>();
  const { a, b, counted, island: home, partner } = scene.cables;
  // Two strands stand for the links of one pair of groups, one from each side.
  const pair = new Map<string, number>();
  for (let c = 0; c < scene.cables.n; c++)
    if (partner[c] >= 0) pair.set(`${home[c]}:${partner[c]}`, c);
  for (let c = 0; c < scene.cables.n; c++) {
    if (lit.cable[c] === 0) continue;
    const twin = partner[c] >= 0 ? pair.get(`${partner[c]}:${home[c]}`) : undefined;
    let far: number;
    if (twin !== undefined && layout.ring) {
      // Round a ring a chord leads to its partner group, not to a band in the middle.
      if (!isIn(a[c]) || isIn(a[twin])) continue;
      far = a[twin];
    } else {
      const lower = isIn(a[c]);
      if (lower === isIn(b[c]) || (twin !== undefined && twin < c && lit.cable[twin])) continue;
      far = lower ? b[c] : a[c];
    }
    const stands = scene.mesh?.links && partner[c] >= 0 ? scene.mesh.links : 1;
    cables.set(far, (cables.get(far) ?? 0) + stands);
    if (!counted[c]) uncounted.add(far);
  }
  // Many switches of one island or core group outside the view make one name.
  const groups = new Map<string, { switches: number[]; cables: number; known: boolean }>();
  for (const [sw, count] of cables) {
    const { tier, island, group } = scene.switches;
    const key =
      tier[sw] === TIER_SPINE
        ? `i${island[sw]}`
        : tier[sw] === TIER_CORE
          ? `g${group[sw]}`
          : `s${sw}`;
    const found = groups.get(key) ?? { switches: [], cables: 0, known: true };
    found.switches.push(sw);
    found.cables += count;
    found.known &&= !uncounted.has(sw);
    groups.set(key, found);
  }
  const out: (EdgeLabel & { half: number })[] = [];
  const found = [...groups.values()]
    .sort((p, q) => q.cables - p.cables || p.switches[0] - q.switches[0])
    .slice(0, MAX_EDGE_LABELS);
  for (const { switches, cables: count, known } of found) {
    const sw = switches[switches.length >> 1];
    let name = switchName(scene, sw);
    if (switches.length > 1) {
      name =
        scene.switches.tier[sw] === TIER_SPINE
          ? `${islandName(scene, scene.switches.island[sw])}, ${switches.length} spines`
          : `core group ${scene.switches.group[sw] + 1}, ${switches.length} switches`;
    }
    const text = known ? `${name}, ${countOf(count, "cable")}` : name;
    // The type is monospaced: its width follows from the length.
    const half = text.length * 3.8 + 10;
    const r = onStage(S, sw, stage);
    const x = clamp(r.x + r.w / 2, EDGE_PAD.x, stage.width - EDGE_PAD.x);
    let y = clamp(r.y + r.h / 2, EDGE_PAD.top, stage.height - EDGE_PAD.bottom);
    // Two names at one place step apart, down from the top and up from the bottom.
    const step = y < stage.height / 2 ? 26 : -26;
    const taken = () =>
      out.some((o) => Math.abs(o.x - x) < o.half + half && Math.abs(o.y - y) < 26) ||
      (stage.avoid ?? []).some(
        (a) => x + half > a.x && x - half < a.x + a.w && y + 13 > a.y && y - 13 < a.y + a.h,
      );
    for (let tries = 0; tries < 40 && taken(); tries++) y += step;
    out.push({ sw, x, y, text, half });
  }
  // One pair of groups lit on a ring: its chord says the count, where both ends are in sight.
  if (layout.ring) {
    const lone = new Set<string>();
    let c = -1;
    for (let i = 0; i < scene.cables.n; i++) {
      if (lit.cable[i] === 0 || partner[i] < 0) continue;
      lone.add(`${Math.min(home[i], partner[i])}:${Math.max(home[i], partner[i])}`);
      c = i;
    }
    const twin = c >= 0 ? pair.get(`${partner[c]}:${home[c]}`) : undefined;
    if (lone.size === 1 && twin !== undefined && isIn(a[c]) && isIn(a[twin])) {
      const { view } = stage;
      const x = layout.cables.upper.trunkX[c] * view.k + view.x;
      const y = layout.cables.upper.trunkY[c] * view.k + view.y;
      const [i, j] = [home[c], partner[c]].sort((p, q) => p - q);
      const links = scene.mesh?.links;
      const count = links ? countOf(links, "link") : "linked, count not known";
      const text = `${islandName(scene, i)} and ${islandName(scene, j)}: ${count}`;
      const half = text.length * 3.8 + 10;
      if (x > 0 && x < stage.width && y > 0 && y < stage.height)
        out.push({ sw: a[c], x, y, text, half });
    }
  }
  return out;
}
