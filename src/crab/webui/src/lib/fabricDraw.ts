// Draws the fabric map on a 2D canvas context from the layout's geometry. One call, `drawFabric`,
// paints a whole frame for a view: group tiles with a count when zoomed out, leaf bars, uplinks and
// one small square per node in between, ports, node cables and node chips when close. Everything
// that repeats (cables, chips, rings) is batched into one path per style, and nothing allocates per
// node, so a 50 000 node frame is a few thousand calls. State is shown by the colour of a node's
// square and, close up, by a glyph in the chip. Nothing in the overview is a bar of state.
// The passes live in the fabricDraw* modules next to this one.

import type { FabricIndex } from "@/lib/fabricIndex";
import { layersAt, lodAt, type FabricLayout, type Lod } from "@/lib/fabricLayout";
import { coreWiring } from "@/lib/fabricCoreWiring";
import { cacheOf } from "@/lib/fabricMapHit";
import { glyphsFit, switchRow } from "@/lib/fabricPhysical";
import type { DrawFrame } from "@/lib/fabricDrawColors";
import { collect, scratchOf, type Ctx, type Pass } from "@/lib/fabricDrawCore";
import { drawBundles, drawCables, drawLocalArcs } from "@/lib/fabricDrawCables";
import {
  computeSelection,
  drawBars,
  drawFrames,
  drawNodeCables,
  drawPanels,
  drawPorts,
  drawTiles,
} from "@/lib/fabricDrawGroups";
import { drawNodes } from "@/lib/fabricDrawNodes";
import { drawCoreWiring, drawFocusLinks } from "@/lib/fabricDrawFocus";
import { drawLinkLabels } from "@/lib/fabricDrawLinkLabels";
import { hoverFocus, selectionFocus } from "@/lib/fabricFocus";
import { drawCoreBand, drawCoreLabels, drawFans, drawSwitchRows } from "@/lib/fabricDrawPhysical";
import { drawNodeLoadCables } from "@/lib/fabricDrawTraffic";
import {
  drawJobBands,
  drawJobCurves,
  drawJobLeaves,
  drawJobMarks,
  jobsOf,
} from "@/lib/fabricDrawJobs";
import {
  drawBox,
  drawGroupRings,
  drawHover,
  drawNodeRings,
  drawOutlines,
} from "@/lib/fabricDrawMarks";
import {
  drawGroupLabels,
  drawLeafLabels,
  drawPlaneLabels,
  drawRingNote,
  drawSectionLabels,
} from "@/lib/fabricDrawLabels";

/** Which kinds of cable a level draws, for the key: the ones that exist and are on screen. */
export function cableKinds(
  layout: FabricLayout,
  index: FabricIndex,
  lod: Lod,
  k?: number,
): string[] {
  const layers = layersAt(lod);
  const cache = cacheOf(layout, index);
  const kinds = new Set<string>();
  layout.cables.forEach((c, i) => {
    if (c.kind === "uplink") {
      if (layers.uplinks || (lod === "machine" && cache.tileFlag[cache.cableFrom[i]] === 1)) {
        kinds.add("uplink");
      }
    } else if (c.kind === "local") {
      if (layers.leaves) kinds.add("local");
    } else if (layers.links && cache.bundled[i] === 0) {
      kinds.add(c.kind);
    }
  });
  if (layers.nodeCables && layout.strategy !== "lattice") kinds.add("node");
  // A documented network adds its marks: spine glyphs, and the fan of a leaf's bundle under them,
  // and the island-to-core wiring that the uplinks of the level carry.
  if (index.physical != null) {
    if ((layers.uplinks || lod === "machine") && coreWiring(layout, index).length > 0) {
      kinds.add("core");
    }
    for (let g = 0; g < index.groups.length; g++) {
      const row = switchRow(layout, index, g);
      if (row === null || (k !== undefined && !glyphsFit(row, k))) continue;
      if (lod !== "machine" || cache.tileFlag[g] !== 1) kinds.add("spine");
      if (lod !== "machine" && row.groups === 1 && row.count > 1) kinds.add("bundle");
    }
  }
  return ["node", "uplink", "core", "bundle", "spine", "local", "global", "torus"].filter((kind) =>
    kinds.has(kind),
  );
}

