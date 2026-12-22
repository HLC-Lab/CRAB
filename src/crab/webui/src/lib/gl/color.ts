// CSS colours of the theme tokens as bytes for the dynamic buffers.

export type Rgba = [number, number, number, number];

export function parseColor(css: string): Rgba {
  const text = css.trim();
  if (text.startsWith("#")) {
    let hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    const at = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return [at(0), at(2), at(4), hex.length === 8 ? at(6) : 255];
  }
  const m = /^rgba?\(([^)]*)\)$/.exec(text);
  if (m) {
    const [r, g, b, a] = m[1].split(/[\s,/]+/).map(Number);
    return [r, g, b, a === undefined || Number.isNaN(a) ? 255 : Math.round(a * 255)];
  }
  return [128, 128, 128, 255];
}

/** `a` moved `t` of the way to `b`. */
export function mixColor(a: Rgba, b: Rgba, t: number): Rgba {
  return [0, 1, 2, 3].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgba;
}

/** Alpha multiplied in; the colour keeps its own channels. */
export function fadeColor(c: Rgba, alpha: number): Rgba {
  return [c[0], c[1], c[2], Math.round(c[3] * Math.max(0, Math.min(1, alpha)))];
}
