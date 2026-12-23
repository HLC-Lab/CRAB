// The usual distance between neighbouring things of a row: what says how far apart lines and ports are.

/**
 * The median gap between neighbouring `x` of points that share a row (`y`, to a quarter unit), in
 * world units; 0 when no row holds two different ones. NaN points are left out.
 */
export function usualGap(n: number, x: (i: number) => number, y: (i: number) => number): number {
  // Row and place in one number, so one typed sort orders both.
  const keys = new Float64Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const key = Math.round(y(i) * 4) * 1e7 + x(i);
    if (!Number.isNaN(key)) keys[m++] = key;
  }
  const sorted = keys.subarray(0, m).sort();
  const gaps = new Float64Array(m);
  let g = 0;
  for (let i = 1; i < m; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 0.01 && gap < 5e6) gaps[g++] = gap;
  }
  const found = gaps.subarray(0, g).sort();
  return g > 0 ? found[g >> 1] : 0;
}
