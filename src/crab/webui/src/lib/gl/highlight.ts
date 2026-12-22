// The lit path as bytes per instance. A hover fades in and out: the shader mixes the bytes of the
// previous target into those of the next one, so changing target crossfades and nothing else moves.
// A pin or a selection lights its path and eases the rest back. Pure: the clock is the caller's.

import type { SceneLayout } from "@/lib/fabricSceneLayout";
import type { SceneLit } from "@/lib/fabricSceneFocus";
import type { Scene } from "@/lib/fabricSceneModel";
import type { Layer } from "@/lib/gl/geometry";

export const FADE_IN_MS = 140;
export const FADE_OUT_MS = 200;
/** Bytes per instance: previous hover, next hover, pin, and a flag for what never eases back (rings, marks). */
export const HL_BYTES = 4;

/** Whether the lit path holds what each instance of the layer draws (0 or 255). */
export function litBytes(
  layer: Layer,
  lit: SceneLit | null,
  scene: Scene,
  layout: SceneLayout,
): Uint8Array {
  const out = new Uint8Array(layer.n);
  if (lit === null) return out;
  let of: Uint8Array | null = null;
  if (layer.entity === "block") {
    of = new Uint8Array(layout.blocks.length);
    const hot = new Set<number>();
    for (let n = 0; n < scene.nodes.n; n++)
      if (lit.node[n]) hot.add(scene.nodes.leaf[n] * 10007 + scene.nodes.block[n]);
    layout.blocks.forEach((b, i) => {
      if (hot.has(b.leaf * 10007 + b.block)) of![i] = 1;
    });
  } else if (layer.entity !== "none") {
    of = lit[layer.entity];
  }
  if (of === null) return out;
  for (let i = 0; i < layer.n; i++) if (of[layer.ids[i]]) out[i] = 255;
  return out;
}

/** A value that runs from 0 to 1 over `ms` from `start`. */
function progress(start: number, ms: number, now: number): number {
  return ms <= 0 ? 1 : Math.max(0, Math.min(1, (now - start) / ms));
}

/** The timing of one crossfade between lit paths. */
export class Fade {
  private start = 0;
  private ms = 0;

  /** Start over; `appearing` picks the fade-in time, else the fade-out one. */
  run(now: number, appearing: boolean, still: boolean): void {
    this.start = now;
    this.ms = still ? 0 : appearing ? FADE_IN_MS : FADE_OUT_MS;
  }

  at(now: number): number {
    return progress(this.start, this.ms, now);
  }

  done(now: number): boolean {
    return this.at(now) >= 1;
  }
}

/** Freeze a crossfade where it stands, so a new one starts from what is on screen. */
export function frozen(prev: Uint8Array, next: Uint8Array, t: number): Uint8Array {
  const out = new Uint8Array(next.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(prev[i] + (next[i] - prev[i]) * t);
  return out;
}

export function interleave(prev: Uint8Array, next: Uint8Array, pin: Uint8Array): Uint8Array {
  const out = new Uint8Array(next.length * HL_BYTES);
  for (let i = 0; i < next.length; i++) {
    out[i * HL_BYTES] = prev[i];
    out[i * HL_BYTES + 1] = next[i];
    out[i * HL_BYTES + 2] = pin[i];
  }
  return out;
}
