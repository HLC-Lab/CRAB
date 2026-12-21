// Cables: links between groups (global, torus, bundled lattice cables), uplinks and local arcs,
// each kind batched into one path per style and coloured by load when a load is given.

import { wiredUplinks } from "@/lib/fabricCoreWiring";
import type { LayoutCable, Stub } from "@/lib/fabricLayout";
import {
  DIM_ALPHA,
  crisp,
  fanOfCable,
  halo,
  sx,
  sy,
  textWidth,
  type Pass,
} from "@/lib/fabricDrawCore";
import { addArrow, loadBin, loadWidth, stubSeen, stubsOf } from "@/lib/fabricDrawTraffic";

// ---------------------------------------------------------------------------------------------
// Cables

export function cableSeen(p: Pass, c: LayoutCable): boolean {
  let minX = Math.min(c.x1, c.x2);
  let maxX = Math.max(c.x1, c.x2);
  let minY = Math.min(c.y1, c.y2);
  let maxY = Math.max(c.y1, c.y2);
  if (c.ctrl) {
    minX = Math.min(minX, c.ctrl[0]);
    maxX = Math.max(maxX, c.ctrl[0]);
    minY = Math.min(minY, c.ctrl[1]);
    maxY = Math.max(maxY, c.ctrl[1]);
  }
  if (c.via) {
    for (let i = 0; i < c.via.length; i += 2) {
      minX = Math.min(minX, c.via[i]);
      maxX = Math.max(maxX, c.via[i]);
      minY = Math.min(minY, c.via[i + 1]);
      maxY = Math.max(maxY, c.via[i + 1]);
    }
  }
  return maxX >= p.x0 && minX <= p.x1 && maxY >= p.y0 && minY <= p.y1;
}

/**
 * Add one cable to the current path. A cable closing a torus dimension is two short stubs; an
 * uplink given as a `stub` is only its first stretch.
 */
export function traceCable(p: Pass, c: LayoutCable, stub: Stub | null = null): void {
  const { ctx } = p;
  if (stub !== null) {
    ctx.moveTo(crisp(p, sx(p, stub.points[0])), crisp(p, sy(p, stub.points[1])));
    for (let i = 2; i < stub.points.length; i += 2) {
      ctx.lineTo(crisp(p, sx(p, stub.points[i])), crisp(p, sy(p, stub.points[i + 1])));
    }
    return;
  }
  if (c.wrap) {
    const dx = c.dim === 0 ? Math.sign(c.x1 - c.x2) : 0;
    const dy = c.dim === 1 ? Math.sign(c.y1 - c.y2) : 0;
    ctx.moveTo(sx(p, c.x1), sy(p, c.y1));
    ctx.lineTo(sx(p, c.x1 + dx * 1.3), sy(p, c.y1 + dy * 1.3));
    ctx.moveTo(sx(p, c.x2), sy(p, c.y2));
    ctx.lineTo(sx(p, c.x2 - dx * 1.3), sy(p, c.y2 - dy * 1.3));
    return;
  }
  ctx.moveTo(crisp(p, sx(p, c.x1)), crisp(p, sy(p, c.y1)));
  if (c.ctrl) {
    ctx.quadraticCurveTo(sx(p, c.ctrl[0]), sy(p, c.ctrl[1]), sx(p, c.x2), sy(p, c.y2));
    return;
  }
  if (c.via) {
    for (let i = 0; i < c.via.length; i += 2) {
      ctx.lineTo(crisp(p, sx(p, c.via[i])), crisp(p, sy(p, c.via[i + 1])));
    }
  }
  ctx.lineTo(crisp(p, sx(p, c.x2)), crisp(p, sy(p, c.y2)));
}

/**
 * Whether the selection lights this uplink cable by drawing its own line. Not for the cable of an
 * island with core wiring: the straight bundles to each core group are that island's way up (lit by
 * `drawFocusLinks`), and the cable's own line, which runs round the other islands to the same place,
 * stays where it was, dimmed with the links the selection does not light.
 */
