// Small canvas drawings kept as textures: the inside of a node, a small cluster's card and the state
// glyphs. Each is drawn once for what it shows and the size it shows at, then blitted by the GPU.

import { textureOf } from "@/lib/gl/context";

/** Css px of room round a sketch, for outlines that sit on its edge. */
export const SPRITE_PAD = 4;
/** Textures kept at most, in device pixels. */
const BUDGET = 16_000_000;

interface Entry {
  texture: WebGLTexture;
  pixels: number;
}

export class SpriteCache {
  private readonly entries = new Map<string, Entry>();
  private pixels = 0;
  private canvas: HTMLCanvasElement | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  /**
   * The texture for `key`, drawn by `draw` when it is not there. `w` x `h` are css px without the
   * padding; `draw` gets a context whose origin is the sketch's corner, in css px.
   */
  get(
    key: string,
    w: number,
    h: number,
    dpr: number,
    draw: (ctx: CanvasRenderingContext2D) => void,
  ): WebGLTexture {
    const old = this.entries.get(key);
    if (old !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, old);
      return old.texture;
    }
    const canvas = (this.canvas ??= document.createElement("canvas"));
    canvas.width = Math.max(1, Math.min(4096, Math.ceil((w + 2 * SPRITE_PAD) * dpr)));
    canvas.height = Math.max(1, Math.min(4096, Math.ceil((h + 2 * SPRITE_PAD) * dpr)));
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, SPRITE_PAD * dpr, SPRITE_PAD * dpr);
    draw(ctx);
    const entry = { texture: textureOf(this.gl, canvas), pixels: canvas.width * canvas.height };
    this.entries.set(key, entry);
    this.pixels += entry.pixels;
    for (const [k, e] of this.entries) {
      if (this.pixels <= BUDGET || k === key) break;
      this.gl.deleteTexture(e.texture);
      this.pixels -= e.pixels;
      this.entries.delete(k);
    }
    return entry.texture;
  }

  clear(): void {
    for (const e of this.entries.values()) this.gl.deleteTexture(e.texture);
    this.entries.clear();
    this.pixels = 0;
  }
}

/** A tile width rounded to steps, so a slow zoom reuses a sketch instead of drawing one per frame. */
export function sizeStep(px: number): number {
  return Math.round(2 ** (Math.round(Math.log2(px) * 4) / 4));
}
