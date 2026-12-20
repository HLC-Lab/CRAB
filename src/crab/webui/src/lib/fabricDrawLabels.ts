// Text on the map: group names, leaf names, plane names and the ring's link count. Labels keep
// clear of each other and are dropped where they do not fit.

import { countOf } from "@/lib/plural";
import {
  FRAME_LABEL_PX,
  groupSel,
  halo,
  plate,
  seen,
  sx,
  sy,
  textWidth,
  type Pass,
} from "@/lib/fabricDrawCore";
import { BUCKET_COUNT, UNKNOWN_BUCKET } from "@/lib/fabricIndex";
import { barPx } from "@/lib/fabricDrawGroups";
import { groupTitle, layoutHint } from "@/lib/fabricNames";
import { fitLine, leafFactOptions, physicalFacts } from "@/lib/fabricPhysical";

/** Line height of the two-line tile label (name, then count). */
const LINE_PX = 14;
/** Gap between a tile and a name placed outside it on a ring. */
const RING_LABEL_GAP = 6;
/** The gap between two leaves, in world units: a leaf's header may reach into it. */
const LEAF_GAP = 1.6;
/** A tile shorter than this has no room for a name: it would run through the frame. */
const HEADER_MIN_PX = 20;
/** A documented group's name goes in the band above its switch row when the band is this tall. */
const BAND_MIN_PX = 14;
const BAND_TEXT_PX = 14;
/** Distance from a frame's top edge to the middle of its name at the least. */
const NAME_TOP_PX = 4.5;

/** The one count a tile carries: its idle nodes, or its size when there is no state to count. */
export function tileCount(p: Pass, group: number): string {
  const total = p.f.index.groups[group].count;
  const states = p.f.states;
  if (states === null || states.counts[group * BUCKET_COUNT + UNKNOWN_BUCKET] === total) {
    return countOf(total, "node");
  }
  return `${states.counts[group * BUCKET_COUNT].toLocaleString("en-US")} idle`;
}

/**
 * A ring group's name sits on the side of its tile away from the ring centre, so neighbours on the
 * circle never run into each other. Returns the centre of a box `w` x `h` pixels, or null when the
 * layout has no ring or the group is no tile of it.
 */
function ringLabelBox(
  p: Pass,
  group: number,
  w: number,
  h: number,
): { x: number; y: number; ux: number; uy: number } | null {
  const { ring } = p.f.layout;
  if (ring === null || p.cache.tileFlag[group] !== 1) return null;
  const g = p.f.layout.groups[group];
  const cx = sx(p, g.x + g.w / 2);
  const cy = sy(p, g.y + g.h / 2);
  let ux = cx - sx(p, ring.cx);
  let uy = cy - sy(p, ring.cy);
  const len = Math.hypot(ux, uy);
  if (len < 1e-6) {
    ux = 0;
    uy = -1;
  } else {
    ux /= len;
    uy /= len;
  }
  // Distance from the tile's centre to its edge along the direction, then half the label's own
  // extent along it: the box then just clears the tile.
  const hx = (g.w * p.k) / 2;
  const hy = (g.h * p.k) / 2;
  const edge = Math.min(
    Math.abs(ux) < 1e-9 ? Infinity : hx / Math.abs(ux),
    Math.abs(uy) < 1e-9 ? Infinity : hy / Math.abs(uy),
  );
  const reach = edge + RING_LABEL_GAP + (Math.abs(ux) * w) / 2 + (Math.abs(uy) * h) / 2;
  return { x: cx + ux * reach, y: cy + uy * reach, ux, uy };
}

