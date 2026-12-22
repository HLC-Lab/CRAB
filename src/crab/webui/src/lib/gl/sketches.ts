// The cards of a small cluster and the insides of the nodes. They are drawn by the 2D functions of
// the Canvas renderer into one texture per look and size, then blitted over the tiles by the GPU: a
// frame of a gesture draws nothing in 2D.

import { UNKNOWN_BUCKET, type AppliedStates } from "@/lib/fabricIndex";
import type { FabColors, Overlay } from "@/lib/fabricDrawColors";
import { drawCards } from "@/lib/fabricSceneCards";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import type { LodWeights } from "@/lib/fabricSceneLod";
import { interiorWeights } from "@/lib/fabricSceneNode";
import { drawInteriorText, drawInteriors } from "@/lib/fabricSceneNodeDraw";
import type { NodeInteriors } from "@/lib/fabricSceneNodeKinds";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { View } from "@/lib/fabricMapView";
import type { Program } from "@/lib/gl/context";
import { sizeStep, SPRITE_PAD, type SpriteCache } from "@/lib/gl/sprites";

export interface SketchFrame {
  gl: WebGL2RenderingContext;
  /** The sprite program, with the camera already set. */
  program: Program;
  cache: SpriteCache;
  input: SceneDrawInput;
  view: View;
  dpr: number;
  wt: LodWeights;
  /** While the camera moves a sketch is drawn small and stretched; crisp once it settles. */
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

/** The widest a sketch is drawn while the camera moves (css px). */
const GESTURE_W = 320;
/** Sketches are redrawn when their fade moves by this much. */
const step8 = (v: number) => Math.round(v * 8) / 8;

export function drawSketches(f: SketchFrame): void {
  const { gl, program, cache, input, wt, ids } = f;
  const { scene, layout } = input;
  const cards = scene.small && wt.D > 0.01;
  const interiors = f.interiors;
  const inside = interiors !== null && wt.E1 > 0.01;
  if ((!cards && !inside) || ids.length === 0) return;

  const full = sizeStep(TILE_W * f.view.k);
  const w = f.gesturing ? Math.min(full, GESTURE_W) : full;
  const k = w / TILE_W;
  const h = TILE_H * k;
  // Past the biggest texture the sketch is drawn at a lower resolution and stretched.
  const dpr = Math.min(f.dpr, 4088 / (w + 2 * SPRITE_PAD));
  const at = (n: number): View => ({ k, x: -layout.nodes.x[n] * k, y: -layout.nodes.y[n] * k });
  const blit = (texture: WebGLTexture, n: number, alpha: number) => {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform4f(program.at("uRect"), layout.nodes.x[n], layout.nodes.y[n], TILE_W, TILE_H);
    gl.uniform1f(program.at("uPadPx"), (SPRITE_PAD * f.view.k) / k);
    gl.uniform1f(program.at("uAlpha"), alpha);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE0);

  if (cards) {
    const faded = { ...wt, D: step8(wt.D), E1: step8(wt.E1) };
    for (const n of ids) {
      const host = scene.nodes.host[n];
      const code = f.states === null ? UNKNOWN_BUCKET : f.states.codes[host];
      const job = f.overlay ? (f.overlay.colors[host] ?? 0) : -1;
      const key = `c|${n}|${w}|${faded.D}|${faded.E1}|${code}|${job}|${f.overlay?.palette?.[job] ?? ""}`;
      const texture = cache.get(key, w, h, dpr, (ctx) =>
        drawCards({
          ctx,
          input,
          view: at(n),
          wt: faded,
          dim: 1,
          tileIds: [n],
          tileCount: 1,
        }),
      );
      blit(texture, n, f.alphaOf(n));
    }
  }
  if (!inside) return;
  // Text only when few enough nodes are in view for it to be read.
  const text = ids.length <= 120 && wt.E2 >= 0.02 && interiorWeights(w).text >= 0.02;
  const e2 = step8(wt.E2);
  for (const n of ids) {
    const interior = interiors.interiorOf(n);
    const note = interior === null ? interiors.hiddenNote(n) : "";
    if (interior === null && note === "") continue;
    const host = scene.nodes.host[n];
    const part = f.hoverPart !== null && f.hoverPart.node === host ? f.hoverPart : null;
    const look = interior === null ? note : f.nameOf(interior);
    const key = `i|${look}|${w}|${e2}|${text}|${part ? `${part.node}.${part.id}` : ""}`;
    const texture = cache.get(key, w, h, dpr, (ctx) => {
      const shared = {
        scene,
        layout,
        colors: f.colors,
        view: at(n),
        width: w,
        height: h,
        dim: 1,
        interiors,
        hoverPart: part,
        tileIds: [n],
        tileCount: 1,
      };
      ctx.save();
      ctx.scale(k, k);
      ctx.translate(-layout.nodes.x[n], -layout.nodes.y[n]);
      drawInteriors({ ...shared, ctx, wt: { ...wt, E1: 1, E2: e2 } });
      ctx.restore();
      drawInteriorText(ctx, { ...shared, wt: { ...wt, E1: 1, E2: text ? e2 : 0 }, dpr });
    });
    blit(texture, n, wt.E1 * f.alphaOf(n));
  }
}