function makePass(ctx: Ctx, f: DrawFrame, labels: number[]): Pass {
  const { layout, view } = f;
  const k = view.k;
  const lod = lodAt(layout, k);
  const pad = 4 / k;
  // Cable load colours the links by traffic: the selection and hover then light nothing.
  const lit = f.cableLoad == null;
  return {
    ctx,
    f,
    k,
    lod,
    layers: layersAt(lod),
    cache: cacheOf(layout, f.index),
    sc: scratchOf(layout),
    leafCount: 0,
    groupCount: 0,
    nodeCount: 0,
    x0: -view.x / k - pad,
    x1: (f.width - view.x) / k + pad,
    y0: -view.y / k - pad,
    y1: (f.height - view.y) / k + pad,
    labels,
    selected: 0,
    focus: lit ? selectionFocus(layout, f.index, f.selection) : null,
    preview: lit ? hoverFocus(layout, f.index, f.hover) : null,
  };
}

/**
 * The part of a frame that stays put while the pointer moves and the selection grows: the
 * background, the frames, the links (those a selection does not light are dimmed), the switches, the
 * nodes and the names of the groups. A host may paint this into an offscreen canvas once per view
 * and put it on the screen every frame. Returns the boxes of the labels it drew.
 */
export function drawStatic(ctx: Ctx, f: DrawFrame): number[] {
  const { layout } = f;
  const p = makePass(ctx, f, []);
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = f.colors.bg;
  ctx.fillRect(0, 0, f.width, f.height);
  collect(p);
  computeSelection(p);

  // Back to front: links under the tiles that cover their ends, then frames, wires, switches, nodes.
  drawPanels(p);
  if (p.layers.links) {
    drawCables(p, "global");
    drawCables(p, "torus");
    drawBundles(p);
  }
  if (p.lod === "machine" && layout.tiles.length > 0) {
    drawTiles(p);
  } else {
    drawFrames(p, p.sc.groups, p.groupCount);
  }
  drawCoreBand(p);
  drawCoreWiring(p);
  drawCables(p, "uplink");
  drawFans(p);
  drawLocalArcs(p);
  if (f.cableLoad?.node) drawNodeLoadCables(p);
  else drawNodeCables(p);
  drawBars(p);
  drawSwitchRows(p);
  if (p.lod === "cell" && jobsOf(p) !== null) drawJobBands(p);
  drawPorts(p);
  drawNodes(p);
  drawJobLeaves(p);

  drawGroupLabels(p);
  drawSectionLabels(p);
  drawCoreLabels(p);
  drawLeafLabels(p);
  drawPlaneLabels(p);
  drawRingNote(p);
  return p.labels;
}

/**
 * What changes with the pointer and the selection, drawn over the static part: the lit links, the
 * rings of what is selected, the outlines, the hover, the job marks, the words of the links that are
 * hovered or lit, and the drag box. `labels` are the boxes `drawStatic` returned.
 */
export function drawOverlay(ctx: Ctx, f: DrawFrame, labels: number[]): void {
  const p = makePass(ctx, f, labels.slice());
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
  ctx.globalAlpha = 1;
  collect(p);
  computeSelection(p);
  drawFocusLinks(p);
  drawGroupRings(p);
  drawNodeRings(p);
  drawOutlines(p);
  drawHover(p);
  drawJobMarks(p);
  drawJobCurves(p);
  drawLinkLabels(p);
  drawBox(p);
}

export function drawFabric(ctx: Ctx, f: DrawFrame): void {
  drawOverlay(ctx, f, drawStatic(ctx, f));
}
export {
  DEFAULT_COLORS,
  STATE_GLYPHS,
  readColors,
  type CableLoad,
  type DrawFrame,
  type FabColors,
  type Overlay,
} from "@/lib/fabricDrawColors";
