// The text and the pointer-following marks of the scene map, drawn in css px over the picture:
// island and core group titles always, switch labels from level B, node names from a tile 52 px
// wide, and a link label only for the hovered or pinned pair. `drawTop` is the hover outline, the
// link label and the drag box: it follows the pointer, so it is never part of the cached bitmap.

import { countOf } from "@/lib/plural";
import { linkMiddle, linkPieces } from "@/lib/fabricSceneLink";
import { UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import type { View } from "@/lib/fabricMapView";
import { groupTitle } from "@/lib/fabricNames";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { TILE_H, TILE_W, barSpan } from "@/lib/fabricSceneLayout";
import { internalsWeight, T_B, type LodWeights } from "@/lib/fabricSceneLod";
import { hardwareParts } from "@/lib/fabricSceneGroups";
import { rateText } from "@/lib/fabricPhysical";
import { TIER_CORE, TIER_SPINE, type Scene } from "@/lib/fabricSceneModel";

/** The map's type scale: group titles, names, and the muted words beside them. */
const TITLE_PX = 13;
const NAME_PX = 11;

function font(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  size: number,
  medium = false,
): void {
  ctx.font = `${medium ? "500 " : ""}${size}px ${input.colors.mono}`;
}

function pill(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  text: string,
  x: number,
  y: number,
  size: number,
): void {
  font(ctx, input, size);
  const w = ctx.measureText(text).width + 8;
  ctx.fillStyle = input.colors.frame;
  ctx.globalAlpha *= 0.92;
  ctx.fillRect(x, y - size / 2 - 3, w, size + 6);
  ctx.strokeStyle = input.colors.frameBorder;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y - size / 2 - 2.5, w - 1, size + 5);
  ctx.fillStyle = input.colors.text;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, x + 4, y);
}

interface Run {
  text: string;
  size: number;
  medium: boolean;
  color: string;
}

/** Words on one baseline from `x`, each in its own size, with a gap between them. */
function runs(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  parts: Run[],
  x: number,
  y: number,
): number {
  let at = x;
  for (const part of parts) {
    font(ctx, input, part.size, part.medium);
    ctx.fillStyle = part.color;
    halo(ctx, input.colors.bg, part.text, at, y);
    ctx.fillText(part.text, at, y);
    at += ctx.measureText(part.text).width + 8;
  }
  return at - 8;
}

/**
 * The title under an island's frame: its name and its node count, on two lines where the room
 * under the frame holds them, else on one, the name alone, a shorter name, or nothing.
 */
function islandTitle(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  island: number,
  x: number,
  top: number,
  room: number,
  wide: number,
): void {
  const { scene, colors } = input;
  const isl = scene.islands[island];
  const nodes = isl.leaves.reduce(
    (s, l) => s + scene.leaves[l].nodeEnd - scene.leaves[l].nodeStart,
    0,
  );
  const name = isl.short
    ? groupTitle(scene.index, scene.leaves[isl.leaves[0]].group, null)
    : groupTitle(scene.index, isl.group, null);
  const size = room >= 17 ? TITLE_PX : NAME_PX;
  // A lone leaf's frame is one column of nodes: its title runs on into the free space beside it.
  if (isl.short) wide = Math.max(wide, 100);
  const meta: Run = {
    text: countOf(nodes, "node"),
    size: NAME_PX,
    medium: false,
    color: colors.text3,
  };
  const measure = (text: string, px: number, medium: boolean) => {
    font(ctx, input, px, medium);
    return ctx.measureText(text).width;
  };
  const compact = isl.short ? name : name.replace(/ (island|cell|group)(?= )/i, "");
  const title = [name, compact, ...(isl.short ? [] : [String(isl.index + 1)])].find(
    (t) => measure(t, size, true) <= wide,
  );
  if (title === undefined) return;
  const head: Run = { text: title, size, medium: true, color: colors.text };
  const y = top + size / 2 + Math.max(1, Math.min((room - size) / 2, 5));
  const beside = measure(title, size, true) + 8 + measure(meta.text, NAME_PX, false);
  if (room >= 32 && measure(meta.text, NAME_PX, false) <= wide) {
    runs(ctx, input, [head], x, top + 11);
    runs(ctx, input, [meta], x, top + 26);
  } else runs(ctx, input, beside <= wide ? [head, meta] : [head], x, y);
}

