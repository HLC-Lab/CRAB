/**
 * Opening a node is a camera move: the view flies to the node's tile (log scale on the zoom, the
 * centre on 1/k, 300 to 500 ms), a wheel or a drag cancels it, reduced motion cuts, and Back flies to
 * where the camera was. Zooming in with the wheel never opens anything: the interior is just there.
 */
import { describe, expect, it } from "vitest";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { SceneController, type SceneListener } from "@/lib/fabricSceneController";
import {
  FLIGHT_MAX_MS,
  FLIGHT_MIN_MS,
  NODE_SHARE,
  flightMs,
  flightTarget,
  flightView,
} from "@/lib/fabricSceneFlight";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { NodeSelection } from "@/lib/selection";
import type { View } from "@/lib/fabricMapView";
import { fixtureFabric } from "./sceneHelpers";

const NO_KEYS = { shift: false, alt: false, ctrl: false };

describe("the flight maths", () => {
  const tile = { x: 100, y: 40, w: TILE_W, h: TILE_H };

  it("the target puts the tile in the middle of the stage at 70% of its height", () => {
    const v = flightTarget(tile, 1440, 900);
    expect(NODE_SHARE).toBe(0.7);
    expect(v.k * TILE_H).toBeCloseTo(630, 6);
    expect(v.x + (tile.x + TILE_W / 2) * v.k).toBeCloseTo(720, 6);
    expect(v.y + (tile.y + TILE_H / 2) * v.k).toBeCloseTo(450, 6);
  });

  it("a narrow stage limits the tile to the stage's width", () => {
    const v = flightTarget(tile, 600, 900);
    expect(v.k * TILE_W).toBeLessThanOrEqual(600 * 0.92 + 1e-6);
    expect(v.k * TILE_H).toBeLessThan(630);
  });

  it("starts at the first view, ends at the second, and the zoom grows geometrically", () => {
    const a: View = { k: 0.5, x: 10, y: 20 };
    const b: View = { k: 50, x: -3000, y: -900 };
    expect(flightView(a, b, 0, 1440, 900)).toEqual(a);
    expect(flightView(a, b, 1, 1440, 900)).toEqual(b);
    expect(flightView(a, b, 0.5, 1440, 900).k).toBeCloseTo(Math.sqrt(0.5 * 50), 9);
  });

  it("the world point at the stage centre moves in a straight line in 1/k", () => {
    const a: View = { k: 0.5, x: 10, y: 20 };
    const b: View = { k: 50, x: -3000, y: -900 };
    const centre = (v: View) => ({ x: (720 - v.x) / v.k, y: (450 - v.y) / v.k });
    const ca = centre(a);
    const cb = centre(b);
    for (const t of [0.1, 0.3, 0.5, 0.8]) {
      const v = flightView(a, b, t, 1440, 900);
      const s = (1 / a.k - 1 / v.k) / (1 / a.k - 1 / b.k);
      const c = centre(v);
      expect(c.x).toBeCloseTo(ca.x + (cb.x - ca.x) * s, 6);
      expect(c.y).toBeCloseTo(ca.y + (cb.y - ca.y) * s, 6);
    }
  });

  it("the target stays on screen all the way, with no overshoot", () => {
    const a: View = { k: 0.5, x: 10, y: 20 };
    const target = { x: 120, y: 45 };
    const b = flightTarget({ x: 112, y: 40, w: TILE_W, h: TILE_H }, 1440, 900);
    for (let t = 0; t <= 1; t += 0.05) {
      const v = flightView(a, b, t, 1440, 900);
      const sx = target.x * v.k + v.x;
      const sy = target.y * v.k + v.y;
      expect(sx).toBeGreaterThan(-200);
      expect(sx).toBeLessThan(1640);
      expect(sy).toBeGreaterThan(-200);
      expect(sy).toBeLessThan(1100);
    }
  });

  it("lasts between 300 and 500 ms, longer for a longer zoom", () => {
    const near = flightMs({ k: 40, x: 0, y: 0 }, { k: 63, x: 0, y: 0 });
    const far = flightMs({ k: 0.4, x: 0, y: 0 }, { k: 63, x: 0, y: 0 });
    expect(FLIGHT_MIN_MS).toBe(300);
    expect(FLIGHT_MAX_MS).toBe(500);
    expect(near).toBeGreaterThanOrEqual(300);
    expect(far).toBeLessThanOrEqual(500);
    expect(far).toBeGreaterThan(near);
  });
});

interface Rig {
  ctl: SceneController;
  bundle: SceneBundle;
  opened: number[];
  calls: { highlight: number; invalidate: number; gesture: number };
}

function rig(reduced: boolean, width = 1440, height = 900): Rig {
  const fabric = fixtureFabric("physical7k");
  const index = buildFabricIndex(fabric);
  const bundle = buildSceneBundle(layoutInputOf(fabric, index)) as SceneBundle;
  const opened: number[] = [];
  const calls = { highlight: 0, invalidate: 0, gesture: 0 };
  const listener: SceneListener = {
    invalidate: () => (calls.invalidate += 1),
    highlight: () => (calls.highlight += 1),
    gesture: () => (calls.gesture += 1),
    select: () => undefined,
    hover: () => undefined,
    openNode: (n) => opened.push(n),
  };
  const ctl = new SceneController(
    { scene: bundle.scene, layout: bundle.layout, geo: bundle.geo },
    index,
    new NodeSelection(index.hosts.length),
    listener,
    () => reduced,
  );
  ctl.setSize(width, height);
  return { ctl, bundle, opened, calls };
}

