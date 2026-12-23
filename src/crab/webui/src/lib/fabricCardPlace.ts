// Where the map's hover card goes: beside what it describes, never over it, inside the stage.

import type { Rect as Box } from "@/lib/stage/types";

/** Space between the card and what it describes. */
const GAP = 10;
/** Space between the card and the stage's edge. */
const EDGE = 6;

interface Size {
  w: number;
  h: number;
}

const clamp = (v: number, size: number, stage: number) =>
  Math.max(EDGE, Math.min(v, stage - size - EDGE));

/**
 * The card's top left corner: right of the target, else left, below, above. A target that leaves no
 * room on any side (an island that fills the stage) is covered on its roomiest side, at the edge. A
 * card that would cover what floats over the stage (`avoid`) steps under it, or over it at the foot.
 */
export function placeCard(
  box: Box,
  card: Size,
  stage: Size,
  avoid: readonly Box[] = [],
): { left: number; top: number } {
  // Only what is on the stage of the target can be covered.
  const x0 = Math.max(0, Math.min(box.x, stage.w));
  const x1 = Math.max(0, Math.min(box.x + box.w, stage.w));
  const y0 = Math.max(0, Math.min(box.y, stage.h));
  const y1 = Math.max(0, Math.min(box.y + box.h, stage.h));
  const room = {
    right: stage.w - EDGE - x1 - GAP - card.w,
    left: x0 - GAP - card.w - EDGE,
    below: stage.h - EDGE - y1 - GAP - card.h,
    above: y0 - GAP - card.h - EDGE,
  };
  type Side = keyof typeof room;
  const sides = Object.keys(room) as Side[];
  const side =
    sides.find((s) => room[s] >= 0) ?? sides.reduce((a, b) => (room[b] > room[a] ? b : a));
  const beside = side === "right" || side === "left";
  const left = beside ? (side === "right" ? x1 + GAP : x0 - GAP - card.w) : x0;
  const top = beside ? y0 : side === "below" ? y1 + GAP : y0 - GAP - card.h;
  const at = { left: clamp(left, card.w, stage.w), top: clamp(top, card.h, stage.h) };
  for (const a of avoid) {
    const over =
      at.left < a.x + a.w && at.left + card.w > a.x && at.top < a.y + a.h && at.top + card.h > a.y;
    if (!over) continue;
    const to = a.y + a.h / 2 < stage.h / 2 ? a.y + a.h + EDGE : a.y - EDGE - card.h;
    at.top = clamp(to, card.h, stage.h);
  }
  return at;
}