/** The parts of a title packed into lines of at most `room` px; a part longer than a line is cut at words. */
export function wrapParts(
  ctx: CanvasRenderingContext2D,
  parts: string[],
  room: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (text: string) => {
    if (line === "") line = text;
    else if (ctx.measureText(`${line} · ${text}`).width <= room) line = `${line} · ${text}`;
    else {
      lines.push(line);
      line = text;
    }
  };
  for (const part of parts) {
    if (ctx.measureText(part).width <= room) {
      push(part);
      continue;
    }
    for (const word of part.split(" ")) {
      if (line !== "" && ctx.measureText(`${line} ${word}`).width <= room) {
        line = `${line} ${word}`;
      } else {
        if (line !== "") lines.push(line);
        line = word;
      }
    }
  }
  if (line !== "") lines.push(line);
  return lines.slice(0, maxLines);
}

/** The label of a leaf switch that stands alone (a flat cluster's described switch), longest first. */
function aloneSwitchLabels(scene: Scene, s: number): string[] | null {
  const leaf = scene.leaves.find((l) => l.switchId === s);
  if (leaf === undefined || scene.hasCore || scene.hasMid) return null;
  const links = scene.index.physical?.kinds[leaf.kind]?.node_links;
  if (!links) return null;
  const ports = scene.switches.dn[s];
  const rate = rateText(links.gbps);
  return [`switch · ${ports} ports · ${rate}`, `switch · ${rate}`, "switch"];
}

