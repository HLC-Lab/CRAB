// The documented network on the canvas: rows of switch glyphs (the spines of an island, the groups
// of the core), the fan a leaf's uplink bundle makes towards them and the band the core's switches
// sit in. Drawn only when the fabric has `physical`; everything else is Slurm's tree as before. A
// row too small for its glyphs stays the plain bar, and the fan then stays the plain bus line. The
// words on the links are `fabricDrawLinkLabels.ts`; the island-to-core wiring is `fabricDrawWiring.ts`.

import {
  DIM_ALPHA,
  crisp,
  fanOfCable,
  halo,
  plate,
  roundedPath,
  rowShown,
  seen,
  sx,
  sy,
  textWidth,
  type Fan,
  type Pass,
} from "@/lib/fabricDrawCore";
import { baseWidth } from "@/lib/fabricDrawCables";
import { loadBin, loadWidth } from "@/lib/fabricDrawTraffic";
import { coreBand, fanWindow, glyphCentres, switchRow, type SwitchRow } from "@/lib/fabricPhysical";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// ---------------------------------------------------------------------------------------------
// Glyph rows

/** Pixel size of one glyph of a row at this zoom: width, height. */
function glyphSize(p: Pass, row: SwitchRow, xs: number[]): [number, number] {
  const pitch = (xs.length > 1 ? xs[1] - xs[0] : row.w) * p.k;
  const w = clamp(pitch * 0.72, 3, 14);
  return [w, clamp(w * 0.7, 4, 9)];
}

/** The groups whose switch the level draws: the roots at machine level (the tiles have none), else all on screen. */
function barGroups(p: Pass): number[] {
  if (p.lod === "machine") return p.f.layout.roots;
  const out: number[] = [];
  for (let i = 0; i < p.groupCount; i++) out.push(p.sc.groups[i]);
  return out;
}

export function drawSwitchRows(p: Pass): void {
  if (p.f.index.physical == null) return;
  const { ctx } = p;
  const { layout, colors, index } = p.f;
  const lower = new GlyphBatch(ctx);
  const upper = new GlyphBatch(ctx);
  for (const g of barGroups(p)) {
    const row = switchRow(layout, index, g);
    if (row === null) continue;
    const shown = rowShown(p, g);
    if (shown === null) {
      noteSwitches(p, row);
      continue;
    }
    if (row.x + row.w < p.x0 || row.x > p.x1 || row.y + row.h < p.y0 || row.y > p.y1) continue;
    const xs = glyphCentres(row);
    const [w, h] = glyphSize(p, row, xs);
    const target = row.kind.level >= 2 ? upper : lower;
    const top = sy(p, row.y);
    for (const x of xs) {
      const left = sx(p, x) - w / 2;
      if (left + w < 0 || left > p.f.width) continue;
      target.round(left, top, w, h, Math.min(2, h * 0.3));
    }
  }
  lower.fill(colors.barCell);
  upper.fill(colors.barTop);
}

/** Rounded rects collected first and filled in one go, so a row of glyphs is one path. */
class GlyphBatch {
  private readonly rects: [number, number, number, number, number][] = [];
  constructor(private readonly ctx: CanvasRenderingContext2D) {}
  round(x: number, y: number, w: number, h: number, r: number): void {
    this.rects.push([x, y, w, h, r]);
  }
  fill(color: string): void {
    if (this.rects.length === 0) return;
    const { ctx } = this;
    ctx.beginPath();
    for (const [x, y, w, h, r] of this.rects) {
      if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
      else ctx.rect(x, y, w, h);
    }
    ctx.fillStyle = color;
    ctx.fill();
    this.rects.length = 0;
  }
}

