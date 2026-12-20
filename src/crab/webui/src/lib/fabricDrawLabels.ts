// Text on the map: group names, leaf names, plane names and the ring's link count. Labels keep
// clear of each other and are dropped where they do not fit.

import {
  FRAME_LABEL_PX,
  groupSel,
  halo,
  seen,
  sx,
  sy,
  textWidth,
  type Pass,
} from "@/lib/fabricDrawCore";
import { barPx } from "@/lib/fabricDrawGroups";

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
      const room = g.w * p.k - 12;
      if (room < 24 || g.h * p.k < 24) continue;
      const id = index.groups[t].id;
      const full = `${id} ${index.groups[t].count}`;
      const text = textWidth(p, full) <= room ? full : textWidth(p, id) <= room ? id : "";
      if (text)
        halo(
          p,
          text,
          sx(p, g.x) + 6,
          sy(p, g.y) + 12,
          groupSel(p, t) === 2 ? colors.text : colors.text2,
        );
    }
    return;
  }
  for (let i = 0; i < p.groupCount; i++) {
    const g = layout.groups[p.sc.groups[i]];
    if (!g.framed) continue;
    // The header row, left of the switch bar when there is one. A group with no switch has no
    // header: its name goes just above the frame. Leaf names that would touch it are dropped.
    const left = sx(p, g.x) + 6;
    const room = (g.bar ? sx(p, g.bar.x) : sx(p, g.x + g.w)) - left - 6;
    const id = index.groups[p.sc.groups[i]].id;
    if (room < 18 || textWidth(p, id) > room) continue;
    const y = g.bar ? sy(p, g.bar.y) + barPx(p, g.bar, 9) / 2 : sy(p, g.y) - 8;
    halo(p, id, left, y, groupSel(p, p.sc.groups[i]) === 2 ? colors.text : colors.text2);
    p.labels.push(left, y - 7, left + textWidth(p, id), y + 7);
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
    const id = index.groups[g].id;
    const width = textWidth(p, id);
    if (width + 4 > group.bar.w * p.k) continue;
    const x = sx(p, group.bar.x) + 1;
    const y = sy(p, group.bar.y) - 8;
    if (touchesLabel(p, x, y - 7, x + width, y + 7)) continue;
    ctx.fillStyle = groupSel(p, g) === 2 ? colors.text : colors.text3;
    ctx.fillText(id, x, y);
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
