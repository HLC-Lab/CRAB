// The cards of a small cluster and the insides of the nodes. They are drawn by the 2D functions of
// the Canvas renderer into one texture per look and size, then blitted over the tiles by the GPU: a
// frame of a gesture draws nothing in 2D.

import { UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabColors, Overlay } from "@/lib/fabricDrawColors";
import { drawCards } from "@/lib/fabricSceneCards";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import type { LodWeights } from "@/lib/fabricSceneLod";
import { drawInteriorText, drawInteriors } from "@/lib/fabricSceneNodeDraw";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { View } from "@/lib/fabricMapView";
import type { Program } from "@/lib/gl/context";
import { sizeStep, SPRITE_PAD, type Sprite, type SpriteCache } from "@/lib/gl/sprites";

export interface SketchFrame {
  gl: WebGL2RenderingContext;
  /** The sprite program, with the camera already set. */
  program: Program;
  cache: SpriteCache;
  input: SceneDrawInput;
  view: View;
  dpr: number;
  wt: LodWeights;
  /** While the camera moves a sketch of any size is stretched; crisp ones follow once it settles. */
  gesturing: boolean;
  states: AppliedStates | null;
  overlay: Overlay | null;
  colors: FabColors;
  interiors: NodeInteriors | null;
  hoverPart: { node: number; id: string } | null;
  /** The scene nodes in view. */
  ids: number[];
  /** How bright a node's sketch is. */
  alphaOf: (node: number) => number;
  /** A stable name for an interior (the same object for every node of its kind). */
  nameOf: (interior: object) => number;
}

/** The widest a sketch is first drawn while the camera moves (css px). */
const GESTURE_W = 320;
/** Past this many nodes in view their names are too small to draw inside them. */
const MAX_NAMED = 400;

/** How far the cards have come in: a small cluster's earlier than a large one's. */
export function cardWeight(small: boolean, wt: LodWeights): number {
  return small ? wt.D : wt.card;
}

export function drawSketches(f: SketchFrame): void {
  const { gl, program, cache, input, wt, ids } = f;
  const { scene, layout } = input;
  const card = cardWeight(scene.small, wt);
  const cards = card > 0.01 && wt.E1 <= 0.99;
  const interiors = f.interiors;
  const inside = interiors !== null && wt.E1 > 0.01;
  if ((!cards && !inside) || ids.length === 0) return;

  const full = sizeStep(TILE_W * f.view.k);
  const want = f.gesturing ? Math.min(full, GESTURE_W) : full;
  const at = (n: number, k: number): View => ({
    k,
    x: -layout.nodes.x[n] * k,
    y: -layout.nodes.y[n] * k,
  });
  const sketch = (key: string, draw: (ctx: CanvasRenderingContext2D, k: number) => void) => {
    const k = want / TILE_W;
    // Past the biggest texture the sketch is drawn at a lower resolution and stretched.
    const dpr = Math.min(f.dpr, 4088 / (want + 2 * SPRITE_PAD));
    return cache.get(key, want, TILE_H * k, dpr, f.gesturing, (ctx) => draw(ctx, k));
  };
  const blit = (sprite: Sprite | null, n: number, alpha: number) => {
    if (sprite === null) return;
    gl.bindTexture(gl.TEXTURE_2D, sprite.texture);
    gl.uniform4f(program.at("uRect"), layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H);
    gl.uniform1f(program.at("uPadPx"), (SPRITE_PAD * f.view.k * TILE_W) / sprite.w);
    gl.uniform1f(program.at("uAlpha"), alpha);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE0);
  const codeOf = (host: number) => (f.states === null ? UNKNOWN_BUCKET : f.states.codes[host]);

  if (cards) {
    // The words leave early, so a card and the interior over it never read together.
    const bare = wt.E1 > 0.2;
    const look = { ...wt, E1: bare ? 0.5 : 0 };
    for (const n of ids) {
      const host = scene.nodes.host[n];
      const job = f.overlay ? (f.overlay.colors[host] ?? 0) : -1;
      const key = `c|${n}|${bare}|${codeOf(host)}|${job}|${f.overlay?.palette?.[job] ?? ""}`;
      const sprite = sketch(key, (ctx, k) =>
        drawCards({
          ctx,
          input,
          view: at(n, k),
          wt: look,
          weight: 1,
          dim: 1,
          tileIds: [n],
          tileCount: 1,
        }),
      );
      blit(sprite, n, card * f.alphaOf(n));
    }
  }
  if (!inside) return;
  const named = ids.length <= MAX_NAMED;
  for (const n of ids) {
    const interior = interiors.interiorOf(n);
    if (interior === null) continue;
    const host = scene.nodes.host[n];
    const part = f.hoverPart !== null && f.hoverPart.node === host ? f.hoverPart : null;
    const shared = (k: number) => ({
      scene,
      layout,
      colors: f.colors,
      view: at(n, k),
      width: k * TILE_W,
      height: k * TILE_H,
      dim: 1,
      // The real stage decided the fade; the texture holds the drawing in full.
      weight: 1,
      interiors,
      states: f.states,
      hoverPart: part,
      tileIds: [n],
      tileCount: 1,
    });
    // The drawing is one texture per kind; the name and words over it are the node's own.
    const body = sketch(`i|${f.nameOf(interior)}|${part ? part.id : ""}`, (ctx, k) => {
      ctx.save();
      ctx.scale(k, k);
      ctx.translate(-layout.nodes.x[n], -layout.nodes.y[n]);
      drawInteriors({ ...shared(k), ctx, wt });
      ctx.restore();
    });
    blit(body, n, wt.E1 * f.alphaOf(n));
    if (!named) continue;
    const words = sketch(`t|${n}|${codeOf(host)}`, (ctx, k) =>
      drawInteriorText(ctx, { ...shared(k), wt, dpr: f.dpr }),
    );
    blit(words, n, wt.E1 * f.alphaOf(n));
  }
}
