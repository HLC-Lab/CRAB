// Drawing the node interior inside the scene map's tiles: a wiring diagram with thin frames, quiet
// fills and one accent per part type, in the tile's own rectangle in world units. Text is drawn in
// screen space by `drawInteriorText` at 11, 12 or 14 css px. Pure: no DOM, only canvas calls.

import { STATE_ORDER, UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabColors } from "@/lib/fabricDrawColors";
import type { View } from "@/lib/fabricMapView";
import { TILE_H, TILE_W, type SceneLayout } from "@/lib/fabricSceneLayout";
import type { Scene } from "@/lib/fabricSceneModel";
import { fade, internalsWeight, type InternalsMode, type LodWeights } from "@/lib/fabricSceneLod";
import { NAME_BAND, type Interior, type NodeBox } from "@/lib/fabricSceneNode";
import { hardwareOfModel } from "@/lib/fabricSceneCards";
import { groupTitle } from "@/lib/fabricNames";
import type { InteriorWire } from "@/lib/fabricSceneNodeWires";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";

/** The tile width in css px where the words of a drawing come in: below it, chips and wires only. */
const T_WORDS = 360;

export interface InteriorFrame {
  ctx: CanvasRenderingContext2D;
  scene: Scene;
  layout: SceneLayout;
  colors: FabColors;
  view: View;
  width: number;
  height: number;
  wt: LodWeights;
  dim: number;
  interiors: NodeInteriors | null;
  /** `on`: internals show as soon as a tile is wide enough; `auto` (default): when one fills. */
  internals?: InternalsMode;
  /** The fade, when the caller applies it itself (a texture knows nothing of the stage). */
  weight?: number;
  states?: AppliedStates | null;
  hoverPart?: { node: number; id: string } | null;
  tileIds: number[];
  tileCount: number;
}

interface Tile {
  n: number;
  x: number;
  y: number;
  interior: Interior;
}

/** How strongly the internals show at this zoom on this stage, 0 to 1. */
function weightOf(f: Pick<InteriorFrame, "view" | "width" | "height" | "internals">): number {
  return internalsWeight(TILE_W * f.view.k, f.width, f.height, f.internals ?? "auto");
}

function visibleTiles(f: Omit<InteriorFrame, "ctx" | "wt">): Tile[] {
  const out: Tile[] = [];
  const { view, layout, interiors } = f;
  const k = view.k;
  for (let i = 0; i < f.tileCount; i++) {
    const n = f.tileIds[i];
    const x = layout.nodes.x[n];
    const y = layout.nodes.y[n];
    const sx = x * k + view.x;
    const sy = y * k + view.y;
    if (sx + TILE_W * k < 0 || sx > f.width || sy + TILE_H * k < 0 || sy > f.height) continue;
    const interior = interiors?.interiorOf(n) ?? null;
    if (interior !== null) out.push({ n, x, y, interior });
  }
  return out;
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, b: NodeBox, r: number) {
  const radius = Math.max(0, Math.min(r, b.w / 2, b.h / 2));
  const x0 = x + b.x;
  const y0 = y + b.y;
  ctx.moveTo(x0 + radius, y0);
  ctx.arcTo(x0 + b.w, y0, x0 + b.w, y0 + b.h, radius);
  ctx.arcTo(x0 + b.w, y0 + b.h, x0, y0 + b.h, radius);
  ctx.arcTo(x0, y0 + b.h, x0, y0, radius);
  ctx.arcTo(x0, y0, x0 + b.w, y0, radius);
  ctx.closePath();
}