export function drawLabels(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  view: View,
  width: number,
  height: number,
  wt: LodWeights,
  tileIds: number[],
  tileCount: number,
): void {
  const { scene, layout, colors } = input;
  const k = view.k;
  const toX = (x: number) => x * k + view.x;
  const toY = (y: number) => y * k + view.y;
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.globalAlpha = 1;

  // Core group titles, above the switches: nothing else is written up there.
  for (const box of layout.coreBoxes) {
    const sx = toX(box.x);
    const y = toY(box.y) - 9;
    if (box.w * k < 90 || sx > width || sx + box.w * k < 0 || y < 7 || y > height) continue;
    const parts: Run[] = [{ text: box.label, size: TITLE_PX, medium: true, color: colors.text }];
    font(ctx, input, TITLE_PX, true);
    const head = ctx.measureText(box.label).width;
    const meta = countOf(scene.coreWidth, "switch", "switches");
    font(ctx, input, NAME_PX);
    if (scene.coreWidth > 1 && head + 8 + ctx.measureText(meta).width <= box.w * k)
      parts.push({ text: meta, size: NAME_PX, medium: false, color: colors.text3 });
    runs(ctx, input, parts, Math.max(4, sx), y);
  }

  // Island titles, under their frames.
  const shown = layout.frames
    .map((fr) => ({ fr, sx: toX(fr.x), sy: toY(fr.y), fw: fr.w * k }))
    .filter(
      (v) =>
        v.fw >= 24 && v.sx <= width && v.sx + v.fw >= 0 && v.sy <= height && v.sy + v.fr.h * k >= 0,
    );
  for (const { fr, sx, sy, fw } of shown) {
    const x = Math.max(3, sx);
    const room = layout.metrics.titleRoom * k;
    const bottom = sy + fr.h * k;
    // Zoomed past the frame's foot the title is out of view: pinned inside, it covers nodes and the key.
    if (bottom < 0 || bottom > height) continue;
    islandTitle(ctx, input, fr.island, x, bottom, room, Math.min(sx + fw, width) - x + 6);
  }
  ctx.textBaseline = "middle";

  // Hardware block titles, under each frame: GPUs, cores, memory and the node count.
  if (layout.blocks.length > 0 && scene.hardware !== null && wt.lane > 0.05) {
    font(ctx, input, NAME_PX);
    ctx.globalAlpha = wt.lane;
    for (const box of layout.blocks) {
      const sx = toX(box.x);
      const wpx = box.w * k;
      const by = toY(box.y + box.h);
      if (wpx < 40 || sx > width || sx + wpx < 0 || by < -20 || by > height) continue;
      const block = scene.leaves[box.leaf].blocks[box.block];
      const parts = hardwareParts(
        scene.hardware.classes[block.cls],
        block.nodeEnd - block.nodeStart,
      );
      const lines = wrapParts(ctx, parts, Math.max(wpx, 104), 3);
      lines.forEach((text, i) => {
        const ty = by + 9 + i * 12.5;
        if (ty > height - 4) return;
        ctx.fillStyle = i === 0 ? colors.text : colors.text2;
        halo(ctx, colors.bg, text, sx, ty);
        ctx.fillText(text, sx, ty);
      });
    }
    ctx.globalAlpha = 1;
  }

  // Switch names, inside a bar that is deep enough, else above it; all of a row or none.
  if (wt.B + wt.C + wt.D > 0.5) {
    font(ctx, input, NAME_PX);
    const { sw } = layout;
    const nameOf = (s: number) =>
      scene.switches.tier[s] === TIER_SPINE
        ? `spine ${scene.switches.index[s] + 1}`
        : scene.labelOf(s);
    const rowOf = (s: number) => `${scene.switches.tier[s]}:${scene.switches.island[s]}`;
    const tight = new Set<string>();
    for (let s = 0; s < scene.switches.n; s++)
      if (ctx.measureText(nameOf(s)).width > sw.w[s] * k + 2) tight.add(rowOf(s));
    ctx.textAlign = "center";
    for (let s = 0; s < scene.switches.n; s++) {
      const wpx = sw.w[s] * k;
      if (wpx < 36) continue;
      const cx = toX(sw.x[s]) + wpx / 2;
      const [top, tall] = barSpan(layout, s, k);
      const sy = toY(top);
      if (cx + wpx / 2 < 0 || cx - wpx / 2 > width || sy < -40 || sy > height + 10) continue;
      const tier = scene.switches.tier[s];
      const inside = tall * k >= 15;
      const alone = tier === 0 ? aloneSwitchLabels(scene, s) : null;
      const label =
        alone !== null
          ? (alone.find((t) => ctx.measureText(t).width <= wpx - 8) ?? "")
          : tight.has(rowOf(s)) || (tier === TIER_CORE && !inside)
            ? ""
            : nameOf(s);
      if (label === "") continue;
      ctx.fillStyle = inside ? colors.text : colors.text3;
      ctx.fillText(label, cx, inside ? sy + (tall * k) / 2 : sy - 8);
    }
    ctx.textAlign = "left";
  }

  // Node names over big tiles, until the card or the interior carries the name.
  const nameWeight = scene.small ? 0 : wt.name * (1 - Math.max(wt.card, wt.E1));
  if (nameWeight > 0.02 && tileCount > 0 && tileCount < 1200) {
    // Whole sizes, so a zoom re-uses the strings already rasterised.
    const size = Math.round(Math.min(NAME_PX, Math.max(9, k * 0.55)));
    font(ctx, input, size);
    ctx.globalAlpha = nameWeight;
    ctx.textAlign = "center";
    for (let i = 0; i < tileCount; i++) {
      const n = tileIds[i];
      const host = scene.nodes.host[n];
      const code = input.states === null ? UNKNOWN_BUCKET : input.states.codes[host];
      ctx.fillStyle = code === UNKNOWN_BUCKET ? colors.text : colors.ink;
      const cx = toX(layout.nodes.x[n] + TILE_W / 2);
      const cy = toY(layout.nodes.y[n] + TILE_H) - size * 0.9;
      ctx.fillText(scene.hostOf(n), cx, cy);
    }
  }
  ctx.restore();
}

export interface TopInput {
  input: SceneDrawInput;
  view: View;
  width: number;
  height: number;
  dpr: number;
  hover: SceneTarget | null;
  /** The pinned target (a clicked switch or pair). */
  pinned: SceneTarget | null;
  /** The drag box in px. */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
}