/** The first scene node of the GPU leaf kind, and its host index. */
function gpuNode(r: Rig): { n: number; host: number } {
  const kinds = r.bundle.scene.index.physical?.kinds ?? [];
  for (let n = 0; n < r.bundle.scene.nodes.n; n++) {
    const leaf = r.bundle.scene.leaves[r.bundle.scene.nodes.leaf[n]];
    if (kinds[leaf.kind]?.name === "GPU leaf") return { n, host: r.bundle.scene.nodes.host[n] };
  }
  throw new Error("no GPU node");
}

describe("flying to a node", () => {
  it("with reduced motion the camera cuts: the node's tile is 70% of the height at once", () => {
    const r = rig(true);
    const { n, host } = gpuNode(r);
    expect(r.ctl.flyToNode(host)).toBe(true);
    const l = r.bundle.layout;
    expect(r.ctl.flying).toBe(false);
    expect(r.ctl.view.k * TILE_H).toBeCloseTo(630, 4);
    expect((l.nodes.x[n] + TILE_W / 2) * r.ctl.view.k + r.ctl.view.x).toBeCloseTo(720, 4);
    expect((l.nodes.y[n] + TILE_H / 2) * r.ctl.view.k + r.ctl.view.y).toBeCloseTo(450, 4);
    expect(r.ctl.openedNode).toBe(host);
  });

  it("otherwise it flies: frames between the two views, ending on the target", () => {
    const r = rig(false);
    const { host } = gpuNode(r);
    const from = { ...r.ctl.view };
    expect(r.ctl.flyToNode(host)).toBe(true);
    expect(r.ctl.flying).toBe(true);
    expect(r.ctl.view).toEqual(from);
    r.ctl.step(1000);
    r.ctl.step(1000 + 150);
    expect(r.ctl.view.k).toBeGreaterThan(from.k);
    expect(r.ctl.view.k).toBeLessThan(63);
    r.ctl.step(1000 + 600);
    expect(r.ctl.flying).toBe(false);
    expect(r.ctl.view.k * TILE_H).toBeCloseTo(630, 4);
  });

  it("a wheel turn or a drag cancels the flight where it is", () => {
    for (const cancel of ["wheel", "drag"]) {
      const r = rig(false);
      const { host } = gpuNode(r);
      r.ctl.flyToNode(host);
      r.ctl.step(1000);
      r.ctl.step(1150);
      const mid = { ...r.ctl.view };
      if (cancel === "wheel") r.ctl.wheel({ x: 700, y: 400, id: 1, button: 0, ...NO_KEYS }, 0, 0);
      else r.ctl.pointerDown({ x: 700, y: 400, id: 1, button: 0, ...NO_KEYS });
      expect(r.ctl.flying).toBe(false);
      expect(r.ctl.step(1300)).toBe(false);
      expect(r.ctl.view.k).toBeCloseTo(mid.k, 9);
    }
  });

  it("Back flies to the camera the flight started from, and forgets it", () => {
    const r = rig(true);
    const { host } = gpuNode(r);
    const from = { ...r.ctl.view };
    r.ctl.flyToNode(host);
    expect(r.ctl.flyBack()).toBe(true);
    expect(r.ctl.view.k).toBeCloseTo(from.k, 9);
    expect(r.ctl.view.x).toBeCloseTo(from.x, 6);
    expect(r.ctl.view.y).toBeCloseTo(from.y, 6);
    expect(r.ctl.openedNode).toBeNull();
    expect(r.ctl.flyBack()).toBe(false);
  });

  it("flying to another node while one is open keeps the first camera as the one Back returns to", () => {
    const r = rig(true);
    const { host } = gpuNode(r);
    const from = { ...r.ctl.view };
    r.ctl.flyToNode(host);
    r.ctl.flyToNode(host + 1);
    r.ctl.flyBack();
    expect(r.ctl.view.k).toBeCloseTo(from.k, 9);
  });

  it("forgetting the flight leaves the camera where it is", () => {
    const r = rig(true);
    const { host } = gpuNode(r);
    r.ctl.flyToNode(host);
    const at = { ...r.ctl.view };
    r.ctl.forgetFlight();
    expect(r.ctl.view).toEqual(at);
    expect(r.ctl.openedNode).toBeNull();
    expect(r.ctl.flyBack()).toBe(false);
  });

  it("a stage that changes size while a node is open keeps the tile at 70%", () => {
    const r = rig(true, 1440, 900);
    const { host } = gpuNode(r);
    r.ctl.flyToNode(host);
    r.ctl.setSize(1060, 900);
    expect(r.ctl.view.k * TILE_H).toBeCloseTo(Math.min(630, (1060 * 0.92 * TILE_H) / TILE_W), 4);
  });
});

describe("the wheel never opens a node", () => {
  it("zooming in on a node past 160 px wide asks for nothing: the interior is just there", () => {
    const r = rig(true);
    const { n } = gpuNode(r);
    const l = r.bundle.layout;
    const k = 300 / TILE_W;
    r.ctl.view = {
      k,
      x: 720 - (l.nodes.x[n] + TILE_W / 2) * k,
      y: 450 - (l.nodes.y[n] + TILE_H / 2) * k,
    };
    r.ctl.pointerMove({ x: 720, y: 450, id: 1, button: 0, ...NO_KEYS });
    r.ctl.wheel({ x: 720, y: 450, id: 1, button: 0, ...NO_KEYS }, -120, 0);
    r.ctl.wheel({ x: 720, y: 450, id: 1, button: 0, ...NO_KEYS }, -120, 0);
    expect(r.opened).toEqual([]);
  });
});
