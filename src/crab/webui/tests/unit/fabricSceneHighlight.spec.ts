/**
 * A hover that changes the lit path must not draw the whole map again: the picture is kept, and only
 * the highlight (a veil over the picture and the lit path on top of it) is drawn. The full crisp
 * picture is drawn again after a pan or a zoom settles.
 */
import { fakeClock } from "./fakeClock";
import { describe, expect, it } from "vitest";
import { DEFAULT_COLORS } from "@/lib/fabricDrawColors";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { FrameScheduler, type Timers } from "@/lib/fabricSceneCache";
import { SceneController, type SceneListener } from "@/lib/fabricSceneController";
import { focusOfTarget } from "@/lib/fabricSceneFocus";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { drawHighlight, drawScene, type SceneDrawInput } from "@/lib/fabricSceneRender";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { NodeSelection } from "@/lib/selection";
import { countingCtx } from "./sceneCtx";
import { fixtureFabric } from "./sceneHelpers";

function fakeTimers() {
  const pending: Array<() => void> = [];
  const timers: Timers = {
    now: () => 0,
    set: (fn) => {
      pending.push(fn);
      return pending.length;
    },
    clear: () => undefined,
  };
  return { timers, run: () => pending.splice(0).forEach((f) => f()) };
}

describe("the frame scheduler and the highlight", () => {
  it("a changed highlight alone asks for the highlight, not for the crisp picture", () => {
    const t = fakeTimers();
    const s = new FrameScheduler(() => undefined, t.timers);
    expect(s.next(false, false)).toBe("crisp");
    expect(s.next(false, false)).toBe("idle");
    s.highlight();
    expect(s.next(false, false)).toBe("highlight");
    expect(s.next(false, false)).toBe("idle");
  });

  it("anything else that changed still draws the crisp picture, with the highlight in it", () => {
    const t = fakeTimers();
    const s = new FrameScheduler(() => undefined, t.timers);
    s.next(false, false);
    s.highlight();
    s.invalidate();
    expect(s.next(false, false)).toBe("crisp");
    expect(s.next(false, false)).toBe("idle");
  });

  it("while the camera moves the bitmap stays; the crisp picture comes when it settles", () => {
    const t = fakeTimers();
    const s = new FrameScheduler(() => undefined, t.timers);
    s.next(false, false);
    s.gesture();
    s.highlight();
    expect(s.next(true, true)).toBe("blit");
    t.run();
    expect(s.next(true, true)).toBe("crisp");
    expect(s.next(true, true)).toBe("idle");
  });
});

function rigOf() {
  const fabric = fixtureFabric("physical7k");
  const index = buildFabricIndex(fabric);
  const bundle = buildSceneBundle(layoutInputOf(fabric, index)) as SceneBundle;
  return { fabric, index, bundle };
}

describe("drawing only the highlight", () => {
  const { index, bundle } = rigOf();
  const { scene, layout, geo } = bundle;
  const n = 100;
  const k = 60 / TILE_W;
  const view = {
    k,
    x: 720 - (layout.nodes.x[n] + TILE_W / 2) * k,
    y: 450 - (layout.nodes.y[n] + TILE_H / 2) * k,
  };
  const lit = focusOfTarget(scene, geo, index, { kind: "node", node: scene.nodes.host[n] });
  const base = (): SceneDrawInput => ({
    scene,
    layout,
    geo,
    colors: DEFAULT_COLORS,
    states: null,
    selection: null,
    lit: null,
    litColor: "#ff0",
  });

  it("draws a small part of the work of the whole picture, and no text", () => {
    const full = countingCtx();
    drawScene(full.ctx, base(), view, 1440, 900, 1);
    const part = countingCtx();
    drawHighlight(part.ctx, { ...base(), lit }, view, 1440, 900, 1);
    expect(part.calls.beginPath).toBeGreaterThan(0);
    expect(part.calls.stroke + part.calls.fill).toBeGreaterThan(0);
    expect(part.calls.beginPath).toBeLessThan(full.calls.beginPath * 0.4);
    expect(part.texts).toEqual([]);
  });

  it("draws nothing without a lit path", () => {
    const part = countingCtx();
    drawHighlight(part.ctx, base(), view, 1440, 900, 1);
    expect(part.calls.beginPath ?? 0).toBe(0);
    expect(part.calls.fillRect ?? 0).toBe(0);
  });

  it("punches the lit node tile out of the dimming veil so the hovered node stays bright", () => {
    const part = countingCtx();
    drawHighlight(part.ctx, { ...base(), lit }, view, 1440, 900, 1);
    expect(part.fills.some((args) => args[0] === "evenodd")).toBe(true);
    const n = 100;
    const hole = [
      layout.nodes.x[n] * k + view.x,
      layout.nodes.y[n] * k + view.y,
      TILE_W * k,
      TILE_H * k,
    ];
    expect(part.rects.some((r) => r.every((v, i) => Math.abs(v - hole[i]) < 1e-6))).toBe(true);
  });

  it("also punches highlighted job tiles out of the veil, and draws nothing without either", () => {
    const jobLit = new Uint8Array(scene.nodes.n);
    jobLit[100] = 1;
    const c = countingCtx();
    drawHighlight(c.ctx, { ...base(), jobLit }, view, 1440, 900, 1);
    expect(c.fills.some((args) => args[0] === "evenodd")).toBe(true);
    const empty = countingCtx();
    drawHighlight(empty.ctx, base(), view, 1440, 900, 1);
    expect(empty.calls.fillRect ?? 0).toBe(0);
    expect(empty.calls.fill ?? 0).toBe(0);
  });

  it("the whole picture drawn with no lit path is the picture the highlight goes over", () => {
    const a = countingCtx();
    const b = countingCtx();
    drawScene(a.ctx, base(), view, 1440, 900, 1);
    drawScene(b.ctx, { ...base(), lit: null }, view, 1440, 900, 1);
    expect(a.calls).toEqual(b.calls);
  });
});

