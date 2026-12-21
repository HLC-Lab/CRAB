/**
 * The scene map's overlays: jobs (colours, own outline, CRAB mark, planned/forecast dashes and a
 * highlighted job), traffic load mapped onto the scene's own cables/pairs/ribbons, and the forecast
 * boxes that stay nodes under the pointer.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_COLORS, type CableLoad, type Overlay } from "@/lib/fabricDrawColors";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { fitView } from "@/lib/fabricMapView";
import { SceneController, FIT_TILE_PX } from "@/lib/fabricSceneController";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { hitScene } from "@/lib/fabricSceneHit";
import {
  buildSceneTraffic,
  jobColor,
  sceneOldCableIndex,
  sceneNodeMask,
} from "@/lib/fabricSceneOverlays";
import { drawHighlight, drawScene, type SceneDrawInput } from "@/lib/fabricSceneRender";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { NodeSelection } from "@/lib/selection";
import { countingCtx } from "./sceneCtx";
import { dept16, dept64, fixtureFabric } from "./sceneHelpers";
import { buildFabricIndex as buildIndex } from "@/lib/fabricIndex";
import { layoutTiers } from "@/lib/fabricSceneLayout";
import { buildGeo } from "@/lib/fabricSceneGeo";
import { buildScene } from "@/lib/fabricSceneModel";

function rigOf(name: string) {
  const fabric = fixtureFabric(name);
  const index = buildFabricIndex(fabric);
  const input = layoutInputOf(fabric, index);
  const bundle = buildSceneBundle(input) as SceneBundle;
  const oldLayout = layoutFabric(input);
  const { scene, layout, geo } = bundle;
  const b = layout.bounds;
  const fit = fitView({ w: b.x1 - b.x0, h: b.y1 - b.y0 }, 1440, 900, 24, 150 / TILE_W, 48);
  const fitView0 = { k: fit.k, x: fit.x - b.x0 * fit.k, y: fit.y - b.y0 * fit.k };
  const draw = (extra: Partial<SceneDrawInput> = {}): SceneDrawInput => ({
    scene,
    layout,
    geo,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    lit: null,
    litColor: "#ff0",
    ...extra,
  });
  const viewAt = (tw: number, wx: number, wy: number) => {
    const k = tw / TILE_W;
    return { k, x: 720 - wx * k, y: 450 - wy * k };
  };
  return {
    fabric,
    index,
    input,
    bundle,
    oldLayout,
    scene,
    layout,
    geo,
    fit: fitView0,
    draw,
    viewAt,
  };
}

describe("jobs and forecast marks on the scene map", () => {
  const r = rigOf("physical7k");
  const n = 100;
  const host = r.scene.nodes.host[n];
  const view = r.viewAt(60, r.layout.nodes.x[n] + TILE_W / 2, r.layout.nodes.y[n] + TILE_H / 2);

  function overlayOf(extra: Partial<Overlay> = {}): Overlay {
    const colors = new Uint16Array(r.index.hosts.length);
    colors[host] = 2;
    return { colors, ...extra };
  }

  it("paints the job's node tiles in the job palette and steps the rest back", () => {
    const overlay = overlayOf();
    const c = countingCtx();
    const fills: string[] = [];
    const ctx = new Proxy(c.ctx, {
      set(target, prop, value) {
        if (prop === "fillStyle") fills.push(String(value));
        return Reflect.set(target, prop, value);
      },
    });
    drawScene(ctx, r.draw({ overlay }), view, 1440, 900, 1);
    expect(fills).toContain(jobColor(DEFAULT_COLORS, overlay, 2));
  });

  it("marks own jobs, CRAB jobs, planned nodes and the forecast box", () => {
    const overlay = overlayOf({
      outline: new Uint8Array(r.index.hosts.length),
      crab: new Uint8Array(r.index.hosts.length),
      expected: new Uint8Array(r.index.hosts.length),
      forecast: new Uint8Array(r.index.hosts.length),
    });
    overlay.outline![host] = 1;
    overlay.crab![host] = 1;
    const next = r.scene.nodes.host[n + 1];
    overlay.expected![next] = 1;
    const later = r.scene.nodes.host[n + 2];
    overlay.forecast![later] = 1;
    const styles: string[] = [];
    const widths: number[] = [];
    const c = countingCtx();
    const ctx = new Proxy(c.ctx, {
      set(target, prop, value) {
        if (prop === "strokeStyle") styles.push(String(value));
        if (prop === "lineWidth") widths.push(Number(value));
        return Reflect.set(target, prop, value);
      },
    });
    drawScene(ctx, r.draw({ overlay }), view, 1440, 900, 1);
    expect(styles).toContain(DEFAULT_COLORS.mine);
    expect(styles).toContain(DEFAULT_COLORS.text2);
    expect(styles).toContain(DEFAULT_COLORS.text);
    expect(widths).toContain(2);
    expect(c.calls.setLineDash ?? 0).toBeGreaterThan(0);
  });

  it("a highlighted job dims the rest and keeps its nodes bright and ringed", () => {
    const overlay = overlayOf();
    const jobLit = sceneNodeMask(r.scene, r.geo, [host]);
    expect(jobLit).not.toBeNull();
    const main = countingCtx();
    const styles: string[] = [];
    const ctx = new Proxy(main.ctx, {
      set(target, prop, value) {
        if (prop === "strokeStyle") styles.push(String(value));
        return Reflect.set(target, prop, value);
      },
    });
    drawHighlight(ctx, r.draw({ overlay, jobLit }), view, 1440, 900, 1);
    expect(main.fills.some((args) => args[0] === "evenodd")).toBe(true);
    expect(styles).toContain(DEFAULT_COLORS.hover);
  });

  it("forecasted nodes are hittable and clickable like any tile", () => {
    const k = view.k;
    const px = (r.layout.nodes.x[n] + TILE_W / 2) * k + view.x;
    const py = (r.layout.nodes.y[n] + TILE_H / 2) * k + view.y;
    const hit = hitScene({ scene: r.scene, layout: r.layout, geo: r.geo }, view, px, py);
    expect(hit).toEqual({ kind: "node", node: host });
    const selection = new NodeSelection(r.index.hosts.length);
    const ctl = new SceneController(
      { scene: r.scene, layout: r.layout, geo: r.geo },
      r.index,
      selection,
      {
        invalidate: () => undefined,
        gesture: () => undefined,
        select: () => undefined,
        hover: () => undefined,
        openNode: () => undefined,
      },
      () => true,
    );
    ctl.setSize(1440, 900);
    ctl.view = view;
    ctl.pointerDown({ x: px, y: py, id: 1, button: 0, shift: false, alt: false, ctrl: false });
    ctl.pointerUp({ x: px, y: py, id: 1, button: 0, shift: false, alt: false, ctrl: false });
    expect(selection.has(host)).toBe(true);
  });

  it("marks forecast and planned leaf blocks when zoomed out past the tiles", () => {
    const overlay = overlayOf({
      leafForecast: new Uint8Array(r.index.groups.length),
      leafExpected: new Uint8Array(r.index.groups.length),
    });
    const group = r.scene.leaves[r.scene.nodes.leaf[n]].group;
    overlay.leafForecast![group] = 1;
    overlay.leafExpected![group] = 1;
    const c = countingCtx();
    const view = r.viewAt(2, r.layout.nodes.x[n], r.layout.nodes.y[n]);
    drawScene(c.ctx, r.draw({ overlay }), view, 1440, 900, 1);
    expect(c.calls.setLineDash ?? 0).toBeGreaterThan(0);
    expect(c.calls.stroke ?? 0).toBeGreaterThan(0);
  });
});

describe("traffic load on the scene map", () => {
  const r = rigOf("physical7k");
  const cableCount = r.oldLayout.cables.length;

  function loadOf(value = 0, dashed = 1): CableLoad {
    return {
      value: new Float32Array(cableCount).fill(value),
      dashed: new Uint8Array(cableCount).fill(dashed),
    };
  }

  it("maps the old layout's cable load to the scene's cables, pairs, ribbons and node wires", () => {
    const load = loadOf(0.5, 0);
    const withNodes: CableLoad = {
      ...load,
      node: new Float32Array(r.index.hosts.length),
      nodeKnown: new Uint8Array(r.index.hosts.length).fill(1),
    };
    const at = r.oldLayout.cables.findIndex((c) => c.kind === "uplink");
    expect(at).toBeGreaterThanOrEqual(0);
    load.value[at] = 1;
    withNodes.value[at] = 1;
    const sceneNode = 100;
    const host = r.scene.nodes.host[sceneNode];
    withNodes.node![host] = 0.75;
    const traffic = buildSceneTraffic(r.scene, r.oldLayout, withNodes);
    const mapped = Array.from(traffic.oldCableOfCable).filter((i) => i >= 0);
    expect(mapped.length).toBeGreaterThan(0);
    const on = Array.from(traffic.oldCableOfCable).findIndex((i) => i === at);
    expect(on).toBeGreaterThanOrEqual(0);
    expect(traffic.cableValue[on]).toBe(1);
    expect(traffic.cableDashed[on]).toBe(0);
    expect(traffic.pairValue[r.scene.cables.pair[on]]).toBe(1);
    expect(traffic.oldCableOfPair[r.scene.cables.pair[on]]).toBe(at);
    expect(Array.from(traffic.ribbonDashed).some((d) => d === 0)).toBe(true);
    expect(traffic.nodeValue![sceneNode]).toBe(0.75);
    expect(traffic.nodeKnown![sceneNode]).toBe(1);
    // A scene target resolves to the old cable so the page's traffic row text can name it.
    expect(
      sceneOldCableIndex(r.scene, r.oldLayout, {
        kind: "pair",
        pair: r.scene.cables.pair[on],
        cable: on,
      }),
    ).toBe(at);
  });

  it("draws thicker, brighter cables for load and dashes the cables with no data", () => {
    // Centre on a leaf-spine cable so the level C cable pass draws it.
    const ci = Array.from(r.scene.cables.kind).findIndex((kind) => kind === 0);
    const c0 = r.layout.cables;
    const k = 22 / TILE_W;
    const mx = (c0.x1[ci] + c0.x2[ci]) / 2;
    const my = (c0.y1[ci] + c0.y2[ci]) / 2;
    const view = { k, x: 720 - mx * k, y: 450 - my * k };
    const zero = loadOf(0, 0);
    const hot = loadOf(0, 0);
    // Make every scene cable loaded at 1 and compare the thickest stroke with the all-zero load.
    for (let i = 0; i < hot.value.length; i++) hot.value[i] = 1;
    const widthsOf = (load: CableLoad): number[] => {
      const widths: number[] = [];
      const c = countingCtx();
      const ctx = new Proxy(c.ctx, {
        set(target, prop, value) {
          if (prop === "lineWidth") widths.push(Number(value));
          return Reflect.set(target, prop, value);
        },
      });
      const traffic = buildSceneTraffic(r.scene, r.oldLayout, load);
      drawScene(ctx, r.draw({ traffic }), view, 1440, 900, 1);
      return widths;
    };
    const cold = widthsOf(zero).filter((w) => w < 2.5);
    const loaded = widthsOf(hot).filter((w) => w < 2.5);
    expect(Math.max(...loaded)).toBeGreaterThan(Math.max(...cold));
    // No data anywhere: the cables are dashed.
    const none = loadOf(0, 1);
    const c = countingCtx();
    drawScene(
      c.ctx,
      r.draw({ traffic: buildSceneTraffic(r.scene, r.oldLayout, none) }),
      view,
      1440,
      900,
      1,
    );
    expect(c.calls.setLineDash ?? 0).toBeGreaterThan(0);
  });
});

describe("small clusters fit cleanly", () => {
  const cases: Array<[string, () => ReturnType<typeof fixtureFabric>]> = [
    ["lab4", () => fixtureFabric("lab4")],
    ["dept16", () => dept16()],
    ["dept64", () => dept64()],
  ];
  for (const [name, make] of cases) {
    it(`${name}: all nodes stay inside the stage at Fit, with no empty core band`, () => {
      const fabric = make();
      const index = buildIndex(fabric);
      const scene = buildScene(fabric, index);
      const layout = layoutTiers(scene);
      const geo = buildGeo(scene, layout, index);
      const selection = new NodeSelection(index.hosts.length);
      const ctl = new SceneController(
        { scene, layout, geo },
        index,
        selection,
        {
          invalidate: () => undefined,
          gesture: () => undefined,
          select: () => undefined,
          hover: () => undefined,
          openNode: () => undefined,
        },
        () => true,
      );
      ctl.setSize(1440, 900);
      ctl.fit(false);
      if (name === "lab4") expect(ctl.view.k * TILE_W).toBeLessThanOrEqual(FIT_TILE_PX + 0.01);
      for (let n = 0; n < scene.nodes.n; n++) {
        const x = (layout.nodes.x[n] + TILE_W / 2) * ctl.view.k + ctl.view.x;
        const y = (layout.nodes.y[n] + TILE_H / 2) * ctl.view.k + ctl.view.y;
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(1440);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(900);
      }
      if (name === "lab4" || name === "dept16") expect(layout.coreBoxes).toEqual([]);
      if (name !== "dept64") expect(layout.frames).toEqual([]);
    });
  }
});
