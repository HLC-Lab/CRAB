// The lit bytes of every batch and the two fades that mix them: the hovered path crossfades, the
// pinned or selected one eases the rest of the map back. Bytes are written only when a target
// changes; a fade is just a uniform.

import type { SceneLayout } from "@/lib/fabricSceneLayout";
import type { SceneLit } from "@/lib/fabricSceneFocus";
import type { Scene } from "@/lib/fabricSceneModel";
import type { Layer } from "@/lib/gl/geometry";
import { Fade, frozen, interleave, litBytes } from "@/lib/gl/highlight";

export interface LitTarget {
  hoverLit: SceneLit | null;
  pinLit: SceneLit | null;
  now: number;
  /** No fades (reduced motion). */
  still: boolean;
}

interface Channel {
  prev: Uint8Array;
  next: Uint8Array;
  pin: Uint8Array;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class LitChannels<B extends { layer: Layer }> {
  private readonly channels = new Map<B, Channel>();
  private readonly hover = new Fade();
  private readonly pin = new Fade();
  private pinFrom = 0;
  private pinTo = 0;
  private hoverShown: SceneLit | null = null;
  private pinShown: SceneLit | null = null;

  reset(): void {
    this.channels.clear();
    this.hoverShown = this.pinShown = null;
    this.pinFrom = this.pinTo = 0;
  }

  hoverMix(now: number): number {
    return this.hover.at(now);
  }

  pinMix(now: number): number {
    return this.pinFrom + (this.pinTo - this.pinFrom) * this.pin.at(now);
  }

  fading(now: number): boolean {
    return !this.hover.done(now) || !this.pin.done(now);
  }

  /** Whether anything has to be drawn as lit now. */
  lit(now: number): boolean {
    return (
      this.hoverShown !== null ||
      !this.hover.done(now) ||
      this.pinShown !== null ||
      this.pinMix(now) > 0
    );
  }

  /** Move to the target; `write` gets the bytes of every batch whose channel changed. */
  update(
    batches: B[],
    scene: Scene,
    layout: SceneLayout,
    t: LitTarget,
    write: (batch: B, bytes: Uint8Array) => void,
  ): void {
    const hoverChanged = t.hoverLit !== this.hoverShown;
    const pinChanged = t.pinLit !== this.pinShown;
    const fresh = batches.some((b) => !this.channels.has(b));
    if (!hoverChanged && !pinChanged && !fresh) return;
    const mixed = this.hover.at(t.now);
    const pinned = t.pinLit !== null;
    if (pinChanged) {
      this.pinFrom = this.pinMix(t.now);
      this.pinTo = pinned ? 1 : 0;
      this.pin.run(t.now, pinned, t.still);
    }
    if (hoverChanged) this.hover.run(t.now, t.hoverLit !== null, t.still);
    for (const batch of batches) {
      const { layer } = batch;
      let c = this.channels.get(batch);
      let changed = c === undefined;
      if (c === undefined) {
        const next = litBytes(layer, t.hoverLit, scene, layout);
        const none = new Uint8Array(layer.n);
        c = { prev: next, next, pin: none };
        this.channels.set(batch, c);
      } else if (hoverChanged) {
        const prev = frozen(c.prev, c.next, mixed);
        const next = litBytes(layer, t.hoverLit, scene, layout);
        // Most layers hold nothing of either path: their buffer stays as it is.
        changed = !same(prev, c.prev) || !same(next, c.next);
        c.prev = prev;
        c.next = next;
      }
      // A pin that goes away keeps its bytes while the rest of the map comes back.
      if (fresh || (pinned && pinChanged)) {
        const pin = litBytes(layer, t.pinLit, scene, layout);
        changed ||= !same(pin, c.pin);
        c.pin = pin;
      }
      if (changed) write(batch, interleave(c.prev, c.next, c.pin));
    }
    this.hoverShown = t.hoverLit;
    this.pinShown = t.pinLit;
  }
}
