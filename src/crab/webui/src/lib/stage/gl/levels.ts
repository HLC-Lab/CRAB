// How far the map has opened at a zoom: cables into their ports, tiles into their insides.

import type { Bundles, Lines } from "@/lib/stage/gl/bundles";
import { LINE_FLOATS, NO_LANE } from "@/lib/stage/gl/bundles";
import { usualGap } from "@/lib/stage/gl/gaps";
import { INSIDE_WIDTH } from "@/lib/stage/faceInsideDrawing";
import { flightTarget } from "@/lib/stage/flight";
import type { LinkWeights, StageView } from "@/lib/stage/gl/types";
import type { StageLayout } from "@/lib/stage/types";

/** Lines open when they would be this far apart, css px, over a zoom of this factor. */
const APART = 3;
const OVER = 1.5;
/** Core trunks stay whole at fit: their per switch lines open only this far apart. */
const CORE_APART = 28;

export function ramp(v: number, from: number, to: number): number {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function gapAt(lines: Lines, offset: number): number {
  const d = lines.data;
  return usualGap(
    lines.n,
    (i) => d[i * LINE_FLOATS + offset],
    (i) => d[i * LINE_FLOATS + offset + 1],
  );
}

/** Between neighbouring lines of one tray; 0 without trays. */
function laneGap(lines: Lines): number {
  const d = lines.data;
  return usualGap(
    lines.n,
    (i) => (d[i * LINE_FLOATS + 10] > NO_LANE ? d[i * LINE_FLOATS + 9] : NaN),
    () => 0,
  );
}

/** World distance between neighbouring lines once a level is open: at the closer of its two ends. */
function spacing(lines: Lines): number {
  // Offsets of the upper and lower ends at weight 1.
  const upper = gapAt(lines, 4);
  const lower = gapAt(lines, 6);
  return upper > 0 && lower > 0 ? Math.min(upper, lower) : Math.max(upper, lower);
}

export interface Spacing {
  /** Between neighbouring cables of a tray. */
  lane: number;
  corePair: number;
  corePort: number;
  localPair: number;
  localPort: number;
}

export function spacingOf(b: Bundles): Spacing {
  return {
    lane: laneGap(b.local.port),
    corePair: spacing(b.core.pair),
    corePort: spacing(b.core.port),
    localPair: spacing(b.local.pair),
    localPort: spacing(b.local.port),
  };
}

function opened(gap: number, k: number, apart = APART): number {
  // No two distinct lines: nothing to open, and the last level is the same picture.
  if (gap <= 0) return 0;
  return Math.min(1, Math.max(0, Math.log((gap * k) / apart) / Math.log(OVER)));
}

export function linkWeights(spacings: Spacing, layout: StageLayout, k: number): LinkWeights {
  const corePair = opened(spacings.corePair, k, CORE_APART);
  const localPair = opened(spacings.localPair, k);
  return {
    corePair,
    // Ports open after the pairs are apart, never before.
    corePort: corePair < 1 ? 0 : opened(spacings.corePort, k),
    localPair,
    localPort: localPair < 1 ? 0 : opened(spacings.localPort, k),
    // Thousands of them: none until a tile is large enough to show where its cable goes.
    drops: ramp(layout.tileW * k, 13, 24),
  };
}

/** The inside fades in from this share of the width it is fully open at. */
const OPENS_AT = 0.84;

/**
 * 0: tiles show their face; 1: the inside of the node, whole. It is whole once a tile is as wide as
 * the sheet was drawn, so its smallest words can be read; on a stage too small for that, once the
 * tile is as large as the camera's flight to a node makes it.
 */
export function insideWeight(
  layout: StageLayout,
  view: StageView,
  width: number,
  height: number,
): number {
  const full = Math.min(
    INSIDE_WIDTH,
    flightTarget(tileBox(layout), width, height).k * layout.tileW,
  );
  return ramp(layout.tileW * view.k, full * OPENS_AT, full - 0.5);
}

const tileBox = (layout: StageLayout) => ({ x: 0, y: 0, w: layout.tileW, h: layout.tileH });