export function litCable(p: Pass, i: number): boolean {
  return p.focus !== null && p.focus.cables[i] === 1 && !wiredUplink(p, i);
}

/** Whether the island's bundles to the core stand for this uplink cable. */
export function wiredUplink(p: Pass, i: number): boolean {
  return wiredUplinks(p.f.layout, p.f.index)[i] === 1;
}

/** Whether this level shows an uplink at all (as a line or as a fan). */
export function uplinkShown(p: Pass, i: number): boolean {
  if (p.layers.uplinks) return true;
  return p.lod === "machine" && p.cache.tileFlag[p.cache.cableFrom[i]] === 1;
}

/** Whether this level draws the cable on its own. */
function cableDrawn(p: Pass, c: LayoutCable, i: number): boolean {
  if (c.kind === "uplink") {
    // A leaf's bundle drawn as a fan is drawn by `drawFans`, not as a bus line.
    if (fanOfCable(p, i) !== null) return false;
    return uplinkShown(p, i);
  }
  if (c.kind === "local") return p.layers.leaves;
  return p.layers.links && p.cache.bundled[i] === 0;
}

function baseColor(p: Pass, kind: LayoutCable["kind"]): string {
  const c = p.f.colors;
  return kind === "uplink"
    ? c.uplink
    : kind === "local"
      ? c.local
      : kind === "global"
        ? c.global
        : c.torus;
}

export function baseWidth(p: Pass, kind: LayoutCable["kind"]): number {
  if (kind === "uplink") return Math.min(2.8, Math.max(1.25, p.k * 0.1));
  if (kind === "torus") return Math.min(2, Math.max(1, p.k * 0.05));
  return Math.max(1, Math.min(2, p.k * 0.04));
}

/**
 * The top-level groups whose global links stand out: the hovered one and every one with a selected
 * node. Null when there are none, so every global link rests quiet.
 */
function hotTiles(p: Pass): Set<number> | null {
  const { layout, index } = p.f;
  const hot = new Set<number>();
  const target = p.f.hover;
  if (target !== null && target.kind !== "cable" && target.kind !== "bundle") {
    let g = target.kind === "node" ? index.leafOf[target.node] : target.group;
    while (g >= 0 && p.cache.tileFlag[g] !== 1) g = layout.groups[g].parent;
    if (g >= 0) hot.add(g);
  }
  const selection = p.f.selection;
  if (selection !== null && p.selected > 0) {
    for (const t of layout.tiles) {
      if (selection.groupState(index.groups[t].ranges) !== "none") hot.add(t);
    }
  }
  return hot.size > 0 ? hot : null;
}

/** Global links at rest: faint, so a ring of many groups is not a hairball. Links of a hot group are drawn in full. */
function drawGlobalCables(p: Pass): void {
  const { ctx } = p;
  const { cables } = p.f.layout;
  const { cableFrom, cableTo } = p.cache;
  const hot = hotTiles(p);
  for (const loud of [false, true]) {
    ctx.beginPath();
    let any = false;
    for (let i = 0; i < cables.length; i++) {
      const c = cables[i];
      if (c.kind !== "global" || !cableDrawn(p, c, i) || !cableSeen(p, c)) continue;
      const touches = hot !== null && (hot.has(cableFrom[i]) || hot.has(cableTo[i]));
      if (touches !== loud) continue;
      traceCable(p, c);
      any = true;
    }
    if (!any) continue;
    ctx.lineWidth = baseWidth(p, "global");
    ctx.strokeStyle = loud ? p.f.colors.global : p.f.colors.globalQuiet;
    ctx.stroke();
  }
}