export function drawGroupLabels(p: Pass): void {
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  ctx.font = `${FRAME_LABEL_PX}px ${colors.mono}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (p.lod === "machine") {
    for (const t of layout.tiles) {
      const g = layout.groups[t];
      if (!g.placed || !seen(p, g)) continue;
      const id = groupTitle(index, t, layoutHint(layout));
      const count = tileCount(p, t);
      const hot = groupSel(p, t) === 2 ? colors.text : colors.text2;
      if (layout.ring !== null) {
        // On a ring the tile stays bare; its name and count sit outside, away from the centre.
        const w = Math.max(textWidth(p, id), textWidth(p, count));
        const at = ringLabelBox(p, t, w, 2 * LINE_PX);
        if (at === null) continue;
        ctx.textAlign = "center";
        halo(p, id, at.x, at.y - LINE_PX / 2, hot);
        halo(p, count, at.x, at.y + LINE_PX / 2, colors.text3);
        ctx.textAlign = "left";
        continue;
      }
      // The name goes where its text fits the tile; no zoom or size threshold decides it.
      const room = g.w * p.k - 12;
      // A documented group adds its facts to its name when the tile is wide enough for both.
      const facts = physicalFacts(index, t);
      const title = fitLine(
        facts ? [`${id} · ${facts}`, id] : [id],
        (s) => textWidth(p, s) <= room,
      );
      if (g.h * p.k < HEADER_MIN_PX || title === null) continue;
      plate(p, title, sx(p, g.x) + 6, sy(p, g.y) + 12, hot);
      if (g.h * p.k >= 40) {
        // "39 idle" where it fits, else the bare number: every tile keeps its count.
        const short = count.split(" ")[0];
        const line = textWidth(p, count) <= room ? count : textWidth(p, short) <= room ? short : "";
        if (line) plate(p, line, sx(p, g.x) + 6, sy(p, g.y) + 12 + LINE_PX, colors.text3);
      }
    }
    return;
  }
  for (let i = 0; i < p.groupCount; i++) {
    const g = layout.groups[p.sc.groups[i]];
    if (!g.framed) continue;
    if (!g.bar && layout.ring !== null) {
      const id = groupTitle(index, p.sc.groups[i], layoutHint(layout));
      const w = textWidth(p, id);
      const at = ringLabelBox(p, p.sc.groups[i], w, LINE_PX);
      if (at === null) continue;
      ctx.textAlign = "center";
      halo(p, id, at.x, at.y, groupSel(p, p.sc.groups[i]) === 2 ? colors.text : colors.text2);
      ctx.textAlign = "left";
      p.labels.push(at.x - w / 2, at.y - 7, at.x + w / 2, at.y + 7);
      continue;
    }
    // The header row, left of the switch bar when there is one. A group with no switch has no
    // header: its name goes just above the frame. A name too wide for the row beside the bar is
    // drawn over the bar's row instead, as long as it fits inside the tile and clear of other
    // names. Leaf names that would touch it are dropped.
    const left = sx(p, g.x) + 6;
    const name = groupTitle(index, p.sc.groups[i], layoutHint(layout));
    const frameRoom = sx(p, g.x + g.w) - left - 6;
    const facts = physicalFacts(index, p.sc.groups[i]);
    const id = fitLine(
      facts ? [`${name} · ${facts}`, name] : [name],
      (s) => textWidth(p, s) <= frameRoom,
    );
    if (id === null) continue;
    const width = textWidth(p, id);
    let y = sy(p, g.y) - 8;
    // A name drawn over its group's switch bar keeps the bar: only a halo, no plate.
    let plated = true;
    if (g.bar) {
      if (g.h * p.k < HEADER_MIN_PX) continue;
      // Centred on the bar, but never so high that the text pokes through the frame's top edge.
      y = Math.max(sy(p, g.bar.y) + barPx(p, g.bar, 9) / 2, sy(p, g.y) + NAME_TOP_PX);
      // A documented group has a band above its switch row: the name goes in the band.
      const band = (g.bar.y - g.y) * p.k;
      if (facts !== "" && band >= BAND_MIN_PX) {
        y = sy(p, g.y) + Math.min(BAND_TEXT_PX, band / 2);
      } else {
        const overBar = width > sx(p, g.bar.x) - left - 6;
        if (overBar && touchesLabel(p, left, y - 7, left + width, y + 7)) continue;
        plated = !overBar;
      }
    }
    const nameColor = groupSel(p, p.sc.groups[i]) === 2 ? colors.text : colors.text2;
    if (plated) plate(p, id, left, y, nameColor);
    else halo(p, id, left, y, nameColor);
    p.labels.push(left, y - 7, left + width, y + 7);
  }
}

function touchesLabel(p: Pass, x0: number, y0: number, x1: number, y1: number): boolean {
  const { labels } = p;
  for (let i = 0; i < labels.length; i += 4) {
    if (x0 < labels[i + 2] && x1 > labels[i] && y0 < labels[i + 3] && y1 > labels[i + 1])
      return true;
  }
  return false;
}

export function drawLeafLabels(p: Pass): void {
  if (p.lod !== "leaf" || p.k < 4.7) return;
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  ctx.font = `11px ${colors.mono}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (let i = 0; i < p.leafCount; i++) {
    const g = p.sc.leaves[i];
    const group = layout.groups[g];
    if (!group.bar) continue;
    const name = groupTitle(index, g, layoutHint(layout));
    // A documented leaf adds its facts where they fit over the leaf and the gap beside it.
    const room = (group.bar.w + LEAF_GAP) * p.k - 4;
    const id = fitLine(
      [...leafFactOptions(index, g).map((f) => `${name} · ${f}`), name],
      (s) => textWidth(p, s) <= room,
    );
    if (id === null) continue;
    const width = textWidth(p, id);
    if (width + 4 > group.bar.w * p.k + (id === name ? 0 : LEAF_GAP * p.k)) continue;
    const x = sx(p, group.bar.x) + 1;
    const y = sy(p, group.bar.y) - 8;
    if (touchesLabel(p, x, y - 7, x + width, y + 7)) continue;
    // On a plate: the fan and the uplink rail run behind the name and stop at it.
    plate(p, id, x, y, groupSel(p, g) === 2 ? colors.text : colors.text3);
    p.labels.push(x - 3, y - 7, x + width + 3, y + 7);
  }
}

