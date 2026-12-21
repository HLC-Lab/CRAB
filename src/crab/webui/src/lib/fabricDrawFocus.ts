// The island-to-core wiring and the lit links. The wiring is one thin line per island per core
// group, drawn with the other uplinks. A selection lights every link out of what is selected up to
// the core, and a hover lights the same as a lighter preview: this module draws the lit links on
// top of the picture (the passes under it dim the others, see `Pass.focus`). A link is on screen
// when its own box touches the view, never judged by its ends.

import { coreWiring } from "@/lib/fabricCoreWiring";
import {
  DIM_ALPHA,
  fanOfCable,
  segmentSeen,
  sx,
  sy,
  type Fan,
  type Pass,
} from "@/lib/fabricDrawCore";
import { baseWidth, wiredUplink, cableSeen, traceCable, uplinkShown } from "@/lib/fabricDrawCables";
import { traceNodeCables } from "@/lib/fabricDrawGroups";
import { traceFans } from "@/lib/fabricDrawPhysical";
import type { Focus } from "@/lib/fabricFocus";

/** Alpha of the wiring at rest: a thin hint of every island reaching every core group. */
const WIRING_ALPHA = 0.42;

/** Whether the wiring of an island is drawn at this level: when its uplink is. */
function wiringShown(p: Pass, island: number): boolean {
  const cable = p.cache.uplinkOf[island];
  return cable >= 0 && uplinkShown(p, cable);
}

/** The island-to-core links: one line each, thin, under the uplinks. */
export function drawCoreWiring(p: Pass): void {
  if (p.f.index.physical == null || p.f.cableLoad != null) return;
  const links = coreWiring(p.f.layout, p.f.index);
  if (links.length === 0) return;
  const { ctx } = p;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    if (!segmentSeen(p, l.x1, l.y1, l.x2, l.y2) || !wiringShown(p, l.island)) continue;
    // A selection lights some links (the overlay draws those) and dims the rest.
    if (p.focus !== null && p.focus.links[i] === 1) continue;
    ctx.moveTo(sx(p, l.x1), sy(p, l.y1));
    ctx.lineTo(sx(p, l.x2), sy(p, l.y2));
    any = true;
  }
  if (!any) return;
  ctx.lineCap = "butt";
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.f.colors.uplink;
  ctx.globalAlpha = p.focus === null ? WIRING_ALPHA : DIM_ALPHA * 0.5;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/** The lit links of the selection, then the lighter preview of the hover, over the picture. */
export function drawFocusLinks(p: Pass): void {
  if (p.f.cableLoad != null) return;
  if (p.focus !== null) drawLit(p, p.focus, false);
  if (p.preview !== null) drawLit(p, p.preview, true);
}

function drawLit(p: Pass, focus: Focus, preview: boolean): void {
  const { ctx } = p;
  const { layout, index, colors } = p.f;
  const color = preview ? colors.hover : colors.select;
  const alpha = preview ? 0.8 : 1;
  const extra = preview ? 0.4 : 1;
  ctx.lineCap = "butt";
  ctx.strokeStyle = color;

  // Island to core group.
  const links = coreWiring(layout, index);
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    if (focus.links[i] === 0 || !segmentSeen(p, l.x1, l.y1, l.x2, l.y2)) continue;
    if (!wiringShown(p, l.island)) continue;
    ctx.moveTo(sx(p, l.x1), sy(p, l.y1));
    ctx.lineTo(sx(p, l.x2), sy(p, l.y2));
    any = true;
  }
  if (any) {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1 + extra * 0.6;
    ctx.stroke();
  }

  // Uplinks: a leaf's as its fan to the spines, the others as their own line.
  const fans: Fan[] = [];
  ctx.beginPath();
  any = false;
  for (let i = 0; i < layout.cables.length; i++) {
    if (focus.cables[i] === 0 || wiredUplink(p, i)) continue;
    const c = layout.cables[i];
    if (c.kind !== "uplink" || !uplinkShown(p, i)) continue;
    const fan = fanOfCable(p, i);
    if (fan !== null) {
      fans.push(fan);
      continue;
    }
    if (!cableSeen(p, c)) continue;
    traceCable(p, c);
    any = true;
  }
  if (any) {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = baseWidth(p, "uplink") + extra;
    ctx.stroke();
  }
  if (fans.length > 0) {
    traceFans(p, fans, true);
    ctx.globalAlpha = alpha * 0.35;
    ctx.lineWidth = 1;
    ctx.stroke();
    traceFans(p, fans, false);
    ctx.globalAlpha = alpha;
    ctx.lineWidth = baseWidth(p, "uplink") + extra;
    ctx.stroke();
  }

  // A node's own cable, for a selected or hovered node in view.
  if (p.layers.nodeCables && p.k >= 5) {
    const selection = preview ? null : p.f.selection;
    ctx.beginPath();
    const lit = traceNodeCables(p, (node) =>
      preview ? node === focus.node : selection !== null && selection.has(node),
    );
    if (lit) {
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 1 + extra;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