export function drawCables(p: Pass, kind: LayoutCable["kind"]): void {
  const { ctx } = p;
  const { cables } = p.f.layout;
  const load = p.f.cableLoad ?? null;
  ctx.lineCap = "butt";
  if (load === null && kind === "global") {
    drawGlobalCables(p);
    return;
  }
  if (load === null) {
    // A selection lights some uplinks (the overlay draws those) and dims the rest.
    const focus = kind === "uplink" ? p.focus : null;
    ctx.beginPath();
    let any = false;
    for (let i = 0; i < cables.length; i++) {
      const c = cables[i];
      if (c.kind !== kind || !cableDrawn(p, c, i) || !cableSeen(p, c)) continue;
      if (focus !== null && litCable(p, i)) continue;
      traceCable(p, c);
      any = true;
    }
    if (!any) return;
    ctx.lineWidth = baseWidth(p, kind);
    ctx.strokeStyle = baseColor(p, kind);
    if (focus !== null) ctx.globalAlpha = DIM_ALPHA;
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }
  const bins = p.f.colors.ramp.length;
  const stubs = kind === "uplink" ? stubsOf(p) : null;
  const arrows: Stub[] = [];
  for (let bin = 0; bin <= bins; bin++) {
    // Bins 0..bins-1 are the cables with data, by load; the last pass is the cables with none, dashed.
    const dashedPass = bin === bins;
    ctx.beginPath();
    let any = false;
    arrows.length = 0;
    for (let i = 0; i < cables.length; i++) {
      const c = cables[i];
      if (c.kind !== kind || !cableDrawn(p, c, i)) continue;
      const dashed = load.dashed[i] !== 0;
      if (dashed !== dashedPass) continue;
      if (!dashedPass && loadBin(load.value[i], bins) !== bin) continue;
      const stub = stubs?.get(i) ?? null;
      if (stub !== null) {
        if (!stubSeen(p, stub)) continue;
        arrows.push(stub);
      } else if (!cableSeen(p, c)) {
        continue;
      }
      traceCable(p, c, stub);
      any = true;
    }
    if (!any) continue;
    const color = dashedPass ? baseColor(p, kind) : p.f.colors.ramp[bin];
    if (dashedPass) {
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = Math.max(1, baseWidth(p, kind) * 0.8);
    } else {
      ctx.lineWidth = loadWidth(baseWidth(p, kind), bin, bins);
    }
    ctx.strokeStyle = color;
    ctx.stroke();
    if (dashedPass) ctx.setLineDash([]);
    if (arrows.length > 0) {
      ctx.beginPath();
      for (const stub of arrows) addArrow(p, stub);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
}

// Where along its line a bundle's label sits, in order of preference. A cable closing a torus
// dimension starts at 30%, not the middle, and the others fall back to the far side (70%): two
// bundles that cross keep their labels apart.
const BUNDLE_LABEL_AT = [0.5, 0.7, 0.3, 0.8, 0.2];
const WRAP_LABEL_AT = [0.3, 0.7, 0.2, 0.8, 0.5];
/** Labels closer than this many pixels in height may not share a stretch of the line. */
const LABEL_CLEAR_PX = 16;
/** A label (its middle and both ends) keeps at least this far from the line of any other bundle. */
const LINE_CLEAR_PX = 11;
/** A label sits this far above its own line, and centred on it where that would be ambiguous. */
const LABEL_RISE_PX = 10;

type Bundle = Pass["cache"]["bundles"][number];

/**
 * Whether a label centred on the screen point, `half` wide each way, strikes the line of a bundle
 * other than `own`: its middle or either end is within `clear` pixels of it.
 */
function onOtherBundle(
  p: Pass,
  own: Bundle,
  x: number,
  y: number,
  half: number,
  clear = LINE_CLEAR_PX,
): boolean {
  const ends = [x - half + 4, x, x + half - 4];
  for (const o of p.cache.bundles) {
    if (o === own) continue;
    const x1 = sx(p, o.x1);
    const y1 = sy(p, o.y1);
    const dx = sx(p, o.x2) - x1;
    const dy = sy(p, o.y2) - y1;
    const len2 = dx * dx + dy * dy;
    for (const px of ends) {
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (y - y1) * dy) / len2));
      if (Math.hypot(px - (x1 + t * dx), y - (y1 + t * dy)) < clear) return true;
    }
  }
  return false;
}

