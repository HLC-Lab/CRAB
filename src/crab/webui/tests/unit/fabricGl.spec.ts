// The pure parts of the WebGL map (lib/gl): the instances built from a scene, camera precision,
// label choice and fades, lit bytes and mixes, and what does and does not ask for an upload.

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_COLORS } from "@/lib/fabricDrawColors";
import { applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { litOfTarget } from "@/lib/fabricSceneFocus";
import { TILE_W } from "@/lib/fabricSceneLayout";
import { buildSceneBundle } from "@/lib/fabricSceneUse";
import { cameraOf } from "@/lib/gl/camera";
import { LitChannels } from "@/lib/gl/channels";
import { parseColor } from "@/lib/gl/color";
import { buildGeometry, CURVE_FLOATS, densityAlpha, RECT_FLOATS } from "@/lib/gl/geometry";
import { Fade, FADE_IN_MS, FADE_OUT_MS, frozen, litBytes } from "@/lib/gl/highlight";
import {
  labelRecorder,
  labelsHold,
  marginView,
  retarget,
  stepFades,
  type LabelItem,
} from "@/lib/gl/labelSet";
import {
  CURVE_BYTES,
  markRects,
  paint,
  RECT_BYTES,
  selectionRects,
  type PaintInput,
} from "@/lib/gl/paint";
import { SpriteCache } from "@/lib/gl/sprites";
import { Stale } from "@/lib/gl/uploads";
import { NodeSelection } from "@/lib/selection";
import { fixtureFabric } from "./sceneHelpers";

const fabric = fixtureFabric("cells23");
const index = buildFabricIndex(fabric);
const bundle = buildSceneBundle(layoutInputOf(fabric, index))!;
const { scene, layout, geo } = bundle;
const geometry = buildGeometry(scene, layout, geo);

describe("the instances", () => {
  it("has one tile per node and one curve per cable and pair", () => {
    expect(geometry.rects.tiles.n).toBe(scene.nodes.n);
    // A link routed through a gutter is three curves of one id.
    const { cablesLower, cablesUpper, pairsLower, pairsUpper } = geometry.curves;
    expect(new Set([...cablesLower.ids, ...cablesUpper.ids]).size).toBe(scene.cables.n);
    expect(new Set([...pairsLower.ids, ...pairsUpper.ids]).size).toBe(scene.pairs.n);
    expect(new Set(geometry.curves.ribbons.ids).size).toBe(layout.ribbons.length);
    expect(geometry.rects.switches.n).toBe(scene.switches.n);
  });

  it("puts a cable's ends on its port slots", () => {
    const layer = geometry.curves.cablesLower;
    const id = layer.ids[0];
    const data = layer.data;
    expect([data[0], data[1], data[6], data[7]]).toEqual([
      layout.cables.x1[id],
      layout.cables.y1[id],
      layout.cables.x2[id],
      layout.cables.y2[id],
    ]);
    expect(data.length).toBe(layer.n * CURVE_FLOATS);
  });

  it("puts each tile where the layout puts its node", () => {
    const layer = geometry.rects.tiles;
    const i = layer.n - 1;
    expect(layer.data[i * RECT_FLOATS]).toBe(layout.nodes.x[layer.ids[i]]);
    expect(layer.data[i * RECT_FLOATS + 2]).toBe(TILE_W);
  });

  it("fades crowded links, not sparse ones", () => {
    expect(densityAlpha(8)).toBe(1);
    expect(densityAlpha(0.1)).toBe(0.3);
    expect(densityAlpha(0.75)).toBeGreaterThan(0.3);
    expect(densityAlpha(0.75)).toBeLessThan(1);
  });
});

describe("the camera", () => {
  it("keeps deep zoom far from the origin within a twentieth of a pixel", () => {
    const view = { x: -2_800_000.37, y: -1_100_000.81, k: 140 };
    const cam = cameraOf(view);
    for (const world of [20000.25, 20003.5, 19999]) {
      const stored = Math.fround(world);
      // What the shader does, in float32.
      const d = Math.fround(Math.fround(stored - cam.hi[0]) - Math.fround(cam.lo[0]));
      const screen = Math.fround(d * cam.k);
      expect(Math.abs(screen - (stored * view.k + view.x))).toBeLessThan(0.05);
    }
  });
});

describe("colours", () => {
  it("reads hex and rgba tokens", () => {
    expect(parseColor("#3a8fd6")).toEqual([58, 143, 214, 255]);
    expect(parseColor("rgba(150, 160, 224, 0.5)")).toEqual([150, 160, 224, 128]);
  });
});

describe("paint", () => {
  const states = applyStates(index, { allocated: index.hosts[0] });
  const base = {
    scene,
    layout,
    geo,
    colors: DEFAULT_COLORS,
    states,
    overlay: null,
    jobLit: null,
    traffic: null,
  };

  it("colours a tile by its node's state", () => {
    const bytes = paint(geometry, base).rects.tiles;
    const n = geo.nodeOfHost[0];
    expect([...bytes.subarray(n * RECT_BYTES, n * RECT_BYTES + 3)]).toEqual([58, 143, 214]);
  });

  it("leaves the tiles alone for a hovered job, and rings its nodes", () => {
    const jobLit = new Uint8Array(scene.nodes.n);
    jobLit[5] = 1;
    const overlay = { colors: new Uint16Array(index.hosts.length) };
    const plain = paint(geometry, { ...base, overlay }).rects.tiles;
    expect(paint(geometry, { ...base, overlay, jobLit }).rects.tiles).toEqual(plain);
    const marks = markRects({ ...base, overlay, jobLit });
    expect(marks.tiles.layer.n).toBe(1);
    expect(marks.tiles.layer.ids[0]).toBe(5);
    expect(markRects(base).tiles.layer.n).toBe(0);
  });

  it("rings the selected tiles and dashes a partly selected leaf", () => {
    const selection = new NodeSelection(index.hosts.length);
    selection.add([0]);
    const rects = selectionRects(scene, layout, geo, DEFAULT_COLORS, selection);
    expect(rects.tiles.layer.n).toBe(1);
    expect(rects.leaves.layer.n).toBe(1);
    expect(rects.leaves.bytes[9]).toBe(255);
  });

  it("colours a loaded link with the steps the key shows", () => {
    const n = layout.ribbons.length;
    const some = { value: new Float32Array(n), dashed: new Uint8Array(n) };
    some.value[0] = 1;
    some.dashed[1] = 1;
    const traffic = {
      ribbonValue: some.value,
      ribbonDashed: some.dashed,
      pairValue: new Float32Array(scene.pairs.n),
      pairDashed: new Uint8Array(scene.pairs.n),
      cableValue: new Float32Array(scene.cables.n),
      cableDashed: new Uint8Array(scene.cables.n),
      nodeValue: null,
      nodeKnown: null,
    } as unknown as PaintInput["traffic"];
    const bytes = paint(geometry, { ...base, traffic }).curves.ribbons;
    const { ids } = geometry.curves.ribbons;
    const rgb = (id: number) => {
      const i = ids.indexOf(id);
      return [...bytes.subarray(i * CURVE_BYTES, i * CURVE_BYTES + 3)];
    };
    const ramp = DEFAULT_COLORS.ramp.map((c) => parseColor(c).slice(0, 3));
    expect(rgb(0)).toEqual(ramp[ramp.length - 1]);
    expect(rgb(2)).toEqual(ramp[0]);
    expect(rgb(1)).toEqual(parseColor(DEFAULT_COLORS.global).slice(0, 3));
  });

  it("gives every idle band the same thin stroke in the traffic view", () => {
    const zeros = (n: number) => ({ value: new Float32Array(n), dashed: new Uint8Array(n) });
    const [ribbon, pair, cable] = [layout.ribbons.length, scene.pairs.n, scene.cables.n].map(zeros);
    const traffic = {
      ribbonValue: ribbon.value,
      ribbonDashed: ribbon.dashed,
      pairValue: pair.value,
      pairDashed: pair.dashed,
      cableValue: cable.value,
      cableDashed: cable.dashed,
      nodeValue: null,
      nodeKnown: null,
    } as unknown as PaintInput["traffic"];
    const bytes = paint(geometry, { ...base, traffic }).curves.ribbons;
    const { data, n } = geometry.curves.ribbons;
    expect(n).toBeGreaterThan(1);
    for (let i = 0; i < n; i++) {
      const own = data[i * CURVE_FLOATS + 8];
      const stroke = (bytes[i * CURVE_BYTES + 4] / 32) * own;
      expect(Math.abs(stroke - 0.9)).toBeLessThanOrEqual(own / 64 + 1e-6);
    }
  });
});

describe("the lit path", () => {
  const host = 0;
  const lit = litOfTarget(scene, geo, index, { kind: "node", node: host });

  it("marks the instances on the path only", () => {
    const tiles = litBytes(geometry.rects.tiles, lit, scene, layout);
    expect(tiles.filter((v) => v === 255)).toHaveLength(1);
    expect(tiles[geo.nodeOfHost[host]]).toBe(255);
    expect(litBytes(geometry.rects.tiles, null, scene, layout).some((v) => v > 0)).toBe(false);
  });

  it("freezes a crossfade where it stands", () => {
    expect([...frozen(Uint8Array.of(0, 255), Uint8Array.of(255, 0), 0.2)]).toEqual([51, 204]);
  });

  it("fades in faster than out, and not at all with reduced motion", () => {
    const fade = new Fade();
    fade.run(1000, true, false);
    expect(fade.at(1000 + FADE_IN_MS / 2)).toBeCloseTo(0.5);
    fade.run(1000, false, false);
    expect(fade.at(1000 + FADE_IN_MS)).toBeLessThan(1);
    expect(fade.at(1000 + FADE_OUT_MS)).toBe(1);
    fade.run(1000, true, true);
    expect(fade.done(1000)).toBe(true);
  });

  it("writes bytes only when a target changes, and only for layers that differ", () => {
    const channels = new LitChannels<{ layer: typeof geometry.rects.tiles }>();
    const batches = [{ layer: geometry.rects.tiles }, { layer: geometry.rects.coreBoxes }];
    let writes: number[] = [];
    const run = (hoverLit: typeof lit | null, now: number) => {
      writes = [];
      channels.update(
        batches,
        scene,
        layout,
        { hoverLit, pinLit: null, now, still: false },
        (b) => void writes.push(batches.indexOf(b)),
      );
      return writes;
    };
    expect(run(null, 0)).toEqual([0, 1]);
    expect(run(null, 16)).toEqual([]);
    expect(run(lit, 32)).toEqual([0]);
    expect(run(lit, 48)).toEqual([]);
    expect(channels.fading(48)).toBe(true);
    expect(channels.fading(32 + FADE_IN_MS)).toBe(false);
    expect(channels.lit(32 + FADE_IN_MS)).toBe(true);
    expect(channels.pinMix(1000)).toBe(0);
  });
});

describe("uploads", () => {
  it("asks only when a part differs", () => {
    const stale = new Stale();
    const states = {};
    expect(stale.changed("paint", [states, 1])).toBe(true);
    expect(stale.changed("paint", [states, 1])).toBe(false);
    expect(stale.changed("paint", [states, 2])).toBe(true);
    stale.clear();
    expect(stale.changed("paint", [states, 2])).toBe(true);
  });
});

describe("labels", () => {
  const view = { x: 10, y: 20, k: 2 };

  it("keeps the recorded set until the zoom steps or the pan leaves the margin", () => {
    const recorded = marginView(view, 1000, 500, true);
    expect(labelsHold(recorded, view, 1000, 500, true)).toBe(true);
    expect(labelsHold(recorded, { ...view, x: 200 }, 1000, 500, true)).toBe(true);
    expect(labelsHold(recorded, { ...view, x: 500 }, 1000, 500, true)).toBe(false);
    expect(labelsHold(recorded, { ...view, k: 3 }, 1000, 500, true)).toBe(false);
    // Settled, it records the exact view once.
    expect(labelsHold(recorded, view, 1000, 500, false)).toBe(false);
    expect(labelsHold(marginView(view, 1000, 500, false), view, 1000, 500, false)).toBe(true);
    expect(labelsHold(null, view, 1000, 500, true)).toBe(false);
  });

  it("turns drawn strings into items anchored in the world", () => {
    const { ctx, items } = labelRecorder((t) => t.length * 6, marginView(view, 100, 100, false));
    ctx.save();
    ctx.font = "10px mono";
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#000";
    ctx.strokeText("island", 30, 40);
    ctx.fillText("island", 30, 40);
    ctx.restore();
    expect(items).toEqual([
      expect.objectContaining({ text: "island", halo: "#000", wx: 10, wy: 10, color: "#fff" }),
    ]);
  });

  it("fades new labels in and gone ones out", () => {
    const item: LabelItem = {
      text: "a",
      font: "10px mono",
      color: "#fff",
      halo: null,
      align: "left",
      wx: 0,
      wy: 0,
      alpha: 1,
    };
    let shown = retarget(new Map(), [item], false);
    expect([...shown.values()][0].alpha).toBe(0);
    expect(stepFades(shown, FADE_IN_MS, FADE_IN_MS)).toBe(false);
    shown = retarget(shown, [], false);
    expect(stepFades(shown, FADE_IN_MS / 2, FADE_IN_MS)).toBe(true);
    stepFades(shown, FADE_IN_MS, FADE_IN_MS);
    expect(shown.size).toBe(0);
  });
});

describe("the sketch cache", () => {
  it("draws within the frame's time, reuses any size on the move and redraws once still", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const ctx = { setTransform: () => undefined };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
    const gl = new Proxy({}, { get: () => () => ({}) }) as unknown as WebGL2RenderingContext;
    const cache = new SpriteCache(gl);
    let drawn = 0;
    const get = (key: string, w: number, anySize: boolean) =>
      cache.get(key, w, 10, 1, anySize, () => {
        drawn += 1;
        now += 10;
      });

    cache.begin();
    expect(get("a", 100, false)?.w).toBe(100);
    expect(get("b", 100, false)).toBeNull();
    expect(cache.pending).toBe(true);

    cache.begin();
    expect(get("a", 200, true)?.w).toBe(100);
    expect([drawn, cache.pending]).toEqual([1, false]);

    cache.begin();
    expect(get("a", 200, false)?.w).toBe(200);
    expect(get("a", 300, false)?.w).toBe(200);
    expect([drawn, cache.pending]).toEqual([2, true]);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