/** A row too small for glyphs says its count in words, above the plain bar of the top switch. */
function noteSwitches(p: Pass, row: SwitchRow): void {
  if (p.lod !== "machine" || row.kind.level < 2) return;
  const g = p.f.layout.groups[row.group];
  if (g.bar === null) return;
  const noun = /switch/i.test(row.kind.name) ? "" : " switches";
  const groups = row.groups > 1 ? ` · ${row.groups} groups` : "";
  const text = `${row.count} ${row.kind.name}${noun}${groups}`;
  const { ctx } = p;
  ctx.font = `11px ${p.f.colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const x = sx(p, g.bar.x + g.bar.w / 2);
  const y = sy(p, g.bar.y) - 9;
  if (y < 8 || x < textWidth(p, text) / 2 || x > p.f.width - textWidth(p, text) / 2) return;
  halo(p, text, x, y, p.f.colors.text2);
  ctx.textAlign = "left";
}

// ---------------------------------------------------------------------------------------------
// Fans

function fanSeen(p: Pass, fan: Fan): boolean {
  const minX = Math.min(fan.x1, fan.row.x);
  const maxX = Math.max(fan.x1, fan.row.x + fan.row.w);
  return maxX >= p.x0 && minX <= p.x1 && fan.y1 >= p.y0 && fan.ay <= p.y1;
}

/** Most lines a frame spends on the single cables of fans; past it a fan is its bundle line only. */
const FAN_LINES_MAX = 4000;

/**
 * The fans on screen: one per leaf uplink whose line (not whose leaf) is in view. Walking the
 * leaves' uplinks and not the leaves in view keeps a bundle whose leaf is off screen: it crosses the
 * view all the same, up to the row of spines.
 */
export function fansInView(p: Pass): Fan[] {
  const fans: Fan[] = [];
  if (p.f.index.physical == null || p.lod === "machine") return fans;
  const { leafUplinks } = p.cache;
  for (let i = 0; i < leafUplinks.length; i++) {
    const fan = fanOfCable(p, leafUplinks[i]);
    if (fan !== null && fanSeen(p, fan)) fans.push(fan);
  }
  return fans;
}

/** Add the lines of fans to the current path: the single cables to the spines, or the bundle lines. */
export function traceFans(p: Pass, list: Fan[], fanOut: boolean): void {
  const { ctx } = p;
  ctx.beginPath();
  const centres = new Map<SwitchRow, number[]>();
  for (const fan of list) {
    const x1 = sx(p, fan.x1);
    const y1 = sy(p, fan.y1);
    if (!fanOut) {
      ctx.moveTo(crisp(p, x1), crisp(p, y1));
      ctx.lineTo(sx(p, fan.ax), sy(p, fan.ay));
      continue;
    }
    const xs = centres.get(fan.row) ?? glyphCentres(fan.row);
    centres.set(fan.row, xs);
    for (const j of fanWindow(fan.row, fan.x1)) {
      ctx.moveTo(crisp(p, x1), crisp(p, y1));
      ctx.lineTo(sx(p, xs[j]), sy(p, fan.ay));
    }
  }
}

export function drawFans(p: Pass): void {
  if (p.f.index.physical == null || p.lod === "machine") return;
  const { ctx } = p;
  const { colors, cableLoad } = p.f;
  const all = fansInView(p);
  if (all.length === 0) return;
  // A selection lights some fans (the overlay draws those) and dims the rest.
  const focus = p.focus;
  const fans = focus === null ? all : all.filter((fan) => focus.cables[fan.cable] === 0);
  if (fans.length === 0) return;
  const fanOut = fans.length * 6 <= FAN_LINES_MAX;
  const dim = focus === null ? 1 : DIM_ALPHA;

  ctx.lineCap = "butt";
  if (cableLoad == null) {
    if (fanOut) {
      ctx.globalAlpha = 0.22 * dim;
      traceFans(p, fans, true);
      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.uplink;
      ctx.stroke();
    }
    ctx.globalAlpha = dim;
    traceFans(p, fans, false);
    ctx.lineWidth = baseWidth(p, "uplink") * 0.9;
    ctx.strokeStyle = colors.uplink;
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }
  // Traffic: the fan takes the load of the leaf's uplink, in the same ramp the plain cables use.
  const bins = colors.ramp.length;
  for (let bin = 0; bin <= bins; bin++) {
    const dashedPass = bin === bins;
    const list = fans.filter((fan) => {
      const dashed = cableLoad.dashed[fan.cable] !== 0;
      if (dashed !== dashedPass) return false;
      return dashedPass || loadBin(cableLoad.value[fan.cable], bins) === bin;
    });
    if (list.length === 0) continue;
    const color = dashedPass ? colors.uplink : colors.ramp[bin];
    if (dashedPass) ctx.setLineDash([4, 3]);
    if (fanOut) {
      ctx.globalAlpha = 0.3;
      traceFans(p, list, true);
      ctx.lineWidth = 1;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    traceFans(p, list, false);
    ctx.lineWidth = dashedPass
      ? Math.max(1, baseWidth(p, "uplink") * 0.8)
      : loadWidth(baseWidth(p, "uplink"), bin, bins);
    ctx.strokeStyle = color;
    ctx.stroke();
    if (dashedPass) ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------------------------------------
// The core band

/** The blocks of the top group's switches, under the cables that reach it. */
export function drawCoreBand(p: Pass): void {
  if (p.f.index.physical == null) return;
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  ctx.beginPath();
  let any = false;
  for (const g of layout.roots) {
    const band = coreBand(layout, index, g);
    if (band === null || !seen(p, band)) continue;
    for (const b of band.blocks) {
      if (b.h * p.k < 12) continue;
      roundedPath(ctx, sx(p, b.x), sy(p, b.y), b.w * p.k, b.h * p.k, Math.min(6, 0.9 * p.k));
      any = true;
    }
  }
  if (!any) return;
  ctx.fillStyle = colors.frame;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.frameBorder;
  ctx.stroke();
}

/** The band's title and the name of each block, where the zoom leaves room for them above the glyphs. */
export function drawCoreLabels(p: Pass): void {
  if (p.f.index.physical == null) return;
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  ctx.font = `11px ${colors.mono}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const g of layout.roots) {
    const band = coreBand(layout, index, g);
    if (band === null || !seen(p, band) || band.blocks.length === 0) continue;
    const blockTop = sy(p, band.blocks[0].y);
    const gap = blockTop - sy(p, band.y);
    if (gap >= 14) {
      const x = Math.max(6, sx(p, band.x) + 6);
      const y = sy(p, band.y) + gap / 2;
      const w = textWidth(p, band.title);
      if (x + w <= p.f.width && y >= 7) {
        plate(p, band.title, x, y, colors.text2);
        p.labels.push(x - 3, y - 7, x + w + 3, y + 7);
      }
    }
    // A block's name needs the room between its top and the glyph row.
    if (blockTop + 16 > sy(p, band.rowY)) continue;
    for (const b of band.blocks) {
      const x = sx(p, b.x) + 8;
      const y = sy(p, b.y) + 10;
      const w = textWidth(p, b.label);
      if (w > b.w * p.k - 12 || x + w > p.f.width || x < 0 || y < 7) continue;
      ctx.fillStyle = colors.text3;
      ctx.fillText(b.label, x, y);
      p.labels.push(x - 3, y - 7, x + w + 3, y + 7);
    }
  }
}
