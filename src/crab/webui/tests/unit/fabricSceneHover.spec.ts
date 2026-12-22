/**
 * The calm pointer on the map itself: a tremble between crossing links changes nothing, gestures
 * change nothing, and far out the pointer picks no single wire. Plus where the card goes.
 */
import { describe, expect, it } from "vitest";
import { placeCard } from "@/lib/fabricCardPlace";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { REST_MS, SceneController } from "@/lib/fabricSceneController";
import { hitScene, type SceneTarget } from "@/lib/fabricSceneHit";
import { TILE_W } from "@/lib/fabricSceneLayout";
import { T_B, T_C } from "@/lib/fabricSceneLod";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { NodeSelection } from "@/lib/selection";
import { fakeClock } from "./fakeClock";
import { fixtureFabric } from "./sceneHelpers";

const NO_KEYS = { id: 1, button: 0, shift: false, alt: false, ctrl: false };

function rig() {
  const fabric = fixtureFabric("physical7k");
  const index = buildFabricIndex(fabric);
  const bundle = buildSceneBundle(layoutInputOf(fabric, index)) as SceneBundle;
  const clock = fakeClock();
  const hovers: (SceneTarget | null)[] = [];
  const ctl = new SceneController(
    { scene: bundle.scene, layout: bundle.layout, geo: bundle.geo },
    index,
    new NodeSelection(index.hosts.length),
    {
      invalidate: () => undefined,
      gesture: () => undefined,
      select: () => undefined,
      hover: (t) => hovers.push(t),
      openNode: () => undefined,
    },
    () => true,
    clock,
  );
  ctl.setSize(1440, 900);
  const move = (x: number, y: number, ms = 16) => {
    ctl.pointerMove({ x, y, ...NO_KEYS });
    ctl.flushPointer();
    clock.advance(ms);
  };
  return { ctl, bundle, clock, hovers, move, at: { rig: ctl.rig } };
}

/** Zoom to single cables and find two that cross: the pixel where they are nearest. */
function crossing(r: ReturnType<typeof rig>) {
  const k = 20 / TILE_W;
  const c = r.bundle.layout.cables;
  const mid = (i: number) => [(c.x1[i] + c.x2[i]) / 2, (c.y1[i] + c.y2[i]) / 2];
  for (let i = 0; i < c.x1.length; i++) {
    const [x, y] = mid(i);
    r.ctl.view = { k, x: 720 - x * k, y: 450 - y * k };
    const hit = (dx: number) => hitScene(r.at.rig, r.ctl.view, 720 + dx, 450);
    const a = hit(-4);
    const b = hit(4);
    if (a?.kind === "pair" && b?.kind === "pair" && a.cable !== b.cable) return;
  }
  throw new Error("no two cables near each other");
}

describe("the calm pointer", () => {
  it("a jitter of 2 px between two crossing links changes nothing", () => {
    const r = rig();
    crossing(r);
    r.move(719, 450, 300);
    const settled = r.ctl.hover;
    expect(settled?.kind).toBe("pair");
    const before = r.hovers.length;
    for (let i = 0; i < 100; i++) r.move(i % 2 === 0 ? 719 : 721, 450);
    r.clock.advance(500);
    expect(r.hovers).toHaveLength(before);
    expect(r.ctl.hover).toEqual(settled);
  });

  it("changes nothing during a wheel zoom and works the hover out once after the rest", () => {
    const r = rig();
    r.move(720, 450, 300);
    const before = r.hovers.length;
    for (let i = 0; i < 20; i++) {
      r.ctl.wheel({ x: 720, y: 450, ...NO_KEYS }, -60, 0);
      r.ctl.flushPointer();
      r.clock.advance(REST_MS - 50);
    }
    expect(r.hovers).toHaveLength(before);
    r.clock.advance(1000);
    expect(r.hovers.length).toBeLessThanOrEqual(before + 1);
  });

  it("changes nothing during a drag", () => {
    const r = rig();
    r.ctl.view = { ...r.ctl.view, k: r.ctl.view.k * 4 };
    r.move(700, 400, 300);
    const before = r.hovers.length;
    r.ctl.pointerDown({ x: 700, y: 400, ...NO_KEYS });
    for (let i = 1; i < 30; i++) r.move(700 + i * 10, 400 + i * 4);
    r.clock.advance(1000);
    expect(r.hovers).toHaveLength(before);
    r.ctl.pointerUp({ x: 990, y: 516, ...NO_KEYS });
  });

  it("far out a hover picks no wire among thousands: the leaf or island instead", () => {
    const r = rig();
    expect(r.bundle.scene.pairs.n).toBeGreaterThan(500);
    for (const tw of [T_B * 0.7, (T_B + T_C) / 2]) {
      const k = tw / TILE_W;
      const view = { k, x: 0, y: 0 };
      const b = r.bundle.layout.bounds;
      let links = 0;
      for (let y = b.y0; y < b.y1; y += (b.y1 - b.y0) / 60) {
        for (let x = b.x0; x < b.x1; x += (b.x1 - b.x0) / 60) {
          const hit = hitScene(r.at.rig, view, x * k, y * k, tw, { hover: true });
          if (hit?.kind === "pair") links += 1;
        }
      }
      expect(links).toBe(0);
    }
  });
});

describe("where the card goes", () => {
  const stage = { w: 1000, h: 600 };
  const card = { w: 290, h: 200 };
  const overlaps = (p: { left: number; top: number }, b: (typeof boxes)[number]) =>
    p.left < b.x + b.w && p.left + card.w > b.x && p.top < b.y + b.h && p.top + card.h > b.y;
  const boxes = [
    { x: 100, y: 100, w: 30, h: 18 },
    { x: 970, y: 100, w: 30, h: 18 },
    { x: 100, y: 580, w: 30, h: 18 },
    { x: 970, y: 580, w: 30, h: 18 },
    { x: 0, y: 0, w: 30, h: 18 },
    { x: 500, y: 300, w: 0, h: 0 },
    { x: 20, y: 250, w: 960, h: 40 },
  ];

  it("is beside its target, never over it, inside the stage", () => {
    for (const box of boxes) {
      const p = placeCard(box, card, stage);
      expect(overlaps(p, box), JSON.stringify(box)).toBe(false);
      expect(p.left).toBeGreaterThanOrEqual(0);
      expect(p.top).toBeGreaterThanOrEqual(0);
      expect(p.left + card.w).toBeLessThanOrEqual(stage.w);
      expect(p.top + card.h).toBeLessThanOrEqual(stage.h);
    }
  });

  it("stays in the stage for a target that leaves no room", () => {
    const p = placeCard({ x: -50, y: -50, w: 2000, h: 2000 }, card, stage);
    expect(p.left + card.w).toBeLessThanOrEqual(stage.w);
    expect(p.top + card.h).toBeLessThanOrEqual(stage.h);
  });
});
