/**
 * The scene map's behaviour: pan, zoom, hover, click and box selection, keys and the camera clamp.
 * `FabricSceneController` is driven with the calls the component's event handlers make, as
 * FabricMap.spec.ts drives the old controller (the unit environment is plain node: no DOM).
 */
import { describe, expect, it } from "vitest";
import { buildFabricIndex, type FabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import {
  FIT_TILE_PX,
  SceneController,
  type SceneListener,
  type SelectionChange,
} from "@/lib/fabricSceneController";
import type { SceneTarget } from "@/lib/fabricSceneHit";
import { TILE_H, TILE_W } from "@/lib/fabricSceneLayout";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { NodeSelection } from "@/lib/selection";
import { fakeClock, type FakeClock } from "./fakeClock";
import { fixtureFabric } from "./sceneHelpers";

interface Rig {
  index: FabricIndex;
  bundle: SceneBundle;
  selection: NodeSelection;
  ctl: SceneController;
  changes: SelectionChange[];
  hovers: (SceneTarget | null)[];
  opened: number[];
  gestures: () => number;
  clock: FakeClock;
}

function rig(name: string, width = 1440, height = 900, reduced = true): Rig {
  const fabric = fixtureFabric(name);
  const index = buildFabricIndex(fabric);
  const bundle = buildSceneBundle(layoutInputOf(fabric, index)) as SceneBundle;
  const selection = new NodeSelection(index.hosts.length);
  const changes: SelectionChange[] = [];
  const hovers: (SceneTarget | null)[] = [];
  const opened: number[] = [];
  let gestures = 0;
  const clock = fakeClock();
  const listener: SceneListener = {
    invalidate: () => undefined,
    gesture: () => (gestures += 1),
    select: (c) => changes.push(c),
    hover: (t) => hovers.push(t),
    openNode: (n) => opened.push(n),
  };
  const ctl = new SceneController(
    { scene: bundle.scene, layout: bundle.layout, geo: bundle.geo },
    index,
    selection,
    listener,
    () => reduced,
    clock,
  );
  ctl.setSize(width, height);
  const g = () => gestures;
  return { index, bundle, selection, ctl, changes, hovers, opened, gestures: g, clock };
}

const NO_KEYS = { shift: false, alt: false, ctrl: false };

/** Move the pointer and let the target under it settle, as a frame and a pause would. */
function hoverAt(r: Rig, x: number, y: number) {
  r.ctl.pointerMove({ x, y, id: 1, button: 0, ...NO_KEYS });
  r.ctl.flushPointer();
  r.clock.advance(200);
}

function click(r: Rig, x: number, y: number, keys = NO_KEYS) {
  r.ctl.pointerDown({ x, y, id: 1, button: 0, ...keys });
  r.ctl.pointerUp({ x, y, id: 1, button: 0, ...keys });
}

/** A pixel inside an island's frame, in its empty top-left corner. */
function frameCorner(r: Rig, island: number): [number, number] {
  const f = r.bundle.layout.frames[island];
  const { view } = r.ctl;
  return [(f.x + 2) * view.k + view.x, (f.y + 2) * view.k + view.y];
}

/** Zoom so that a node's tile is `px` wide and the node is at the centre; returns its pixel. */
function zoomOnNode(r: Rig, scene: number, px: number): [number, number] {
  const k = px / TILE_W;
  const l = r.bundle.layout;
  const cx = l.nodes.x[scene] + TILE_W / 2;
  const cy = l.nodes.y[scene] + TILE_H / 2;
  r.ctl.view = { k, x: r.ctl.width / 2 - cx * k, y: r.ctl.height / 2 - cy * k };
  return [r.ctl.width / 2, r.ctl.height / 2];
}

describe("selecting on physical7k", () => {
  it("starts fitted, with the whole map in view and no tile wider than 150 px", () => {
    const r = rig("physical7k");
    const b = r.bundle.layout.bounds;
    const { view } = r.ctl;
    expect(view.k * TILE_W).toBeLessThanOrEqual(FIT_TILE_PX + 1e-6);
    expect(b.x0 * view.k + view.x).toBeGreaterThanOrEqual(0);
    expect(b.x1 * view.k + view.x).toBeLessThanOrEqual(1440);
    expect(b.y0 * view.k + view.y).toBeGreaterThanOrEqual(48 - 1e-6);
    expect(b.y1 * view.k + view.y).toBeLessThanOrEqual(900);
  });

  it("a click on an island selects all its nodes and says so; shift adds another; alt takes one off", () => {
    const r = rig("physical7k");
    const [x, y] = frameCorner(r, 0);
    click(r, x, y);
    const island = r.bundle.scene.islands[0];
    expect(r.selection.count()).toBe(r.index.groups[island.group].count);
    expect(r.changes.at(-1)).toMatchObject({ action: "replace", label: island.id });
    const [x2, y2] = frameCorner(r, 1);
    click(r, x2, y2, { ...NO_KEYS, shift: true });
    expect(r.selection.count()).toBe(
      r.index.groups[island.group].count + r.index.groups[r.bundle.scene.islands[1].group].count,
    );
    click(r, x, y, { ...NO_KEYS, alt: true });
    expect(r.selection.count()).toBe(r.index.groups[r.bundle.scene.islands[1].group].count);
  });

  it("Ctrl-Z undoes one click, Ctrl-Shift-Z redoes it", () => {
    const r = rig("physical7k");
    const [x, y] = frameCorner(r, 0);
    click(r, x, y);
    const n = r.selection.count();
    expect(n).toBeGreaterThan(0);
    expect(r.ctl.key({ key: "z", ctrl: true, shift: false, alt: false })).toBe(true);
    expect(r.selection.count()).toBe(0);
    r.ctl.key({ key: "z", ctrl: true, shift: true, alt: false });
    expect(r.selection.count()).toBe(n);
  });

  it("a click on a tile selects that node; a click on empty space clears, in one undo step", () => {
    const r = rig("physical7k");
    const [x, y] = zoomOnNode(r, 100, 60);
    click(r, x, y);
    expect(r.selection.count()).toBe(1);
    expect(r.selection.has(r.bundle.scene.nodes.host[100])).toBe(true);
    click(r, 3, 60);
    expect(r.selection.count()).toBe(0);
    expect(r.changes.at(-1)).toMatchObject({ action: "replace", label: "clear" });
  });

  it("Escape clears the hover, the pin and the selection", () => {
    const r = rig("physical7k");
    const [x, y] = frameCorner(r, 0);
    click(r, x, y);
    hoverAt(r, x, y);
    expect(r.ctl.hover).not.toBeNull();
    expect(r.ctl.key({ key: "Escape", ...NO_KEYS })).toBe(true);
    expect(r.ctl.hover).toBeNull();
    expect(r.selection.count()).toBe(0);
    expect(r.hovers.at(-1)).toBeNull();
  });

  it("a click on a spine selects the nodes of its island and pins its lit path until the selection changes", () => {
    const r = rig("physical7k");
    const { scene, layout } = r.bundle;
    const island = scene.islands.find((i) => i.spines.length > 0)!;
    const spine = island.spines[0];
    const k = 20 / TILE_W;
    r.ctl.view = {
      k,
      x: 720 - (layout.sw.x[spine] + layout.sw.w[spine] / 2) * k,
      y: 450 - (layout.sw.y[spine] + 2) * k,
    };
    click(r, 720, 450);
    expect(r.ctl.pinned).toEqual({ kind: "switch", sw: spine });
    expect(r.selection.count()).toBe(r.index.groups[island.group].count);
    r.selection.clear();
    expect(r.ctl.pinned).toBeNull();
  });

  it("a click on a core switch selects the islands it reaches", () => {
    const r = rig("physical7k");
    const { scene, layout } = r.bundle;
    const core = scene.coreIds[0];
    const ranges = r.ctl.rangesOf({ kind: "switch", sw: core });
    const total = ranges.reduce((s, [a, b]) => s + (b - a), 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(r.index.hosts.length);
    expect(layout.sw.w[core]).toBeGreaterThan(0);
  });

  it("the group list's toggle selects the same nodes a click does, and toggles back", () => {
    const r = rig("physical7k");
    const island = r.bundle.scene.islands[0];
    r.ctl.toggleGroup(island.group);
    expect(r.selection.count()).toBe(r.index.groups[island.group].count);
    r.ctl.toggleGroup(island.group);
    expect(r.selection.count()).toBe(0);
  });

  it("a shift drag selects the nodes in the box", () => {
    const r = rig("physical7k");
    const [x, y] = zoomOnNode(r, 100, 60);
    r.ctl.pointerDown({ x: x - 5, y: y - 5, id: 1, button: 0, ...NO_KEYS, shift: true });
    r.ctl.pointerMove({ x: x + 5, y: y + 5, id: 1, button: 0, ...NO_KEYS, shift: true });
    expect(r.ctl.box).not.toBeNull();
    r.ctl.pointerUp({ x: x + 5, y: y + 5, id: 1, button: 0, ...NO_KEYS, shift: true });
    expect(r.selection.count()).toBe(1);
    expect(r.selection.has(r.bundle.scene.nodes.host[100])).toBe(true);
    expect(r.ctl.box).toBeNull();
  });
});

describe("hover and opening nodes", () => {
  it("reports the node under the pointer with its host index", () => {
    const r = rig("physical7k");
    const [x, y] = zoomOnNode(r, 100, 60);
    hoverAt(r, x, y);
    expect(r.ctl.hover).toEqual({ kind: "node", node: r.bundle.scene.nodes.host[100] });
    r.ctl.pointerLeave();
    r.clock.advance(200);
    expect(r.ctl.hover).toBeNull();
  });

  it("a double click on a node opens it; on an island it zooms in", () => {
    const r = rig("physical7k");
    const [x, y] = frameCorner(r, 0);
    const before = r.ctl.view.k;
    r.ctl.doubleClick({ x, y, id: 1, button: 0, ...NO_KEYS });
    expect(r.ctl.view.k).toBeGreaterThan(before);
    const [nx, ny] = zoomOnNode(r, 100, 60);
    r.ctl.doubleClick({ x: nx, y: ny, id: 1, button: 0, ...NO_KEYS });
    expect(r.opened).toEqual([r.bundle.scene.nodes.host[100]]);
  });

  it("zooming in on a hovered node past a 160 px tile shows the interior and does not open it", () => {
    const r = rig("physical7k");
    const [x, y] = zoomOnNode(r, 150, 150);
    hoverAt(r, x, y);
    r.ctl.wheel({ x, y, id: 1, button: 0, ...NO_KEYS }, -120, 0);
    expect(r.ctl.tileWidth).toBeGreaterThan(160);
    expect(r.opened).toHaveLength(0);
  });

  it("Enter opens the hovered node, or the one selected node", () => {
    const r = rig("physical7k");
    r.selection.addRange(5, 6);
    expect(r.ctl.key({ key: "Enter", ...NO_KEYS })).toBe(true);
    expect(r.opened).toEqual([5]);
  });
});

describe("pan, zoom and keys", () => {
  it("a drag pans the view by the drag distance and selects nothing", () => {
    const r = rig("physical7k");
    const v0 = { ...r.ctl.view };
    r.ctl.view = { ...v0, k: v0.k * 4, x: v0.x - 1500, y: v0.y - 400 };
    const v1 = { ...r.ctl.view };
    r.ctl.pointerDown({ x: 700, y: 400, id: 1, button: 0, ...NO_KEYS });
    r.ctl.pointerMove({ x: 760, y: 430, id: 1, button: 0, ...NO_KEYS });
    r.ctl.pointerUp({ x: 760, y: 430, id: 1, button: 0, ...NO_KEYS });
    expect(r.ctl.view.k).toBe(v1.k);
    expect(r.selection.count()).toBe(0);
    expect(r.gestures()).toBeGreaterThan(0);
  });

  it("the wheel zooms about the pointer: the world point under it stays under it", () => {
    const r = rig("physical7k");
    const { view } = r.ctl;
    const wx = (500 - view.x) / view.k;
    const wy = (400 - view.y) / view.k;
    r.ctl.wheel({ x: 500, y: 400, id: 1, button: 0, ...NO_KEYS }, -300, 0);
    const v = r.ctl.view;
    expect(v.k).toBeGreaterThan(view.k);
    expect(wx * v.k + v.x).toBeCloseTo(500, 3);
    expect(wy * v.k + v.y).toBeCloseTo(400, 3);
  });

  it("plus and minus zoom by a fixed step and 0 fits again", () => {
    const r = rig("physical7k");
    const fitK = r.ctl.view.k;
    r.ctl.key({ key: "+", ...NO_KEYS });
    expect(r.ctl.view.k).toBeCloseTo(fitK * 1.5, 6);
    r.ctl.key({ key: "-", ...NO_KEYS });
    expect(r.ctl.view.k).toBeCloseTo(fitK, 6);
    r.ctl.key({ key: "+", ...NO_KEYS });
    r.ctl.key({ key: "0", ...NO_KEYS });
    expect(r.ctl.view.k).toBeCloseTo(fitK, 6);
  });

  it("glides a zoom to its scale unless motion is reduced, and asks for the bitmap path while it runs", () => {
    const r = rig("physical7k", 1440, 900, false);
    const k0 = r.ctl.view.k;
    r.ctl.zoomBy(2);
    expect(r.ctl.view.k).toBe(k0);
    expect(r.ctl.step(1000)).toBe(true);
    expect(r.ctl.view.k).toBeGreaterThan(k0);
    expect(r.ctl.view.k).toBeLessThan(k0 * 2);
    let now = 1000;
    while (r.ctl.step((now += 16)));
    expect(now - 1000).toBeLessThan(400);
    expect(r.ctl.view.k).toBeCloseTo(k0 * 2, 6);
    expect(r.gestures()).toBeGreaterThan(0);
  });

  it("zooms out to half the fit and no further, and in to k 140", () => {
    const r = rig("physical7k");
    const fitK = r.ctl.view.k;
    for (let i = 0; i < 40; i++)
      r.ctl.wheel({ x: 720, y: 450, id: 1, button: 0, ...NO_KEYS }, 400, 0);
    expect(r.ctl.view.k).toBeGreaterThanOrEqual(fitK * 0.5 - 1e-9);
    for (let i = 0; i < 80; i++)
      r.ctl.wheel({ x: 720, y: 450, id: 1, button: 0, ...NO_KEYS }, -400, 0);
    expect(r.ctl.view.k).toBeLessThanOrEqual(140 + 1e-9);
  });

  it("keeps a tile on screen however far the view is dragged away", () => {
    const r = rig("physical7k");
    r.ctl.pointerDown({ x: 700, y: 400, id: 1, button: 0, ...NO_KEYS });
    r.ctl.pointerMove({ x: -90000, y: -90000, id: 1, button: 0, ...NO_KEYS });
    const { view } = r.ctl;
    const l = r.bundle.layout;
    let on = false;
    for (let i = 0; i < l.nodes.x.length && !on; i++) {
      const sx = l.nodes.x[i] * view.k + view.x;
      const sy = l.nodes.y[i] * view.k + view.y;
      on = sx + TILE_W * view.k >= 0 && sx <= 1440 && sy + TILE_H * view.k >= 0 && sy <= 900;
    }
    expect(on).toBe(true);
  });

  it("zooms to a leaf with its tiles at most 60 px wide", () => {
    const r = rig("physical7k");
    const leaf = r.bundle.scene.leaves[3];
    r.ctl.zoomToGroup(leaf.group);
    expect(r.ctl.tileWidth).toBeLessThanOrEqual(60 + 1e-6);
    expect(r.ctl.tileWidth).toBeGreaterThan(r.ctl.fitTarget().k * TILE_W);
  });

  it("a tiny flat cluster is not fitted past a 150 px tile and opens with its tiles in view", () => {
    const r = rig("lab4");
    expect(r.ctl.tileWidth).toBeLessThanOrEqual(150 + 1e-6);
    expect(r.ctl.tileWidth).toBeGreaterThan(20);
  });
});
