// Which rows of a long list have to be in the page: those in view, a margin around them, and the
// ones the keyboard needs (the ends of the list, the focused row and its neighbours).

/** Where each row starts; the last entry is the height of the list. */
export function rowOffsets(heights: ReadonlyArray<number>): number[] {
  const out = [0];
  for (const h of heights) out.push(out[out.length - 1] + h);
  return out;
}

/** The first row that ends below `y` (the row count when none does). */
function rowAt(offsets: ReadonlyArray<number>, y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The indices to render, ascending. `top` is the first visible pixel counted from the top of the
 * list (negative when the list starts below the fold) and `height` the visible height. With the
 * first and last rows always there, Tab enters the list at the right end; with the focused row's
 * neighbours, it goes on from a row that was scrolled away.
 */
export function rowsToRender(
  offsets: ReadonlyArray<number>,
  top: number,
  height: number,
  margin: number,
  focused = -1,
): number[] {
  const n = offsets.length - 1;
  if (n <= 0) return [];
  const rows = new Set<number>([0, n - 1]);
  if (top + height > 0 && top < offsets[n]) {
    const first = Math.max(0, rowAt(offsets, top) - margin);
    const last = Math.min(n - 1, rowAt(offsets, top + height) + margin);
    for (let i = first; i <= last; i++) rows.add(i);
  }
  if (focused >= 0) {
    for (let i = Math.max(0, focused - 1); i <= Math.min(n - 1, focused + 1); i++) rows.add(i);
  }
  return [...rows].sort((a, b) => a - b);
}
