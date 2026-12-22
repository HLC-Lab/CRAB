// The text of the map: which strings show (recomputed on a zoom step, not per frame), their fades
// and the instanced quads that draw them out of the atlas.

import { drawLabels } from "@/lib/fabricSceneLabels";
import type { SceneDrawInput } from "@/lib/fabricSceneRender";
import type { View } from "@/lib/fabricMapView";
import { Atlas } from "@/lib/gl/atlas";
import type { Program } from "@/lib/gl/context";
import { FADE_IN_MS } from "@/lib/gl/highlight";
import {
  labelRecorder,
  labelsHold,
  marginView,
  retarget,
  stepFades,
  type Faded,
  type LabelItem,
  type RecordedView,
} from "@/lib/gl/labelSet";
import { weightsOf } from "@/lib/gl/scenePass";

const FLOATS = 11;

export interface LabelFrame {
  input: SceneDrawInput;
  view: View;
  width: number;
  height: number;
  gesturing: boolean;
  still: boolean;
  dt: number;
  /** The link counts of the hovered and the pinned pair. */
  links: LabelItem[];
  /** The scene nodes under a view of the stage. */
  nodesIn: (view: View, width: number, height: number) => number[];
}

export class LabelLayer {
  private readonly atlas: Atlas;
  private readonly buffer: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private shown = new Map<string, Faded>();
  private recorded: RecordedView | null = null;
  private count = 0;
  private dirty = false;
  /** Whether a fade moved last frame: its final step still has to reach the buffer. */
  private fading = false;
  private linkKey = "";

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.atlas = new Atlas(gl);
    this.buffer = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    let offset = 0;
    [2, 2, 2, 4, 1].forEach((size, at) => {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
      gl.vertexAttribDivisor(at, 1);
      offset += size;
    });
    gl.bindVertexArray(null);
  }

  /** The theme or the pixel ratio changed: every string is rasterised again. */
  reset(dpr: number): void {
    this.atlas.reset(dpr);
    this.forget();
  }

  /** The strings themselves changed (states, bundle). */
  forget(): void {
    this.recorded = null;
  }

  private record(f: LabelFrame): void {
    if (labelsHold(this.recorded, f.view, f.width, f.height, f.gesturing)) return;
    const recorded = marginView(f.view, f.width, f.height, f.gesturing);
    this.recorded = recorded;
    const { ctx, items } = labelRecorder((text, font) => this.atlas.measure(text, font), recorded);
    const { view, width, height } = recorded;
    const { wt } = weightsOf(view, {
      width: f.width,
      height: f.height,
      internals: f.input.internals,
    });
    const tiles = wt.name > 0.02 ? f.nodesIn(view, width, height) : [];
    drawLabels(ctx, f.input, view, width, height, wt, tiles, tiles.length);
    this.shown = retarget(this.shown, items, f.still);
    this.dirty = true;
  }

  /** Draw with `program` (camera already set). True while a label still fades. */
  draw(f: LabelFrame, program: Program): boolean {
    const { gl, atlas } = this;
    this.record(f);
    const moving = stepFades(this.shown, f.dt, FADE_IN_MS);
    const linkKey = f.links.map((l) => `${l.text}|${l.wx}|${l.wy}`).join();
    if (this.dirty || moving || this.fading || linkKey !== this.linkKey) {
      this.linkKey = linkKey;
      this.dirty = false;
      this.fading = moving;
      const list = [...this.shown.values()];
      for (const item of f.links) list.push({ item, alpha: 1, leaving: false });
      if (atlas.add(list.map((s) => s.item))) this.dirty = true;
      const data = new Float32Array(list.length * FLOATS);
      let n = 0;
      for (const { item, alpha } of list) {
        const s = atlas.get(item);
        if (s === undefined) continue;
        data.set([item.wx, item.wy, s.dx, s.dy, s.w, s.h, ...s.uv, alpha * item.alpha], n * FLOATS);
        n += 1;
      }
      this.count = n;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }
    if (this.count > 0) {
      gl.useProgram(program.handle);
      gl.bindVertexArray(this.vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
      gl.bindVertexArray(null);
    }
    return moving || this.dirty;
  }

  free(): void {
    this.atlas.free();
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteVertexArray(this.vao);
  }
}