/** Whether a label box (half a width `half` wide, 14 px tall) centred on the point overlaps a plane. */
function overPanel(p: Pass, x: number, y: number, half: number): boolean {
  for (const panel of p.f.layout.panels) {
    const x0 = sx(p, panel.x);
    const y0 = sy(p, panel.y);
    if (x + half > x0 && x - half < x0 + panel.w * p.k && y + 7 > y0 && y - 7 < y0 + panel.h * p.k)
      return true;
  }
  return false;
}

/**
 * Whether a label box centred on the point overlaps the title of a plane ("z = 3", 12 px, on its
 * baseline 6 px above the plane's top left corner). Planes are only titled when there are two or more.
 */
function overTitle(p: Pass, x: number, y: number, half: number): boolean {
  const { panels } = p.f.layout;
  if (panels.length < 2) return false;
  for (let s = 0; s < panels.length; s++) {
    const x0 = sx(p, panels[s].x);
    const base = sy(p, panels[s].y) - 6;
    // Measured in the 11 px label face, drawn in the 12 px title face.
    const w = (textWidth(p, `z = ${s}`) * 12) / 11;
    if (x + half > x0 - 2 && x - half < x0 + w + 2 && y + 7 > base - 14 && y - 7 < base + 5)
      return true;
  }
  return false;
}

export function drawBundles(p: Pass): void {
  const { ctx } = p;
  const { bundles } = p.cache;
  if (bundles.length === 0) return;
  ctx.lineCap = "round";
  ctx.strokeStyle = p.f.colors.torus;
  for (const b of bundles) {
    ctx.lineWidth = 1.2 + Math.log2(b.n) * 0.3;
    ctx.beginPath();
    ctx.moveTo(sx(p, b.x1), sy(p, b.y1));
    ctx.lineTo(sx(p, b.x2), sy(p, b.y2));
    ctx.stroke();
  }
  ctx.lineCap = "butt";
  ctx.font = `11px ${p.f.colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Labels sit along their line; one that would cover a placed label slides to another spot or goes.
  const placed: number[] = [];
  for (const b of bundles) {
    const text = `${b.n} ×${b.wrap ? " ↻" : ""}`;
    const half = textWidth(p, text) / 2 + 4;
    // Strictest first: off every other line and off the planes. Where the gap between planes is too
    // narrow for that, the label keeps clear of the lines at its middle only, and at the last
    // resort it only keeps clear of other labels: a label is never dropped for want of room. A
    // plane's title is kept clear at every level but the last.
    let done = false;
    for (let level = 0; level < 4 && !done; level++) {
      for (const t of b.wrap ? WRAP_LABEL_AT : BUNDLE_LABEL_AT) {
        // Above its own line; where another line comes nearly as close as its own (a crossing),
        // centred on its own line instead, so it is plain which line it names.
        for (const rise of [LABEL_RISE_PX, 0]) {
          const x = sx(p, b.x1 + (b.x2 - b.x1) * t);
          const y = sy(p, b.y1 + (b.y2 - b.y1) * t) - rise;
          if (x < 0 || x > p.f.width || y < 0 || y > p.f.height) continue;
          if (rise > 0 && onOtherBundle(p, b, x, y, 4, 2 * LABEL_RISE_PX)) continue;
          if (level < 3 && overTitle(p, x, y, half)) continue;
          if (level === 0 && (onOtherBundle(p, b, x, y, half) || overPanel(p, x, y, half)))
            continue;
          if (level === 1 && onOtherBundle(p, b, x, y, 4)) continue;
          let free = true;
          for (let i = 0; i < placed.length; i += 3) {
            if (
              Math.abs(x - placed[i]) < half + placed[i + 2] &&
              Math.abs(y - placed[i + 1]) < LABEL_CLEAR_PX
            )
              free = false;
          }
          if (!free) continue;
          halo(p, text, x, y);
          placed.push(x, y, half);
          done = true;
          break;
        }
        if (done) break;
      }
    }
  }
  ctx.textAlign = "left";
}

export function drawLocalArcs(p: Pass): void {
  if (!p.layers.leaves || p.k < 1.2) return;
  drawCables(p, "local");
}
