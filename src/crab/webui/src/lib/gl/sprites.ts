// Small canvas drawings kept as textures: the inside of a node, a small cluster's card and the state
// glyphs. Each is drawn once for what it shows and the size it shows at, then blitted by the GPU.

import { textureOf } from "@/lib/gl/context";

/** Css px of room round a sketch, for outlines that sit on its edge. */
export const SPRITE_PAD = 4;
/** Textures kept at most, in device pixels. */
const BUDGET = 16_000_000;
/** New drawings stop for this frame after this long; the rest follow in the next frames. */
const FRAME_MS = 2.5;

export interface Sprite {
  texture: WebGLTexture;
  pixels: number;
  /** The css width it was drawn for. */
  w: number;
}

export class SpriteCache {
  private readonly entries = new Map<string, Sprite>();
  private spent = 0;
  /** A sketch of this frame was put off: another frame is needed. */
  pending = false;
  private pixels = 0;
  private canvas: HTMLCanvasElement | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  /** A new frame: the drawing time starts again. */
  begin(): void {
    this.spent = 0;
    this.pending = false;
  }

  /**
   * The sketch for `key` at `w` x `h` css px (without the padding), drawn by `draw` with its origin
   * at the sketch's corner. With `anySize` (the camera is moving) one drawn at another size will do.
   * Once the frame's drawing time is used up, what is there is returned (or nothing) and `pending`
   * asks for another frame.
   */
  get(
    key: string,
    w: number,
    h: number,
    dpr: number,
    anySize: boolean,
    draw: (ctx: CanvasRenderingContext2D) => void,
  ): Sprite | null {
    const old = this.entries.get(key);
    if (old !== undefined && (old.w === w || anySize || this.spent >= FRAME_MS)) {
      if (old.w !== w && !anySize) this.pending = true;
      this.entries.delete(key);
      this.entries.set(key, old);
      return old;
    }
    if (this.spent >= FRAME_MS) {
      this.pending = true;
      return null;
    }
    const start = performance.now();
    if (old !== undefined) this.drop(key, old);
    const canvas = (this.canvas ??= document.createElement("canvas"));
    canvas.width = Math.max(1, Math.min(4096, Math.ceil((w + 2 * SPRITE_PAD) * dpr)));
    canvas.height = Math.max(1, Math.min(4096, Math.ceil((h + 2 * SPRITE_PAD) * dpr)));
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, SPRITE_PAD * dpr, SPRITE_PAD * dpr);
    draw(ctx);
    const entry = { texture: textureOf(this.gl, canvas), pixels: canvas.width * canvas.height, w };
    this.entries.set(key, entry);
    this.pixels += entry.pixels;
    for (const [k, e] of this.entries) {
      if (this.pixels <= BUDGET || k === key) break;
      this.drop(k, e);
    }
    this.spent += performance.now() - start;
    return entry;
  }

  private drop(key: string, e: Sprite): void {
    this.gl.deleteTexture(e.texture);
    this.pixels -= e.pixels;
    this.entries.delete(key);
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
