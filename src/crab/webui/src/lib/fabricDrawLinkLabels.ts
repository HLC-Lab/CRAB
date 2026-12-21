// The words on links. A link has no label at rest: the map would be a wall of text. Only the link
// under the pointer and the links a selection lights say what they are: "360 × 400 Gb/s · 3:2" on an
// island's uplink, "72 × 400 Gb/s to core group 2" on one of its core links, "4 × 200 Gb/s" on a
// node's cable. The island and leaf headings are not link labels and stay (`fabricDrawLabels.ts`).

import { coreLinkText, coreWiring } from "@/lib/fabricCoreWiring";
import { fanOfCable, plate, textWidth, sx, sy, type Pass } from "@/lib/fabricDrawCore";
import { uplinkShown } from "@/lib/fabricDrawCables";
import { contentionOf, kindOfGroup, nodeLinksText, upLinksText } from "@/lib/fabricPhysical";

/** Most selected links that carry a label of their own at once. */
const SELECTED_LABELS_MAX = 12;
/** Most lit leaves whose bundles each carry a label. */
const SELECTED_LEAVES_MAX = 3;
const HALF = 7;

/**
 * The middle of the part of a world line that is inside the canvas, in pixels, or null when none
 * of it is. A long rail that runs off both sides is labelled where it can be read.
 */
export function visibleMiddle(
  p: Pass,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number; len: number } | null {
  const ax = sx(p, x1);
  const ay = sy(p, y1);
  const dx = sx(p, x2) - ax;
  const dy = sy(p, y2) - ay;
  let t0 = 0;
  let t1 = 1;
  const clip = (d: number, lo: number, hi: number, from: number): boolean => {
    // The part of the line with lo <= from + t * d <= hi.
    if (d === 0) return from >= lo && from <= hi;
    const a = (lo - from) / d;
    const b = (hi - from) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
    return t0 <= t1;
  };
  if (!clip(dx, 0, p.f.width, ax) || !clip(dy, 0, p.f.height, ay)) return null;
  const t = (t0 + t1) / 2;
  return { x: ax + dx * t, y: ay + dy * t, len: Math.hypot(dx, dy) * (t1 - t0) };
}

/** The words of a group's uplink: the cables and rate, and for a group above the leaves the contention. */
function uplinkText(p: Pass, group: number): string | null {
  const kind = kindOfGroup(p.f.index, group);
  if (kind === null || !kind.up_links) return null;
  const contention = contentionOf(p.f.index, group);
  const base = upLinksText(kind.up_links);
  return contention ? `${base} · ${contention}` : base;
}

/**
 * The straight stretch of a cable with the most of it in the canvas, as x1, y1, x2, y2 in world
 * units: the label goes where it is seen, so a cable whose long rail is off screen is labelled on
 * the stretch that is on screen. Null when no stretch is in view.
 */
function seenStretch(
  p: Pass,
  c: { x1: number; y1: number; x2: number; y2: number; via?: number[] },
): [number, number, number, number] | null {
  const pts = [c.x1, c.y1, ...(c.via ?? []), c.x2, c.y2];
  let best: [number, number, number, number] | null = null;
  let len = 0;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const at = visibleMiddle(p, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
    if (at !== null && at.len > len) {
      len = at.len;
      best = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]];
    }
  }
  return best;
}

/** Whether a pixel box touches the frame of a group (a tile at machine level): words kept off them. */
function touchesGroup(p: Pass, x0: number, y0: number, x1: number, y1: number): boolean {
  const { layout } = p.f;
  const machine = p.lod === "machine" && layout.tiles.length > 0;
  const list: ArrayLike<number> = machine ? layout.tiles : p.sc.groups;
  const count = machine ? layout.tiles.length : p.groupCount;
  for (let i = 0; i < count; i++) {
    const g = layout.groups[list[i]];
    if (!g.placed || (!machine && !g.framed)) continue;
    if (sx(p, g.x) < x1 && sx(p, g.x + g.w) > x0 && sy(p, g.y) < y1 && sy(p, g.y + g.h) > y0) {
      return true;
    }
  }
  return false;
}

/** Where a label may sit relative to the middle of its line, in pixels: on it, then above, then below. */
const RISE = [0, -9, -17, -25, 9, 17];