describe("the controller asks for the highlight on a hover", () => {
  it("a hover change is a highlight, not an invalidate; a pan is a gesture", () => {
    const clock = fakeClock();
    const { index, bundle } = rigOf();
    const calls = { invalidate: 0, highlight: 0, gesture: 0 };
    const listener: SceneListener = {
      invalidate: () => (calls.invalidate += 1),
      highlight: () => (calls.highlight += 1),
      gesture: () => (calls.gesture += 1),
      select: () => undefined,
      hover: () => undefined,
      openNode: () => undefined,
    };
    const ctl = new SceneController(
      { scene: bundle.scene, layout: bundle.layout, geo: bundle.geo },
      index,
      new NodeSelection(index.hosts.length),
      listener,
      () => true,
      clock,
    );
    ctl.setSize(1440, 900);
    const { layout } = bundle;
    const n = 100;
    const k = 60 / TILE_W;
    ctl.view = {
      k,
      x: 720 - (layout.nodes.x[n] + TILE_W / 2) * k,
      y: 450 - (layout.nodes.y[n] + TILE_H / 2) * k,
    };
    const before = { ...calls };
    ctl.pointerMove({ x: 720, y: 450, id: 1, button: 0, shift: false, alt: false, ctrl: false });
    ctl.flushPointer();
    clock.advance(200);
    expect(ctl.hover?.kind).toBe("node");
    expect(calls.highlight).toBe(before.highlight + 1);
    expect(calls.invalidate).toBe(before.invalidate);
    ctl.pointerLeave();
    clock.advance(200);
    expect(calls.highlight).toBe(before.highlight + 2);
    expect(calls.invalidate).toBe(before.invalidate);
  });

  it("a listener with no highlight method gets an invalidate, as before", () => {
    const clock = fakeClock();
    const { index, bundle } = rigOf();
    let invalidated = 0;
    const listener: SceneListener = {
      invalidate: () => (invalidated += 1),
      gesture: () => undefined,
      select: () => undefined,
      hover: () => undefined,
      openNode: () => undefined,
    };
    const ctl = new SceneController(
      { scene: bundle.scene, layout: bundle.layout, geo: bundle.geo },
      index,
      null,
      listener,
      () => true,
      clock,
    );
    ctl.setSize(1440, 900);
    const before = invalidated;
    const { layout } = bundle;
    const k = 60 / TILE_W;
    ctl.view = {
      k,
      x: 720 - (layout.nodes.x[100] + TILE_W / 2) * k,
      y: 450 - (layout.nodes.y[100] + TILE_H / 2) * k,
    };
    ctl.pointerMove({ x: 720, y: 450, id: 1, button: 0, shift: false, alt: false, ctrl: false });
    ctl.flushPointer();
    clock.advance(200);
    expect(invalidated).toBeGreaterThan(before);
  });
});