/** The headings of the blocks a group's kids are sorted into by documented kind ("GPU island · 7"). */
export function drawSectionLabels(p: Pass): void {
  const { sections } = p.f.layout;
  if (sections.length === 0) return;
  const { ctx } = p;
  const { colors } = p.f;
  ctx.font = `${FRAME_LABEL_PX}px ${colors.mono}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const s of sections) {
    if (!seen(p, s)) continue;
    const px = s.h * p.k;
    if (px < 14) continue;
    const x = sx(p, s.x);
    const y = sy(p, s.y) + Math.min(px, 20) / 2 - 2;
    const width = textWidth(p, s.label);
    if (x + width < 0 || x > p.f.width || y < 8 || y > p.f.height) continue;
    plate(p, s.label, x, y, colors.text2);
    p.labels.push(x - 3, y - 7, x + width + 3, y + 7);
  }
}

export function drawPlaneLabels(p: Pass): void {
  const { panels } = p.f.layout;
  if (panels.length < 2) return;
  const { ctx } = p;
  ctx.font = `12px ${p.f.colors.mono}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  panels.forEach((panel, s) => {
    if (!seen(p, panel)) return;
    ctx.fillStyle = p.f.colors.text2;
    ctx.fillText(`z = ${s}`, sx(p, panel.x), sy(p, panel.y) - 6);
  });
}

export function drawRingNote(p: Pass): void {
  const { ring, cables } = p.f.layout;
  if (ring === null || !p.layers.links) return;
  let n = 0;
  for (const c of cables) if (c.kind === "global") n += c.mult;
  if (n === 0) return;
  const { ctx } = p;
  const x = sx(p, ring.cx);
  const y = sy(p, ring.cy);
  const text = `${n} global links`;
  ctx.font = `12px ${p.f.colors.mono}`;
  const w = textWidth(p, text) + 16;
  if (x < w / 2 || x > p.f.width - w / 2 || y < 11 || y > p.f.height - 11) return;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = p.f.colors.bg;
  ctx.globalAlpha = 0.9;
  ctx.fillRect(x - w / 2, y - 11, w, 22);
  ctx.globalAlpha = 1;
  ctx.fillStyle = p.f.colors.text2;
  ctx.fillText(text, x, y);
  ctx.textAlign = "left";
}
