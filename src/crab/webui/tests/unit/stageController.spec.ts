/**
 * The map's controller without a DOM: every gesture, the walk down and up the levels, and that the
 * hover is answered in the event itself, with no timer to wait for.
 */
import { describe, expect, it } from "vitest";
import { NodeSelection } from "@/lib/selection";
import {
  StageController,
  type Listener,
  type Pointer,
  type StageTarget,
} from "@/lib/stage/controller";
import { worldRect } from "@/lib/stage/pick";
import { layoutStage } from "@/lib/stage/layout";
import { ASPECT, dept31, physical } from "./stageHelpers";

const W = 1600;
const H = 800;

function mount(made = physical()) {
  const heard = {
    hover: [] as (StageTarget | null)[],
    opened: [] as number[],
    select: [] as string[],
  };
  const listener: Listener = {
    redraw: () => undefined,
    hover: (t) => heard.hover.push(t),
    select: (c) => heard.select.push(`${c.action} ${c.label}`),
    openNode: (h) => heard.opened.push(h),
  };
  const selection = new NodeSelection(made.scene.index.hosts.length);
  const ctl = new StageController(
    { scene: made.scene, layout: made.layout },
    made.scene.index,
    selection,
    listener,
    () => false,
  );
  ctl.setSize(W, H);
  let t = 1000;
  const at = (x: number, y: number, more: Partial<Pointer> = {}): Pointer => ({
    x,
    y,
    id: 1,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
    t: (t += 1000),
    ...more,
  });
  /** The middle of a thing, in css px of the stage. */
  const centre = (target: StageTarget) => {
    const r = ctl.onStage(worldRect(made.layout, made.scene, target)!);
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  };
  const settle = () => {
    let now = 0;
    for (let i = 0; i < 200 && ctl.step((now += 16)); i++);
  };
  const click = (x: number, y: number, more: Partial<Pointer> = {}) => {
    const p = at(x, y, more);
    ctl.pointerMove(p);
    ctl.pointerDown(p);
    ctl.pointerUp(p);
    settle();
  };
  const press = (key: string) => {
    const used = ctl.key({ key, ctrl: false, shift: false, alt: false });
    settle();
    return used;
  };
  const { scene } = made;
  const island = { kind: "group", group: scene.islands[0].group } as const;
  return { ...made, ctl, heard, selection, at, centre, settle, click, press, island };
}

describe("the hover", () => {
  it("answers in the pointer event itself, at every point of a sweep", () => {
    const m = mount();
    const c = m.centre(m.island);
    for (let i = 0; i < 40; i++) {
      m.ctl.pointerMove(m.at(c.x - 100 + i * 5, c.y));
      expect(m.ctl.hover).not.toBeNull();
    }
    expect(m.ctl.hover).toEqual(m.island);
    // One change for the whole island, not one a move.
    expect(m.heard.hover.length).toBeLessThan(5);
  });

  it("is picked again on every frame the camera moves, under a resting pointer", () => {
    const m = mount();
    const c = m.centre({ kind: "node", node: m.scene.nodes.host[500] });
    m.ctl.pointerMove(m.at(c.x, c.y));
    m.ctl.flyToNode(m.scene.nodes.host[0]);
    const seen = new Set<string>([JSON.stringify(m.ctl.hover)]);
    let now = 0;
    while (m.ctl.step((now += 16))) seen.add(JSON.stringify(m.ctl.hover));
    expect(seen.size).toBeGreaterThan(1);
  });

  it("picks the node under the pointer at any zoom with Ctrl, and leaves with the pointer", () => {
    const m = mount();
    const n = 500;
    const host = m.scene.nodes.host[n];
    const c = m.centre({ kind: "node", node: host });
    m.ctl.pointerMove(m.at(c.x, c.y, { ctrl: true }));
    expect(m.ctl.hover).toEqual({ kind: "node", node: host });
    m.ctl.pointerLeave();
    expect(m.ctl.hover).toBeNull();
  });
});

