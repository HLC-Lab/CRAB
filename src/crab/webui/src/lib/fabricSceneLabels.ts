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
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { internalsWeight, T_B, type LodWeights } from "@/lib/fabricSceneLod";
import { hardwareParts } from "@/lib/fabricSceneGroups";
import { rateText } from "@/lib/fabricPhysical";
import { TIER_CORE, TIER_SPINE, type Scene } from "@/lib/fabricSceneModel";

function font(ctx: CanvasRenderingContext2D, input: SceneDrawInput, size: number): void {
  ctx.font = `${size}px ${input.colors.mono}`;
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

/** The island title that fits: the long form inside `inner` px, a shorter one up to `outer` px. */
function islandTitle(
  ctx: CanvasRenderingContext2D,
  input: SceneDrawInput,
  island: number,
  inner: number,
  outer: number,
): string | null {
  const { scene } = input;
  const isl = scene.islands[island];
  const kind = isl.kind >= 0 ? scene.index.physical?.kinds[isl.kind] : undefined;
  const name = groupTitle(scene.index, isl.group, null);
  const spines = isl.spines.length;
  const leaves = isl.leaves.length;
  const parts = [name];
  if (kind?.name && !name.toLowerCase().includes(kind.name.toLowerCase())) parts.push(kind.name);
  const long =
    spines > 0
      ? [...parts, countOf(spines, "spine"), countOf(leaves, "leaf", "leaves")].join(" · ")
      : parts.join(" · ");
  const fits = (t: string, room: number) => ctx.measureText(t).width <= room;
  if (fits(long, inner)) return long;
  const compact = name.replace(/ (island|cell|group)(?= )/i, "");
  return (
    [parts.join(" · "), name, compact, String(isl.index + 1)].find((t) => fits(t, outer)) ?? null
  );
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

  // Core group titles.
  font(ctx, input, 11);
  ctx.fillStyle = colors.text3;
  /** Where each core title ends and its baseline, so a switch name does not land on it. */
  const titles: { x0: number; x1: number; y: number }[] = [];
  for (const b of layout.coreBoxes) {
    const sx = toX(b.x);
    const sy = toY(b.y);
    if (b.w * k < 90 || sx > width || sx + b.w * k < 0 || sy < -20 || sy > height) continue;
    const text = b.label + (scene.coreWidth > 1 ? ` · ${scene.coreWidth} switches` : "");
    halo(ctx, colors.bg, text, Math.max(4, sx + 6), sy - 8);
    ctx.fillText(text, Math.max(4, sx + 6), sy - 8);
    const x0 = Math.max(4, sx + 6);
    titles.push({ x0, x1: x0 + ctx.measureText(text).width, y: sy - 8 });
  }

  // Island titles, in the visible part of the frame. The long form stays inside its frame; a short
  // one may run on into the gap up to where the next frame in its row begins.
  font(ctx, input, 10.5);
  const shown = layout.frames
    .map((fr) => ({ fr, sx: toX(fr.x), sy: toY(fr.y), fw: fr.w * k }))
    .filter(
      (v) =>
        v.fw >= 24 && v.sx <= width && v.sx + v.fw >= 0 && v.sy <= height && v.sy + v.fr.h * k >= 0,
    )
    .sort((a, b) => a.sy - b.sy || a.sx - b.sx);
  shown.forEach((v, i) => {
    const { fr, sx, sy, fw } = v;
    const x0 = Math.max(3, sx - 2);
    const next = shown[i + 1];
    const limit = next !== undefined && Math.abs(next.sy - sy) < 1 ? next.sx - 4 : width - 4;
    const inner = Math.min(sx + fw + 2, width) - x0;
    const title = islandTitle(ctx, input, fr.island, inner, Math.max(inner, limit - x0));
    if (title === null) return;
    // Just below the frame when there is room, so the title never sits on the leaf blocks.
    const below = sy + fr.h * k + 11;
    const by = below <= height - 8 ? below : Math.min(height - 12, sy + fr.h * k - 9);
    if (by < 10) return;
    ctx.fillStyle = colors.text;
    halo(ctx, colors.bg, title, x0, by);
    ctx.fillText(title, x0, by);
  });

  // Hardware block titles, under each frame: GPUs, cores, memory and the node count.
  if (layout.blocks.length > 0 && scene.hardware !== null && wt.lane > 0.05) {
    font(ctx, input, 10.5);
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

  // Switch labels from level B, where the bar is wide enough to carry its name.
  if (wt.B + wt.C + wt.D > 0.5) {
    font(ctx, input, 10);
    ctx.fillStyle = colors.text3;
    const { sw } = layout;
    for (let s = 0; s < scene.switches.n; s++) {
      const wpx = sw.w[s] * k;
      if (wpx < 36) continue;
      const sx = toX(sw.x[s]);
      const sy = toY(sw.y[s]);
      if (sx > width || sx + wpx < 0 || sy < -10 || sy > height + 10) continue;
      const tier = scene.switches.tier[s];
      const alone = tier === 0 ? aloneSwitchLabels(scene, s) : null;
      const label =
        alone !== null
          ? (alone.find((t) => ctx.measureText(t).width <= wpx + 24) ?? "")
          : tier === TIER_CORE
            ? scene.labelOf(s)
            : tier === TIER_SPINE
              ? `spine ${scene.switches.index[s] + 1}`
              : scene.labelOf(s);
      if (label === "" || ctx.measureText(label).width > wpx + 24) continue;
      const x = Math.max(2, sx + 2);
      const y = sy - Math.max(7, sw.h[s] * k * 0.3 + 7);
      const right = x + ctx.measureText(label).width;
      if (titles.some((t) => Math.abs(t.y - y) < 12 && x < t.x1 + 6 && right > t.x0 - 6)) continue;
      ctx.fillText(label, x, y);
    }
  }

  // Node names over big tiles, until the card or the interior carries the name.
  const nameWeight = scene.small ? 0 : wt.name * (1 - Math.max(wt.card, wt.E1));
  if (nameWeight > 0.02 && tileCount > 0 && tileCount < 1200) {
    // Whole sizes, so a zoom re-uses the strings already rasterised.
    const size = Math.round(Math.min(12, Math.max(9, k * 0.55)));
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
      rect(sw.x[target.sw], sw.y[target.sw], sw.w[target.sw], sw.h[target.sw], 2.5);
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
