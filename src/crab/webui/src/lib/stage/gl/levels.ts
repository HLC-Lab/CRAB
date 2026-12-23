// How far the map has opened at a zoom: cables into their ports, tiles into their insides.

import type { Bundles, Lines } from "@/lib/stage/gl/bundles";
import { LINE_FLOATS, NO_LANE } from "@/lib/stage/gl/bundles";
import { usualGap } from "@/lib/stage/gl/gaps";
import type { InternalsMode, LinkWeights, StageView } from "@/lib/stage/gl/types";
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

/** 0: tiles show their face; 1: the inside of the node. */
export function insideWeight(
  layout: StageLayout,
  view: StageView,
  height: number,
  internals: InternalsMode,
): number {
  if (internals === "on") return ramp(layout.tileW * view.k, 200, 260);
  return ramp((layout.tileH * view.k) / height, 0.4, 0.5);
}
