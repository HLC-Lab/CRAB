// The documented network on the canvas: rows of switch glyphs (the spines of an island, the groups
// of the core), the fan a leaf's uplink bundle makes towards them, the label of an island's uplink
// to the core, the lines of a node's links and their words at close range. Drawn only when the
// fabric has `physical`; everything else is Slurm's tree as before. A row too small for its glyphs
// stays the plain bar, and the fan then stays the plain bus line.

import {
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
import {
  contentionOf,
  coreBand,
  fanWindow,
  glyphCentres,
  kindOfGroup,
  nodeLinksText,
  switchRow,
  upLinksText,
  type SwitchRow,
} from "@/lib/fabricPhysical";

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

export function drawFans(p: Pass): void {
  if (p.f.index.physical == null || p.lod === "machine") return;
  const { ctx } = p;
  const { colors, cableLoad } = p.f;
  const fans: Fan[] = [];
  const centres = new Map<SwitchRow, number[]>();
  for (let i = 0; i < p.leafCount; i++) {
    const cable = p.cache.uplinkOf[p.sc.leaves[i]];
    if (cable < 0) continue;
    const fan = fanOfCable(p, cable);
    if (fan !== null && fanSeen(p, fan)) fans.push(fan);
  }
  if (fans.length === 0) return;

  const trace = (list: Fan[], fanOut: boolean) => {
    ctx.beginPath();
    for (const fan of list) {
      const xs = centres.get(fan.row) ?? glyphCentres(fan.row);
      centres.set(fan.row, xs);
      const x1 = sx(p, fan.x1);
      const y1 = sy(p, fan.y1);
      if (!fanOut) {
        ctx.moveTo(crisp(p, x1), crisp(p, y1));
        ctx.lineTo(sx(p, fan.ax), sy(p, fan.ay));
        continue;
      }
      for (const j of fanWindow(fan.row, fan.x1)) {
        ctx.moveTo(crisp(p, x1), crisp(p, y1));
        ctx.lineTo(sx(p, xs[j]), sy(p, fan.ay));
      }
    }
  };

  ctx.lineCap = "butt";
  if (cableLoad == null) {
    ctx.globalAlpha = 0.22;
    trace(fans, true);
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.uplink;
    ctx.stroke();
    ctx.globalAlpha = 1;
    trace(fans, false);
    ctx.lineWidth = baseWidth(p, "uplink") * 0.9;
    ctx.stroke();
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
    ctx.globalAlpha = 0.3;
    trace(list, true);
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.globalAlpha = 1;
    trace(list, false);
    ctx.lineWidth = dashedPass
      ? Math.max(1, baseWidth(p, "uplink") * 0.8)
      : loadWidth(baseWidth(p, "uplink"), bin, bins);
    ctx.stroke();
    if (dashedPass) ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------------------------------------
// Words on the cables

/** Whether a label box (x0, y0, x1, y1 in pixels) touches a label already drawn this frame. */
function touches(p: Pass, x0: number, y0: number, x1: number, y1: number): boolean {
  const { labels } = p;
  for (let i = 0; i < labels.length; i += 4) {
    if (x0 < labels[i + 2] && x1 > labels[i] && y0 < labels[i + 3] && y1 > labels[i + 1])
      return true;
  }
  return false;
}

/**
 * Whether a pixel box touches a group other than `own` and its ancestors: the island beside it, the
 * row above it. A label that would read as belonging to one of those is left out.
 */
function crossesOthers(
  p: Pass,
  own: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const { layout, index } = p.f;
  const skip = new Set<number>([own]);
  for (let a = index.groups[own].parent; a !== -1; a = index.groups[a].parent) skip.add(a);
  const list: ArrayLike<number> = p.lod === "machine" ? layout.tiles : p.sc.groups;
  const count = p.lod === "machine" ? layout.tiles.length : p.groupCount;
  for (let i = 0; i < count; i++) {
    const g = list[i];
    if (skip.has(g)) continue;
    const r = layout.groups[g];
    if (!r.placed) continue;
    if (sx(p, r.x) < x1 && sx(p, r.x + r.w) > x0 && sy(p, r.y) < y1 && sy(p, r.y + r.h) > y0) {
      return true;
    }
  }
  return false;
}

/**
 * The label of the uplink of an island (or any group of a documented kind that is not a leaf):
 * "160 × 400 Gb/s · 2:1", on that group's own bundle at its top edge: in its header band where it
 * fits beside the name, else just above the frame. It sits on a plate, so the rail and the bundle
 * stop at it, and it is left out where it would touch another group or label: never next to a
 * neighbour.
 */
export function drawUplinkLabels(p: Pass): void {
  if (p.f.index.physical == null || p.f.cableLoad != null) return;
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  const half = 7;
  ctx.font = `11px ${colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  layout.cables.forEach((c, i) => {
    if (c.kind !== "uplink") return;
    const g = p.cache.cableFrom[i];
    if (g < 0 || index.groups[g].level === 0) return;
    const kind = kindOfGroup(index, g);
    if (kind === null || !kind.up_links) return;
    const own = layout.groups[g];
    // At machine level an island is a tile; below it the label has the header's room.
    if (p.lod === "machine" ? p.cache.tileFlag[g] !== 1 : !p.layers.uplinks) return;
    const contention = contentionOf(index, g);
    const text = contention
      ? `${upLinksText(kind.up_links)} · ${contention}`
      : upLinksText(kind.up_links);
    const width = textWidth(p, text);
    const x = sx(p, c.x1);
    if (x - width / 2 < 0 || x + width / 2 > p.f.width) return;
    const at: number[] = [];
    if (own.bar !== null) {
      const bandPx = (own.bar.y - own.y) * p.k;
      if (bandPx >= 2 * half && width + 12 <= own.w * p.k) at.push(sy(p, own.y) + bandPx / 2);
    }
    at.push(sy(p, own.y) - half - 2);
    const x0 = x - width / 2 - 3;
    const x1 = x + width / 2 + 3;
    const y = at.find(
      (v) =>
        v >= half + 1 &&
        v <= p.f.height - half &&
        !touches(p, x0, v - half, x1, v + half) &&
        !crossesOthers(p, g, x0, v - half, x1, v + half),
    );
    if (y === undefined) return;
    plate(p, text, x, y, colors.text2, half);
    p.labels.push(x0, y - half, x1, y + half);
  });
  ctx.textAlign = "left";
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

/** The words of a node's links beside its cable, where the nodes are far enough apart to hold them. */
export function drawNodeLinkLabels(p: Pass): void {
  if (p.f.index.physical == null || !p.layers.nodeCables) return;
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  const pitch = p.k * 1.6;
  if (pitch < 90) return;
  ctx.font = `11px ${colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < p.nodeCount; i++) {
    const node = p.sc.nodes[i];
    const leaf = index.leafOf[node];
    if (leaf < 0 || Number.isNaN(layout.portX[node])) continue;
    const nl = kindOfGroup(index, leaf)?.node_links;
    if (!nl) continue;
    const text = nodeLinksText(nl);
    const short = nl.count > 1 ? `${nl.count} × ${nl.gbps} Gb/s` : `${nl.gbps} Gb/s`;
    const label = textWidth(p, text) + 8 <= pitch ? text : short;
    const x = sx(p, layout.portX[node]);
    const y = (sy(p, layout.portY[node]) + sy(p, layout.nodeY[node] - 0.5)) / 2;
    if (x < 0 || x > p.f.width || y < 0 || y > p.f.height) continue;
    plate(p, label, x, y, colors.text3);
  }
  ctx.textAlign = "left";
}