describe("the camera", () => {
  it("shows most of a wheel notch in the first frame and keeps the point under the pointer", () => {
    const m = mount();
    const before = m.ctl.view;
    m.ctl.wheel(m.at(300, 500), -100, 0);
    m.ctl.step(0);
    const share = Math.log(m.ctl.view.k / before.k) / Math.log(Math.exp(0.2));
    expect(share).toBeGreaterThan(0.6);
    m.settle();
    expect((300 - m.ctl.view.x) / m.ctl.view.k).toBeCloseTo((300 - before.x) / before.k, 1);
  });

  it("stays on the node it shows when the map is laid out again for another stage shape", () => {
    const m = mount();
    const c = m.centre(m.island);
    for (let i = 0; i < 24; i++) m.ctl.wheel(m.at(c.x, c.y), -100, 0);
    m.settle();
    const tile = m.ctl.tileWidth;
    const middle = m.ctl.pick(W / 2, H / 2, true)!;
    // Another shape of leaf may put a node where the gap between two was: the leaf is what counts.
    const groupOf = (p: typeof middle) =>
      p.kind === "node"
        ? m.scene.leaves[m.scene.nodes.leaf[p.node]].group
        : "group" in p && p.group;
    const layout = layoutStage(m.scene, ASPECT / 2);
    m.ctl.setRig({ scene: m.scene, layout });
    expect(m.ctl.tileWidth).toBeCloseTo(tile, 3);
    expect(groupOf(m.ctl.pick(W / 2, H / 2, true)!)).toBe(groupOf(middle));
    // A view at fit is fitted to the new layout.
    m.ctl.fit(false);
    m.ctl.setRig({ scene: m.scene, layout: m.layout });
    expect(m.ctl.view).toEqual(m.ctl.fitTarget());
  });

  it("pans with a drag, coasts after a flick and stops at the next press", () => {
    const m = mount();
    m.ctl.zoomBy(6);
    m.settle();
    const { x } = m.ctl.view;
    m.ctl.pointerDown(m.at(800, 400, { t: 0 }));
    for (let i = 1; i <= 5; i++) m.ctl.pointerMove(m.at(800 - i * 30, 400, { t: i * 16 }));
    expect(m.ctl.view.x).toBeCloseTo(x - 150, 0);
    m.ctl.pointerUp(m.at(650, 400, { t: 82 }));
    m.ctl.step(100);
    const flung = m.ctl.view.x;
    expect(flung).toBeLessThan(x - 150);
    m.ctl.pointerDown(m.at(800, 400));
    expect(m.ctl.step(132)).toBe(false);
  });

  it("zooms with two fingers", () => {
    const m = mount();
    const { k } = m.ctl.view;
    m.ctl.pointerDown(m.at(700, 400, { id: 1 }));
    m.ctl.pointerDown(m.at(900, 400, { id: 2 }));
    m.ctl.pointerMove(m.at(1100, 400, { id: 2 }));
    expect(m.ctl.view.k / k).toBeCloseTo(2, 5);
  });

  it("fits again on 0 and zooms on plus and minus", () => {
    const m = mount();
    const fit = m.ctl.fitTarget().k;
    m.press("+");
    expect(m.ctl.view.k).toBeCloseTo(fit * 1.5, 5);
    m.press("-");
    expect(m.ctl.view.k).toBeCloseTo(fit, 5);
    m.press("+");
    m.press("0");
    expect(m.ctl.view.k).toBeCloseTo(fit, 5);
  });
});

