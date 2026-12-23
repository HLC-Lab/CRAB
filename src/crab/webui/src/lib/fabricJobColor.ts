// The colour of a job colour id, the same on both maps and in the rail.

import type { FabColors, Overlay } from "@/lib/fabricDrawColors";

export function jobColor(colors: FabColors, overlay: Overlay, id: number): string {
  return overlay.palette?.[id] || colors.jobs[id] || colors.jobs[colors.jobs.length - 1];
}
