// CSS colour strings as numbers for uniforms and instance data.

/** 0..1 each, not premultiplied. */
export type Rgba = [number, number, number, number];

/** Hex and rgb()/rgba(), which is what the theme's tokens resolve to; anything else is grey. */
export function parseColor(css: string): Rgba {
  const text = css.trim();
  if (text.startsWith("#")) {
    let hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    const at = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
    return [at(0), at(2), at(4), hex.length === 8 ? at(6) : 1];
  }
  const m = /^rgba?\(([^)]*)\)$/.exec(text);
  if (m) {
    const [r, g, b, a] = m[1].split(/[\s,/]+/).map(Number);
    return [r / 255, g / 255, b / 255, a === undefined || Number.isNaN(a) ? 1 : a];
  }
  return [0.5, 0.5, 0.5, 1];
}

/** `a` moved `t` of the way to `b`. */
export function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  ];
}