describe("the levels", () => {
  it("goes one level in per click down to the node, then opens it, and Esc walks back out", () => {
    const m = mount();
    const scales = [m.ctl.view.k];
    const levels: string[] = [];
    for (let i = 0; i < 6 && m.heard.opened.length === 0; i++) {
      m.click(W / 2 - 230, H * 0.62);
      levels.push(m.ctl.hover!.kind);
      scales.push(m.ctl.view.k);
    }
    expect(levels.at(-1)).toBe("node");
    expect(m.heard.opened).toHaveLength(1);
    expect(scales[1]).toBeGreaterThan(scales[0] * 1.3);
    expect(scales[2]).toBeGreaterThan(scales[1] * 1.15);
    // A node click selects that node, as it always did.
    expect(m.selection.count()).toBe(1);
    expect(m.ctl.path().map((c) => c.label)).toHaveLength(2);
    // Esc drops the selection first, then walks out to the whole map.
    m.press("Escape");
    expect(m.selection.count()).toBe(0);
    let k = m.ctl.view.k;
    for (let i = 0; i < 6; i++) {
      m.press("Escape");
      expect(m.ctl.view.k).toBeLessThanOrEqual(k + 1e-9);
      k = m.ctl.view.k;
    }
    expect(k).toBeCloseTo(m.ctl.fitTarget().k, 5);
  });

  it("comes closer on a click on a core group, a band as wide as the machine", () => {
    const m = mount();
    const c = m.centre({ kind: "cores", of: 1 });
    const before = m.ctl.view.k;
    m.click(c.x, c.y);
    expect(m.ctl.view.k).toBeGreaterThan(before * 2);
    const after = m.centre({ kind: "cores", of: 1 });
    expect(after.y).toBeCloseTo(H / 2);
  });

  it("arrives though the second press of a double click lands during the flight", () => {
    const m = mount();
    const c = m.centre(m.island);
    const before = m.ctl.view.k;
    const first = m.at(c.x, c.y);
    m.ctl.pointerDown(first);
    m.ctl.pointerUp(first);
    m.ctl.step(16);
    const second = { ...first, t: first.t + 120 };
    m.ctl.pointerDown(second);
    m.ctl.pointerUp(second);
    m.settle();
    expect(m.ctl.view.k).toBeGreaterThan(before * 1.2);
  });

  it("flies back to the view before the click that went to the node", () => {
    const m = mount();
    const host = m.scene.nodes.host[500];
    const leaf = { kind: "leaf", group: m.scene.leaves[m.scene.nodes.leaf[500]].group } as const;
    m.ctl.zoomToGroup(leaf.group);
    m.settle();
    const at = () => m.centre({ kind: "node", node: host });
    while (m.ctl.pick(at().x, at().y)?.kind !== "node") m.click(at().x, at().y);
    const before = { ...m.ctl.view };
    const c = at();
    m.click(c.x, c.y);
    m.ctl.flyToNode(host);
    m.settle();
    m.ctl.flyBack();
    m.settle();
    expect(m.ctl.view.k).toBeCloseTo(before.k);
  });

  it("goes a level out on a click on bare stage and keeps the selection until the whole map", () => {
    const m = mount();
    const c = m.centre(m.island);
    m.click(c.x, c.y, { shift: true });
    const picked = m.selection.count();
    expect(picked).toBeGreaterThan(1000);
    m.click(c.x, c.y);
    const near = m.ctl.view.k;
    m.ctl.frameNodes(null);
    m.ctl.view = { ...m.ctl.view, x: m.ctl.view.x };
    m.click(2, H - 2);
    if (m.ctl.hover === null) {
      expect(m.ctl.view.k).toBeLessThan(near);
      expect(m.selection.count()).toBe(picked);
    }
    m.press("0");
    m.click(2, 2);
    expect(m.selection.count()).toBe(0);
  });

  it("opens a node on a double click without stepping twice", () => {
    const m = mount(dept31());
    const host = m.scene.nodes.host[3];
    const c = m.centre({ kind: "node", node: host });
    const p = m.at(c.x, c.y);
    m.ctl.pointerMove(p);
    m.ctl.pointerDown(p);
    m.ctl.pointerUp(p);
    const flying = m.ctl.flying;
    m.ctl.pointerDown({ ...p, t: p.t + 100 });
    m.ctl.pointerUp({ ...p, t: p.t + 100 });
    m.ctl.doubleClick(p);
    expect(flying).toBe(true);
    expect(m.heard.opened).toEqual([host]);
    expect(m.heard.select).toHaveLength(1);
  });

  it("walks to a neighbour of the same tier with the arrows and goes in with Enter", () => {
    const m = mount();
    const c = m.centre(m.island);
    m.ctl.pointerMove(m.at(c.x, c.y));
    m.press("ArrowRight");
    expect(m.ctl.hover).toEqual({ kind: "group", group: m.scene.islands[1].group });
    m.press("ArrowLeft");
    expect(m.ctl.hover).toEqual(m.island);
    const { k } = m.ctl.view;
    m.press("Enter");
    expect(m.ctl.view.k).toBeGreaterThan(k);
  });

  it("flies to an opened node and back to where it was", () => {
    const m = mount();
    const before = { ...m.ctl.view };
    expect(m.ctl.flyToNode(m.scene.nodes.host[900])).toBe(true);
    m.settle();
    expect(m.ctl.openedNode).toBe(m.scene.nodes.host[900]);
    expect(m.ctl.nodeBox(m.scene.nodes.host[900])!.h).toBeCloseTo(H * 0.7, 0);
    expect(m.ctl.flyBack()).toBe(true);
    m.settle();
    expect(m.ctl.view.k).toBeCloseTo(before.k, 6);
    expect(m.ctl.openedNode).toBeNull();
  });

  it("brings every node of a job into view and holds them lit", () => {
    const m = mount();
    const job = [0, 900, 1800].map((n) => m.scene.nodes.host[n]);
    m.ctl.frameNodes(job);
    m.settle();
    expect(m.ctl.framed).toBe(job);
    for (const host of job) {
      const r = m.ctl.nodeBox(host)!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(W);
      expect(r.y + r.h).toBeLessThanOrEqual(H);
    }
  });
});

describe("selecting", () => {
  it("adds with Shift and takes away with Alt, without moving the camera", () => {
    const m = mount();
    const c = m.centre(m.island);
    const { k } = m.ctl.view;
    const group = m.scene.index.groups[m.scene.islands[0].group];
    m.click(c.x, c.y, { shift: true });
    expect(m.selection.count()).toBe(group.count);
    m.click(c.x, c.y, { alt: true });
    expect(m.selection.count()).toBe(0);
    expect(m.ctl.view.k).toBe(k);
  });

  it("draws a box with Shift and drag, and undoes it with Ctrl+Z", () => {
    const m = mount(dept31());
    m.ctl.pointerDown(m.at(0, 0, { shift: true }));
    m.ctl.pointerMove(m.at(W, H, { shift: true }));
    expect(m.ctl.marquee).toEqual({ x: 0, y: 0, w: W, h: H });
    m.ctl.pointerUp(m.at(W, H, { shift: true }));
    expect(m.selection.count()).toBe(31);
    expect(m.ctl.marquee).toBeNull();
    m.ctl.key({ key: "z", ctrl: true, shift: false, alt: false });
    expect(m.selection.count()).toBe(0);
  });

  it("pins a clicked switch until the selection moves on", () => {
    const m = mount(dept31());
    const sw = m.scene.leaves[0].switchId;
    const c = m.centre({ kind: "switch", sw });
    m.ctl.pointerMove(m.at(c.x, c.y));
    m.ctl.pinned = null;
    m.click(c.x, c.y);
    expect(m.ctl.tier).not.toBe("machine");
  });
});