/** Outline the target under the pointer in css px. */
function outline(ctx: CanvasRenderingContext2D, top: TopInput, target: SceneTarget): void {
  const { input, view } = top;
  const { scene, layout, geo } = input;
  const k = view.k;
  const rect = (x: number, y: number, w: number, h: number, pad = 1.5) =>
    ctx.strokeRect(x * k + view.x - pad, y * k + view.y - pad, w * k + 2 * pad, h * k + 2 * pad);
  switch (target.kind) {
    case "node": {
      const n = geo.nodeOfHost[target.node];
      if (n >= 0) rect(layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H);
      break;
    }
    case "leaf": {
      const l = geo.leafOfGroup[target.group];
      if (l >= 0) {
        const b = geo.leafBox[l];
        rect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, 2.5);
      }
      break;
    }
    case "switch": {
      const { sw } = layout;
      const [y, h] = barSpan(layout, target.sw, k);
      rect(sw.x[target.sw], y, sw.w[target.sw], h, 2.5);
      break;
    }
    case "group": {
      const i = geo.islandOfGroup[target.group];
      if (i >= 0) {
        const r = geo.islandRect[i];
        rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 0.5);
      }
      break;
    }
    case "pair": {
      const p = geo.pair;
      const i = target.pair;
      const X = (x: number) => x * k + view.x;
      const Y = (y: number) => y * k + view.y;
      ctx.beginPath();
      ctx.moveTo(X(p.x1[i]), Y(p.y1[i]));
      for (const c of linkPieces(p.x1[i], p.y1[i], p.x2[i], p.y2[i], p.route[i]))
        ctx.bezierCurveTo(X(c[2]), Y(c[3]), X(c[4]), Y(c[5]), X(c[6]), Y(c[7]));
      ctx.stroke();
      break;
    }
  }
  void scene;
}

/** The link label of a pair: its cable count at the middle of its curve. */
function linkLabel(ctx: CanvasRenderingContext2D, top: TopInput, pair: number): void {
  const { input, view } = top;
  const { scene, geo } = input;
  const p = geo.pair;
  const [wx, wy] = linkMiddle(p.x1[pair], p.y1[pair], p.x2[pair], p.y2[pair], p.route[pair]);
  const mx = wx * view.k + view.x;
  const my = wy * view.k + view.y;
  if (mx < 0 || mx > top.width || my < 0 || my > top.height) return;
  const n = scene.pairs.count[pair];
  ctx.globalAlpha = 1;
  pill(ctx, input, `${n} ${n === 1 ? "link" : "links"}`, mx + 6, my, 10.5);
}

export function drawTop(ctx: CanvasRenderingContext2D, top: TopInput): void {
  const { input, dpr } = top;
  const { colors } = input;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  // A node that fills much of the stage gets no frame: its parts say what is under the pointer.
  const opened = internalsWeight(TILE_W * top.view.k, top.width, top.height, "auto") > 0.5;
  if (top.pinned !== null) {
    ctx.strokeStyle = colors.select;
    ctx.lineWidth = 2;
    if (!(opened && top.pinned.kind === "node")) outline(ctx, top, top.pinned);
    if (top.pinned.kind === "pair") linkLabel(ctx, top, top.pinned.pair);
  }
  if (top.hover !== null) {
    ctx.strokeStyle = colors.hover;
    ctx.lineWidth = 1.5;
    if (!(opened && top.hover.kind === "node")) outline(ctx, top, top.hover);
    if (top.hover.kind === "pair") linkLabel(ctx, top, top.hover.pair);
  }
  if (top.box !== null) {
    const { x0, y0, x1, y1 } = top.box;
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = colors.select;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.select;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      Math.min(x0, x1) + 0.5,
      Math.min(y0, y1) + 0.5,
      Math.abs(x1 - x0),
      Math.abs(y1 - y0),
    );
  }
  ctx.restore();
  void T_B;
}

/** A soft outline in the background colour, so a link that runs under a title does not strike it out. */
function halo(ctx: CanvasRenderingContext2D, color: string, text: string, x: number, y: number) {
  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.strokeText(text, x, y);
  ctx.restore();
}