/** A quiet fill and a thin frame of one colour. */
function chips(
  ctx: CanvasRenderingContext2D,
  tile: Tile,
  boxes: NodeBox[],
  color: string,
  alpha: number,
  hair: number,
  opts: { fill?: number; dashed?: boolean; radius?: number } = {},
): void {
  if (boxes.length === 0) return;
  ctx.beginPath();
  for (const b of boxes) rounded(ctx, tile.x, tile.y, b, opts.radius ?? 3 * hair);
  ctx.globalAlpha = alpha * (opts.fill ?? 0.14);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = alpha * 0.85;
  ctx.strokeStyle = color;
  ctx.lineWidth = hair;
  ctx.setLineDash(opts.dashed ? [4 * hair, 3 * hair] : []);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** An orthogonal polyline with small rounded corners. */
function route(ctx: CanvasRenderingContext2D, x: number, y: number, w: InteriorWire, r: number) {
  const p = w.points;
  ctx.moveTo(x + p[0][0], y + p[0][1]);
  for (let i = 1; i < p.length - 1; i++) {
    ctx.arcTo(x + p[i][0], y + p[i][1], x + p[i + 1][0], y + p[i + 1][1], r);
  }
  ctx.lineTo(x + p[p.length - 1][0], y + p[p.length - 1][1]);
}

function drawWires(f: InteriorFrame, t: Tile, alpha: number, hair: number): void {
  const { ctx, colors } = f;
  const look: Record<string, [string, number]> = {
    cable: [colors.jobs[1], 1],
    stub: [colors.jobs[1], 1],
    pcie: [colors.text3, 1],
    nvlink: [colors.jobs[2], 1],
    socket: [colors.text2, 1.5],
    disk: [colors.text3, 1],
  };
  ctx.globalAlpha = alpha;
  // NVLink goes last over a halo of the background: what it crosses gets a gap, not a joint.
  const order = [...t.interior.wires].sort(
    (a, b) => Number(a.fact.kind === "nvlink") - Number(b.fact.kind === "nvlink"),
  );
  for (const wire of order) {
    const [color, width] = look[wire.fact.kind];
    const down = wire.fact.detail.endsWith("down");
    ctx.strokeStyle = color;
    // NVLink is as thick as its link count; on a small tile every line stays fine.
    const scale = Math.min(1, Math.max(0.45, f.view.k / 60));
    ctx.lineWidth = (width + (wire.fact.links ?? 0) * 0.25) * scale * hair;
    ctx.setLineDash(down ? [4 * hair, 3 * hair] : []);
    ctx.beginPath();
    route(ctx, t.x, t.y, wire, 5 * hair);
    if (wire.fact.kind === "nvlink") {
      const width = ctx.lineWidth;
      ctx.strokeStyle = colors.bg;
      ctx.lineWidth = width + 5 * scale * hair;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
    }
    ctx.stroke();
    if (wire.fact.kind === "cable") {
      // On out of the tile, to the leaf's lane.
      const [ex, ey] = wire.points[wire.points.length - 1];
      ctx.beginPath();
      ctx.moveTo(t.x + ex, t.y + ey);
      ctx.lineTo(t.x + ex - 0.5, t.y + ey);
      ctx.stroke();
    }
    if (wire.fact.kind === "stub") {
      const [ex, ey] = wire.points[wire.points.length - 1];
      ctx.beginPath();
      ctx.moveTo(t.x + ex, t.y + ey - 4 * hair);
      ctx.lineTo(t.x + ex, t.y + ey + 4 * hair);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
}

function drawCores(f: InteriorFrame, t: Tile, alpha: number, k: number): void {
  const { ctx, colors } = f;
  const split = (t.interior.model.threadsPerCore ?? 1) > 1;
  ctx.beginPath();
  for (const d of t.interior.domains) {
    for (const c of d.cores) {
      const x = t.x + c.x;
      const y = t.y + c.y;
      // Two halves for a core with two threads, when the dot is big enough to show it.
      if (split && c.w * k >= 5) {
        const half = c.w / 2 - 0.5 / k;
        ctx.rect(x, y, half, c.h);
        ctx.rect(x + c.w - half, y, half, c.h);
      } else ctx.rect(x, y, c.w, c.h);
    }
  }
  ctx.globalAlpha = alpha * 0.4;
  ctx.fillStyle = colors.jobs[4];
  ctx.fill();
}

/** Draw the shapes of every visible node's interior in world units (the engine's transform). */
export function drawInteriors(f: InteriorFrame): void {
  if (f.interiors === null || f.tileCount === 0) return;
  const alpha = (f.weight ?? weightOf(f)) * f.dim;
  if (alpha < 0.01) return;
  const tiles = visibleTiles(f);
  if (tiles.length === 0) return;
  const { ctx, colors } = f;
  const k = f.view.k;
  const hair = 1 / k;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  for (const t of tiles) {
    const i = t.interior;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(t.x, t.y, TILE_W, TILE_H);
    ctx.strokeStyle = colors.frameBorder;
    ctx.lineWidth = hair;
    ctx.strokeRect(t.x, t.y, TILE_W, TILE_H);

    chips(ctx, t, i.sockets, colors.text3, alpha, hair, { fill: 0.05, radius: 6 * hair });
    chips(ctx, t, i.domains, colors.jobs[4], alpha, hair, {
      fill: 0.07,
      dashed: !i.model.domainsKnown,
    });
    drawCores(f, t, alpha, k);
    drawWires(f, t, alpha, hair);

    const down = (n: number) => i.model.nics[n].ports.some((p) => p.up === false);
    const unknown = (id: string) => i.wiring.unlinked.has(id);
    i.gpus.forEach((g, n) => {
      chips(ctx, t, [g], colors.jobs[3], alpha, hair, { dashed: unknown(`gpu${n}`) });
    });
    i.nics.forEach((c, n) => {
      if (c.shared) {
        const behind = { x: c.x + 5 * hair, y: c.y - 5 * hair, w: c.w, h: c.h };
        chips(ctx, t, [behind], colors.jobs[1], alpha, hair, { fill: 0 });
      }
      // The card hides what passes behind it, so the shared card's second frame stays behind.
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colors.bg;
      ctx.beginPath();
      rounded(ctx, t.x, t.y, c, 3 * hair);
      ctx.fill();
      chips(ctx, t, [c], colors.jobs[1], alpha, hair, {
        fill: down(n) ? 0 : 0.14,
        dashed: down(n) || unknown(`nic${n}`),
      });
    });
    chips(ctx, t, i.disks, colors.jobs[6], alpha, hair);
    if (i.nvswitch !== null) {
      // The bar is whole; the thin lines that pass it stop short of it on both sides.
      const b = i.nvswitch;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(t.x + b.x - 4 * hair, t.y + b.y, b.w + 8 * hair, b.h);
      chips(ctx, t, [b], colors.jobs[2], alpha, hair, { fill: 0.5, radius: 0 });
      // Its own GPU links still reach it.
      ctx.strokeStyle = colors.jobs[2];
      ctx.lineWidth = 2.5 * hair;
      ctx.beginPath();
      for (const w of i.wires) {
        if (w.fact.to !== "nvsw") continue;
        const [x, y] = w.points[w.points.length - 1];
        ctx.moveTo(t.x + x - 5 * hair, t.y + y);
        ctx.lineTo(t.x + x, t.y + y);
      }
      ctx.stroke();
    }
    for (const s of i.switches) {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(t.x + s.x + s.w / 2, t.y + s.y + s.h / 2, s.w / 2, 0, Math.PI * 2);
      ctx.fillStyle = colors.bg;
      ctx.fill();
      ctx.strokeStyle = colors.text2;
      ctx.lineWidth = 1.2 * hair;
      ctx.stroke();
    }
  }

  const hover = f.hoverPart ?? null;
  const hovered = hover && tiles.find((t) => f.scene.nodes.host[t.n] === hover.node);
  if (hover && hovered) {
    const box = partBox(hovered.interior, hover.id);
    if (box !== null) {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = colors.hover;
      ctx.lineWidth = 1.5 * hair;
      ctx.beginPath();
      rounded(ctx, hovered.x, hovered.y, box, 3 * hair);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function partBox(interior: Interior, id: string): NodeBox | null {
  const n = Number(id.replace(/\D/g, ""));
  if (id.startsWith("gpu")) return interior.gpus.find((g) => g.index === n) ?? null;
  if (id.startsWith("nic")) return interior.nics.find((c) => c.index === n) ?? null;
  if (id.startsWith("numa")) return interior.domains.find((d) => d.id === n) ?? null;
  if (id === "nvsw") return interior.nvswitch;
  if (id.startsWith("sw")) return interior.switches.find((s) => s.id === id) ?? null;
  return id.startsWith("disk") ? (interior.disks[n] ?? null) : null;
}

/** The longest of `options` that fits `room` css px with the context's font, or null. */
export function pickText(
  ctx: CanvasRenderingContext2D,
  options: readonly string[],
  room: number,
): string | null {
  return options.find((t) => t !== "" && ctx.measureText(t).width <= room) ?? null;
}

/** The node's name and state in the band under its drawing. */
function drawName(
  ctx: CanvasRenderingContext2D,
  f: Omit<InteriorFrame, "ctx" | "wt">,
  t: Tile,
): void {
  const { view, colors, scene } = f;
  const k = view.k;
  const left = (t.x + 0.3) * k + view.x;
  const y = (t.y + NAME_BAND / 2) * k + view.y;
  const code = f.states ? f.states.codes[scene.nodes.host[t.n]] : UNKNOWN_BUCKET;
  ctx.textAlign = "left";
  ctx.font = `600 ${TILE_W * k >= T_WORDS ? 14 : 11}px ${colors.mono}`;
  ctx.fillStyle = colors.text;
  const name = scene.hostOf(t.n);
  ctx.fillText(name, left, y);
  let from = left + ctx.measureText(name).width + 12;
  ctx.font = `11px ${colors.mono}`;
  if (code !== UNKNOWN_BUCKET) {
    ctx.fillStyle = colors.states[code];
    ctx.fillRect(from, y - 4, 8, 8);
    ctx.fillStyle = colors.text2;
    ctx.fillText(STATE_ORDER[code], from + 13, y);
    from += 13 + ctx.measureText(STATE_ORDER[code]).width + 20;
  }
  if (TILE_W * k < T_WORDS) return;
  ctx.fillStyle = colors.text2;
  const line = pickText(
    ctx,
    hardwareOfModel(t.interior.model),
    (t.x + TILE_W) * k + view.x - from - 8,
  );
  if (line !== null) ctx.fillText(line, from, y);
}

/** The words of the visible drawings, in css px over the map. */
export function drawInteriorText(
  ctx: CanvasRenderingContext2D,
  f: Omit<InteriorFrame, "ctx" | "wt"> & { wt: LodWeights; dpr: number },
): void {
  if (f.interiors === null || f.tileCount === 0) return;
  const alpha = (f.weight ?? weightOf(f)) * f.dim;
  if (alpha < 0.01) return;
  const { view, colors } = f;
  const k = view.k;
  const words = fade(TILE_W * k, T_WORDS) * alpha;
  ctx.save();
  ctx.textBaseline = "middle";
  for (const t of visibleTiles(f)) {
    ctx.globalAlpha = alpha;
    drawName(ctx, f, t);
    if (words < 0.02) continue;
    ctx.globalAlpha = words;
    for (const label of t.interior.labels) {
      const { box, size } = label;
      if (box.h * k < size) continue;
      ctx.font = `${size}px ${colors.mono}`;
      const leaf = f.scene.leaves?.[f.scene.nodes.leaf?.[t.n] ?? -1];
      const options =
        label.cables !== undefined && leaf !== undefined
          ? [
              `${label.options[0]} to ${groupTitle(f.scene.index, leaf.group, null)}`,
              ...label.options,
            ]
          : label.options;
      const text = pickText(ctx, options, box.w * k - 4);
      if (text === null) continue;
      const centre = label.align === "center";
      ctx.textAlign = centre ? "center" : "left";
      ctx.fillStyle = label.tone === "text" ? colors.text : colors.text2;
      const x = t.x + box.x + (centre ? box.w / 2 : 0);
      ctx.fillText(text, x * k + view.x + (centre ? 0 : 2), (t.y + box.y + box.h / 2) * k + view.y);
    }
  }
  ctx.restore();
}