/**
 * Say `text` on a world line, if some of it is in view and the words do not run off the canvas. A
 * label of a link that runs between groups keeps off their frames where it can (`clear`).
 */
function say(p: Pass, text: string, line: [number, number, number, number], clear = false): void {
  const at = visibleMiddle(p, ...line);
  if (at === null) return;
  const w = textWidth(p, text);
  const x = Math.max(w / 2 + 4, Math.min(p.f.width - w / 2 - 4, at.x));
  const fit = (y: number) => Math.max(HALF + 2, Math.min(p.f.height - HALF - 2, y));
  let y = fit(at.y);
  if (clear) {
    const free = RISE.map((r) => fit(at.y + r)).find(
      (v) => !touchesGroup(p, x - w / 2 - 3, v - HALF, x + w / 2 + 3, v + HALF),
    );
    if (free !== undefined) y = free;
  }
  plate(p, text, x, y, p.f.colors.text, HALF);
  p.labels.push(x - w / 2 - 3, y - HALF, x + w / 2 + 3, y + HALF);
}

/** The label of one uplink cable, on its fan line for a leaf's and on its main stretch otherwise. */
function sayCable(p: Pass, cable: number): void {
  const c = p.f.layout.cables[cable];
  const group = p.cache.cableFrom[cable];
  if (c.kind !== "uplink" || group < 0 || !uplinkShown(p, cable)) return;
  const text = uplinkText(p, group);
  if (text === null) return;
  const fan = fanOfCable(p, cable);
  if (fan !== null) say(p, text, [fan.x1, fan.y1, fan.ax, fan.ay]);
  else {
    const stretch = seenStretch(p, c);
    if (stretch !== null) say(p, text, stretch, true);
  }
}

/** The label of a node's cable: its documented links, beside the cable. */
function sayNode(p: Pass, node: number): void {
  const { layout, index } = p.f;
  const leaf = index.leafOf[node];
  if (leaf < 0 || Number.isNaN(layout.portX[node])) return;
  const nl = kindOfGroup(index, leaf)?.node_links;
  if (!nl) return;
  const x = layout.portX[node];
  say(p, nodeLinksText(nl), [x, layout.portY[node], x, layout.nodeY[node] - 0.5]);
}

export function drawLinkLabels(p: Pass): void {
  if (p.f.index.physical == null || p.f.cableLoad != null) return;
  const { ctx } = p;
  ctx.font = `11px ${p.f.colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // The links a selection lights, while there are few enough on screen to label each.
  const focus = p.focus;
  if (focus !== null) {
    // An island's uplink is the selected bundle of an island; the fans of the leaves inside it are
    // too many to label, so a leaf's bundle says its words only when a few leaves are lit.
    const islands: number[] = [];
    const leaves: number[] = [];
    for (let i = 0; i < focus.cables.length; i++) {
      if (focus.cables[i] === 0) continue;
      const group = p.cache.cableFrom[i];
      if (group < 0) continue;
      (p.f.index.groups[group].level === 0 ? leaves : islands).push(i);
    }
    for (const cable of islands.slice(0, SELECTED_LABELS_MAX)) sayCable(p, cable);
    if (leaves.length <= SELECTED_LEAVES_MAX) for (const cable of leaves) sayCable(p, cable);
    const selection = p.f.selection;
    if (selection !== null && p.layers.nodeCables && p.k * 1.6 >= 90) {
      let nodes = 0;
      for (let i = 0; i < p.nodeCount && nodes < SELECTED_LABELS_MAX; i++) {
        if (!selection.has(p.sc.nodes[i])) continue;
        sayNode(p, p.sc.nodes[i]);
        nodes += 1;
      }
    }
  }

  // The link under the pointer.
  const target = p.f.hover;
  if (target !== null) {
    if (target.kind === "cable") sayCable(p, target.cable);
    else if (target.kind === "bundle") {
      const l = coreWiring(p.f.layout, p.f.index)[target.link];
      if (l !== undefined) say(p, coreLinkText(l), [l.x1, l.y1, l.x2, l.y2]);
    } else if (target.kind === "node" && p.layers.nodeCables) sayNode(p, target.node);
  }
  ctx.textAlign = "left";
}
