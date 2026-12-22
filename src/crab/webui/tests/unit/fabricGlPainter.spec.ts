// What a frame costs, counted and not timed: a fake WebGL context records the calls of the painter
// and of the label atlas.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FabColors } from "@/lib/fabricDrawColors";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { buildSceneBundle } from "@/lib/fabricSceneUse";
import { Atlas } from "@/lib/gl/atlas";
import { GlPainter, type Frame } from "@/lib/gl/painter";
import type { LabelItem } from "@/lib/gl/labelSet";
import { fixtureFabric } from "./sceneHelpers";

/** Every call by name; constants read as themselves. */
function fakeGl() {
  const calls: Record<string, number> = {};
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (_, name: string) =>
      /^[A-Z0-9_]+$/.test(name)
        ? name
        : () => {
            calls[name] = (calls[name] ?? 0) + 1;
            return name === "isContextLost" ? false : {};
          },
  });
  const count = (...names: string[]) => names.reduce((s, n) => s + (calls[n] ?? 0), 0);
  const clear = () => Object.keys(calls).forEach((k) => delete calls[k]);
  return { gl: gl as unknown as WebGL2RenderingContext, count, clear };
}

/** A 2D context that takes anything; `drawn` is told of every string written. */
function fakeCtx(drawn: () => void = () => undefined) {
  return new Proxy({} as Record<string, unknown>, {
    get: (_, name: string) => {
      if (name === "measureText") return (t: string) => ({ width: 6 * t.length });
      if (name === "createLinearGradient") return () => ({ addColorStop: () => undefined });
      if (name === "fillText") return drawn;
      return () => undefined;
    },
    set: () => true,
  });
}

const colors = new Proxy({} as Record<string, unknown>, {
  get: (_, name: string) =>
    name === "states" || name === "jobs" || name === "palette" || name === "ramp"
      ? Array(9).fill("#808080")
      : name === "mono" || name === "sans"
        ? "monospace"
        : "#808080",
}) as unknown as FabColors;

beforeEach(() => {
  vi.stubGlobal("document", {
    createElement: () => ({ width: 0, height: 0, getContext: () => fakeCtx() }),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fabric = fixtureFabric("physical7k");
const bundle = buildSceneBundle(layoutInputOf(fabric, buildFabricIndex(fabric)))!;

const frame = (x: number, now: number): Frame => ({
  view: { k: 0.8, x, y: 40 },
  width: 3400,
  height: 1400,
  dpr: 1,
  now,
  gesturing: true,
  still: true,
  colors,
  accent: "#808080",
  states: null,
  stamp: 0,
  overlay: null,
  jobLit: null,
  traffic: null,
  selection: null,
  hover: null,
  pinned: null,
  hoverLit: null,
  pinLit: null,
  hoverPart: null,
  interiors: null,
  internals: "auto",
});

describe("a frame of the painter", () => {
  const painted = () => {
    const fake = fakeGl();
    const canvas = { getContext: () => fake.gl, width: 0, height: 0 };
    const painter = new GlPainter(canvas as unknown as HTMLCanvasElement);
    painter.setBundle(bundle);
    // The first frames write everything, and the labels follow a few at a time.
    let now = 0;
    let left = 200;
    while (painter.draw(frame(20, (now += 16)))) expect(--left).toBeGreaterThan(0);
    return { fake, painter, now };
  };

  it("uploads and builds nothing while the camera pans", () => {
    const { fake, painter, now } = painted();
    fake.clear();
    for (let i = 1; i <= 10; i++) painter.draw(frame(20 + i * 8, now + i * 16));
    expect(fake.count("bufferData", "bufferSubData", "texImage2D", "texSubImage2D")).toBe(0);
    expect(fake.count("createBuffer", "createVertexArray", "createTexture")).toBe(0);
    // One draw per layer that shows, however many nodes it holds.
    expect(fake.count("drawArraysInstanced", "drawArrays") / 10).toBeLessThan(30);
  });

  it("asks for no other frame once it is still", () => {
    const { painter, now } = painted();
    expect(painter.draw(frame(20, now + 16))).toBe(false);
  });

  it("gives back every GPU object", () => {
    const fake = fakeGl();
    const canvas = { getContext: () => fake.gl, width: 0, height: 0 };
    for (let round = 0; round < 3; round++) {
      fake.clear();
      const painter = new GlPainter(canvas as unknown as HTMLCanvasElement);
      painter.setBundle(bundle);
      painter.draw(frame(20, 16));
      painter.destroy();
      for (const kind of ["Buffer", "VertexArray", "Texture"])
        expect(fake.count(`delete${kind}`)).toBe(fake.count(`create${kind}`));
      expect(fake.count("deleteProgram")).toBe(fake.count("createProgram"));
    }
  });
});

describe("new labels", () => {
  it("are written for a few ms a frame, in whole rows, the rest later", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let written = 0;
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () =>
          fakeCtx(() => {
            written += 1;
            now += 1;
          }),
      }),
    });
    const atlas = new Atlas(fakeGl().gl);
    const items = Array.from({ length: 300 }, (_, i) => ({
      text: `node${i}`,
      font: "11px monospace",
      color: "#808080",
      halo: null,
      align: "left",
      wx: 0,
      wy: 0,
      alpha: 1,
    })) as LabelItem[];
    expect(atlas.add(items)).toBe(true);
    // One row of the 2048 px atlas: at 6 px a letter, about forty names.
    const row = written;
    expect(row).toBeGreaterThan(30);
    expect(row).toBeLessThan(60);
    let frames = 1;
    while (atlas.add(items)) frames += 1;
    expect(written).toBe(300);
    expect(frames).toBe(Math.ceil(300 / row));
  });

  it("sizes a label by its px size, not by its weight", () => {
    vi.stubGlobal("document", {
      createElement: () => ({ width: 0, height: 0, getContext: () => fakeCtx() }),
    });
    const atlas = new Atlas(fakeGl().gl);
    const title = {
      text: "cell 1",
      font: "500 13px monospace",
      color: "#808080",
      halo: null,
      align: "left",
      wx: 0,
      wy: 0,
      alpha: 1,
    } as LabelItem;
    expect(atlas.add([title])).toBe(false);
    // One line and a half of 13 px, and 3 px of padding above and below.
    expect(atlas.get(title)!.h).toBe(26);
  });
});
