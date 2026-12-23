/**
 * The fabric map's behaviour: pan, zoom, hover, selection, keys and the 50k frame budget.
 *
 * The map component is a thin shell around `FabricMapController` (the unit test environment here
 * is plain node: no DOM, and the config has no Vue plugin), so the controller is driven with the
 * same calls the component's event handlers make. The component's own markup is rendered to a
 * string in the last block, through a throwaway Vite server that compiles the .vue files.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { DEFAULT_COLORS, drawFabric } from "@/lib/fabricDraw";
import { applyStates, buildFabricIndex, type FabricIndex } from "@/lib/fabricIndex";
import { NODE_SIZE, layoutFabric, type FabricLayout } from "@/lib/fabricLayout";
import { NODE_PX_CAP, TOOLS_INSET } from "@/lib/fabricMapView";
import { describeTarget, layoutInputOf } from "@/lib/fabricMapCard";
import {
  FabricMapController,
  type MapListener,
  type SelectionChange,
} from "@/lib/fabricMapController";
import type { HoverTarget } from "@/lib/fabricMapHit";
import { expandHostlist } from "@/lib/hostlist";
import { NodeSelection } from "@/lib/selection";
import { withGlobalLinks } from "./globalLinks";

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const dir = "./../fixtures/fabric/";
  const parse = (file: string) =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`${dir}${file}`, import.meta.url)), "utf8"));
  return {
    fabric: withGlobalLinks(parse(`${name}.json`).fabric),
    states: parse(`${name}.state.json`).states,
  };
}

interface Rig {
  index: FabricIndex;
  layout: FabricLayout;
  selection: NodeSelection;
  ctl: FabricMapController;
  changes: SelectionChange[];
  hovers: (HoverTarget | null)[];
  opened: number[];
  invalidated: () => number;
}

function rig(fabric: Fabric, width = 1200, height = 800): Rig {
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  const selection = new NodeSelection(index.hosts.length);
  const changes: SelectionChange[] = [];
  const hovers: (HoverTarget | null)[] = [];
  const opened: number[] = [];
  let invalid = 0;
  const listener: MapListener = {
    invalidate: () => (invalid += 1),
    select: (change) => changes.push(change),
    hover: (target) => hovers.push(target),
    openNode: (node) => opened.push(node),
  };
  const ctl = new FabricMapController(layout, index, selection, listener, () => true);
  ctl.setSize(width, height);
  return { index, layout, selection, ctl, changes, hovers, opened, invalidated: () => invalid };
}

const NO_KEYS = { shift: false, alt: false, ctrl: false };

/** A click, as the component sends it: down and up on the same spot. */
function click(r: Rig, x: number, y: number, keys = NO_KEYS) {
  r.ctl.pointerDown({ x, y, id: 1, button: 0, ...keys });
  r.ctl.pointerUp({ x, y, id: 1, button: 0, ...keys });
}

/** Pixel position of the centre of a group's rect under the controller's current view. */
function centreOf(r: Rig, group: number): [number, number] {
  const g = r.layout.groups[group];
  const { view } = r.ctl;
  return [(g.x + g.w / 2) * view.k + view.x, (g.y + g.h / 2) * view.k + view.y];
}

const cells = read("cells23");

describe("selecting on the cells23 map", () => {
  const r = rig(cells.fabric, 320, 240);
  const [first, second] = r.layout.tiles;
  const firstNodes = r.index.groups[first].count;
  const secondNodes = r.index.groups[second].count;

  it("starts fitted at machine level", () => {
    expect(r.ctl.lod).toBe("machine");
    expect(firstNodes).toBe(180);
    expect(secondNodes).toBe(180);
  });

  it("a click on a cell selects all its nodes and says so", () => {
    const [x, y] = centreOf(r, first);
    click(r, x, y);
    expect(r.selection.count()).toBe(firstNodes);
    const ranges = r.index.groups[first].ranges;
    expect(r.selection.countIn(ranges)).toBe(firstNodes);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ action: "replace", selected: 180 });
  });

  it("a shift click adds a second cell", () => {
    const [x, y] = centreOf(r, second);
    click(r, x, y, { shift: true, alt: false, ctrl: false });
    expect(r.selection.count()).toBe(firstNodes + secondNodes);
    expect(r.changes[r.changes.length - 1].action).toBe("add");
  });

  it("an alt click subtracts the first cell again", () => {
    const [x, y] = centreOf(r, first);
    click(r, x, y, { shift: false, alt: true, ctrl: false });
    expect(r.selection.count()).toBe(secondNodes);
    expect(r.selection.countIn(r.index.groups[first].ranges)).toBe(0);
    expect(r.changes[r.changes.length - 1].action).toBe("subtract");
  });

  it("Ctrl-Z undoes one click, Ctrl-Shift-Z redoes it", () => {
    const before = r.selection.count();
    expect(r.ctl.key({ key: "z", ctrl: true, shift: false, alt: false })).toBe(true);
    expect(r.selection.count()).toBe(firstNodes + secondNodes);
    expect(r.changes[r.changes.length - 1].action).toBe("undo");
    expect(r.ctl.key({ key: "Z", ctrl: true, shift: true, alt: false })).toBe(true);
    expect(r.selection.count()).toBe(before);
    expect(r.changes[r.changes.length - 1].action).toBe("redo");
  });

  it("a click on the gap between cells clears the selection, in one undo step", () => {
    click(r, 2, 2);
    expect(r.selection.count()).toBe(0);
    r.ctl.key({ key: "z", ctrl: true, shift: false, alt: false });
    expect(r.selection.count()).toBe(secondNodes);
  });

  it("the group list's toggle selects the same nodes a click does, and toggles back", () => {
    const other = rig(cells.fabric, 320, 240);
    const [a] = other.layout.tiles;
    other.ctl.toggleGroup(a);
    expect(other.selection.indices()).toEqual(
      Array.from({ length: 180 }, (_, i) => other.index.groups[a].ranges[0][0] + i),
    );
    other.ctl.toggleGroup(a);
    expect(other.selection.count()).toBe(0);
    const click2 = rig(cells.fabric, 320, 240);
    const [x, y] = centreOf(click2, a);
    click(click2, x, y);
    other.ctl.toggleGroup(a);
    expect(other.selection.indices()).toEqual(click2.selection.indices());
  });

  it("a shift drag selects the nodes in the box", () => {
    const b = rig(cells.fabric);
    const g = b.index.groupIndexOf.get("sw0001")!;
    b.ctl.zoomToGroup(g, false);
    expect(b.ctl.lod).toBe("leaf");
    const { view } = b.ctl;
    const leaf = b.layout.groups[g];
    const keys = { shift: true, alt: false, ctrl: false };
    const x0 = (leaf.x - 0.2) * view.k + view.x;
    const y0 = (leaf.y + 1) * view.k + view.y;
    const x1 = (leaf.x + leaf.w + 0.2) * view.k + view.x;
    const y1 = (leaf.y + leaf.h + 0.2) * view.k + view.y;
    b.ctl.pointerDown({ x: x0, y: y0, id: 1, button: 0, ...keys });
    b.ctl.pointerMove({ x: x1, y: y1, id: 1, button: 0, ...keys });
    expect(b.ctl.box).not.toBeNull();
    b.ctl.pointerUp({ x: x1, y: y1, id: 1, button: 0, ...keys });
    expect(b.ctl.box).toBeNull();
    expect(b.selection.indices()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("hover", () => {
  it("shows a leaf's ports to nodes and its uplink group when the pointer is on the leaf", () => {
    // 1200 x 800 shows the whole map at cell level: leaf blocks, uplinks, no node chips yet.
    const r = rig(cells.fabric);
    const g = r.index.groupIndexOf.get("sw0001")!;
    expect(r.ctl.lod).toBe("cell");
    const [x, y] = centreOf(r, g);
    r.ctl.pointerMove({ x, y, id: 1, button: 0, ...NO_KEYS });
    expect(r.ctl.hover).toEqual({ kind: "leaf", group: g });
    expect(r.hovers).toEqual([{ kind: "leaf", group: g }]);
    const card = describeTarget(
      r.index,
      r.layout,
      applyStates(r.index, cells.states),
      null,
      r.ctl.hover!,
    );
    const ports = card.rows.find((row) => row.label === "ports to nodes");
    expect(ports?.value).toBe("10");
    expect(card.rows.find((row) => row.label === "uplink")?.value).toContain("cell 1");
  });

  it("Escape clears the hover and tells the listener", () => {
    const r = rig(cells.fabric, 320, 240);
    const [x, y] = centreOf(r, r.layout.tiles[0]);
    r.ctl.pointerMove({ x, y, id: 1, button: 0, ...NO_KEYS });
    expect(r.ctl.hover).not.toBeNull();
    r.ctl.key({ key: "Escape", ctrl: false, shift: false, alt: false });
    expect(r.ctl.hover).toBeNull();
    expect(r.hovers[r.hovers.length - 1]).toBeNull();
  });

  it("a double click on a node opens it; on a cell it zooms in", () => {
    const r = rig(cells.fabric);
    const g = r.index.groupIndexOf.get("sw0001")!;
    r.ctl.zoomToGroup(g, false);
    const node = r.layout.leafNodes[r.layout.groups[g].nodeStart];
    const { view } = r.ctl;
    const x = r.layout.nodeX[node] * view.k + view.x;
    const y = r.layout.nodeY[node] * view.k + view.y;
    r.ctl.doubleClick({ x, y, id: 1, button: 0, ...NO_KEYS });
    expect(r.opened).toEqual([node]);

    const s = rig(cells.fabric, 320, 240);
    const [cx, cy] = centreOf(s, s.layout.tiles[0]);
    const k0 = s.ctl.view.k;
    s.ctl.doubleClick({ x: cx, y: cy, id: 1, button: 0, ...NO_KEYS });
    expect(s.ctl.view.k).toBeGreaterThan(k0 * 2);
  });
});

describe("pan, zoom and keys", () => {
  it("a drag pans the view by the drag distance and selects nothing", () => {
    const r = rig(cells.fabric);
    const { x, y } = r.ctl.view;
    r.ctl.pointerDown({ x: 300, y: 300, id: 1, button: 0, ...NO_KEYS });
    r.ctl.pointerMove({ x: 340, y: 285, id: 1, button: 0, ...NO_KEYS });
    r.ctl.pointerUp({ x: 340, y: 285, id: 1, button: 0, ...NO_KEYS });
    expect(r.ctl.view.x).toBeCloseTo(x + 40, 9);
    expect(r.ctl.view.y).toBeCloseTo(y - 15, 9);
    expect(r.selection.count()).toBe(0);
    expect(r.changes).toHaveLength(0);
  });

  it("the wheel zooms around the pointer", () => {
    const r = rig(cells.fabric);
    const before = r.ctl.view;
    const wx = (500 - before.x) / before.k;
    const wy = (400 - before.y) / before.k;
    r.ctl.wheel({ x: 500, y: 400, id: 1, button: 0, ...NO_KEYS }, -120, 0);
    expect(r.ctl.view.k).toBeGreaterThan(before.k);
    expect(wx * r.ctl.view.k + r.ctl.view.x).toBeCloseTo(500, 6);
    expect(wy * r.ctl.view.k + r.ctl.view.y).toBeCloseTo(400, 6);
  });

  it("plus and minus zoom by a fixed step, 0 fits again", () => {
    const r = rig(cells.fabric);
    const fitted = { ...r.ctl.view };
    r.ctl.key({ key: "+", ctrl: false, shift: true, alt: false });
    expect(r.ctl.view.k).toBeCloseTo(fitted.k * 1.5, 9);
    r.ctl.key({ key: "-", ctrl: false, shift: false, alt: false });
    expect(r.ctl.view.k).toBeCloseTo(fitted.k, 9);
    r.ctl.key({ key: "+", ctrl: false, shift: true, alt: false });
    r.ctl.key({ key: "0", ctrl: false, shift: false, alt: false });
    expect(r.ctl.view.k).toBeCloseTo(fitted.k, 9);
    expect(r.ctl.view.x).toBeCloseTo(fitted.x, 6);
  });

  it("animates the zoom over 200 ms unless motion is reduced", () => {
    const index = buildFabricIndex(cells.fabric);
    const layout = layoutFabric(layoutInputOf(cells.fabric, index));
    const ctl = new FabricMapController(
      layout,
      index,
      null,
      { invalidate() {}, select() {}, hover() {}, openNode() {} },
      () => false,
    );
    ctl.setSize(1200, 800);
    const k0 = ctl.view.k;
    ctl.key({ key: "+", ctrl: false, shift: true, alt: false });
    expect(ctl.view.k).toBe(k0);
    expect(ctl.step(1000)).toBe(true);
    expect(ctl.step(1100)).toBe(true);
    expect(ctl.view.k).toBeGreaterThan(k0);
    expect(ctl.view.k).toBeLessThan(k0 * 1.5);
    expect(ctl.step(1200)).toBe(false);
    expect(ctl.view.k).toBeCloseTo(k0 * 1.5, 9);
  });
});

describe("zoom limits of the fit", () => {
  it("the fitted map keeps clear of the zoom control in the top-right corner", () => {
    const r = rig(cells.fabric);
    const { view } = r.ctl;
    expect(view.y).toBeGreaterThanOrEqual(TOOLS_INSET - 1e-9);
    expect(view.y + r.layout.world.h * view.k).toBeLessThanOrEqual(800 - 24 + 1e-9);
  });

  it("a leaf zoomed to shows its nodes at most 40 px wide, and the wheel can still go closer", () => {
    const r = rig(cells.fabric);
    const g = r.index.groupIndexOf.get("sw0001")!;
    r.ctl.zoomToGroup(g, false);
    expect(r.ctl.lod).toBe("leaf");
    expect(r.ctl.view.k).toBeLessThanOrEqual(NODE_PX_CAP / NODE_SIZE + 1e-9);
    expect(r.ctl.view.k).toBeGreaterThan(30);
    r.ctl.zoomBy(2, undefined, undefined, false);
    expect(r.ctl.view.k).toBeGreaterThan(NODE_PX_CAP / NODE_SIZE);
  });

  it("a tiny fabric is not fitted past the same cap", () => {
    const r = rig(read("lab4").fabric);
    expect(r.ctl.view.k).toBeLessThanOrEqual(NODE_PX_CAP / NODE_SIZE + 1e-9);
  });
});

describe("lab4 and the other shapes", () => {
  it("lab4 has no levels: it zooms and draws without errors", () => {
    const lab = read("lab4");
    const r = rig(lab.fabric);
    expect(r.ctl.lod).toBe("leaf");
    r.ctl.key({ key: "-", ctrl: false, shift: false, alt: false });
    r.ctl.key({ key: "+", ctrl: false, shift: true, alt: false });
    expect(r.ctl.lod).toBe("leaf");
    const ops = { n: 0 };
    const ctx = new Proxy({} as Record<string, unknown>, {
      get(t, name: string) {
        if (name in t) return t[name];
        return () => {
          ops.n += 1;
          return name === "measureText" ? { width: 5 } : undefined;
        };
      },
      set: (t, name: string, v) => ((t[name] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    expect(() =>
      drawFabric(ctx, {
        layout: r.layout,
        index: r.index,
        view: r.ctl.view,
        width: 1200,
        height: 800,
        dpr: 1,
        colors: DEFAULT_COLORS,
        states: applyStates(r.index, lab.states),
        selection: r.selection,
        hover: null,
      }),
    ).not.toThrow();
    expect(ops.n).toBeGreaterThan(0);
    // A click on a node selects exactly that node.
    const { view } = r.ctl;
    click(r, r.layout.nodeX[2] * view.k + view.x, r.layout.nodeY[2] * view.k + view.y);
    expect(r.selection.indices()).toEqual([2]);
  });
});

function pad5(n: number): string {
  return String(n).padStart(5, "0");
}

/** 250 cells x 20 leaves x 10 nodes: a 50 000 node tree. */
function huge(): Fabric {
  const groups: Fabric["groups"] = [];
  let next = 1;
  let leafSeq = 1;
  for (let c = 0; c < 250; c++) {
    const first = next;
    for (let l = 0; l < 20; l++) {
      groups.push({
        id: `sw${leafSeq++}`,
        level: 0,
        parent: `cell${c + 1}`,
        hosts: `n[${pad5(next)}-${pad5(next + 9)}]`,
        count: 10,
      });
      next += 10;
    }
    groups.push({
      id: `cell${c + 1}`,
      level: 1,
      parent: "top",
      hosts: `n[${pad5(first)}-${pad5(next - 1)}]`,
      count: 200,
    });
  }
  groups.push({
    id: "top",
    level: 2,
    parent: null,
    hosts: `n[00001-${pad5(next - 1)}]`,
    count: 50000,
  });
  return {
    fabric_version: 1,
    source: "synthetic",
    layout_hint: "tree",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "level1" },
      { index: 2, name: "level2" },
    ],
    groups,
    profiles: [],
    hosts: `n[00001-${pad5(next - 1)}]`,
    unplaced: "",
    notes: [],
    hash: "huge",
  } as Fabric;
}

describe("a 50 000 node frame", () => {
  const fabric = huge();
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  const applied = applyStates(index, { idle: "n[00001-20000]", allocated: "n[20001-45000]" });
  const counted = { calls: 0 };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(t, name: string) {
      if (name in t) return t[name];
      return (...args: unknown[]) => {
        counted.calls += 1;
        return name === "measureText" ? { width: String(args[0]).length * 6 } : undefined;
      };
    },
    set: (t, name: string, v) => ((t[name] = v), true),
  }) as unknown as CanvasRenderingContext2D;

  const size = { width: 1600, height: 900 };

  function frame(
    view: { x: number; y: number; k: number },
    selection: NodeSelection | null,
    box = size,
  ) {
    drawFabric(ctx, {
      layout,
      index,
      view,
      width: box.width,
      height: box.height,
      dpr: 1,
      colors: DEFAULT_COLORS,
      states: applied,
      selection,
      hover: null,
    });
  }

  function controller(width: number, height: number): FabricMapController {
    const ctl = new FabricMapController(
      layout,
      index,
      null,
      { invalidate() {}, select() {}, hover() {}, openNode() {} },
      () => true,
    );
    ctl.setSize(width, height);
    return ctl;
  }

  it("draws the machine level in a few thousand calls, nothing per node", () => {
    const ctl = controller(400, 300);
    expect(ctl.lod).toBe("machine");
    const box = { width: 400, height: 300 };
    frame(ctl.view, null, box); // warm up
    counted.calls = 0;
    const start = performance.now();
    frame(ctl.view, null, box);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(150);
    expect(layout.tiles).toHaveLength(250);
    expect(counted.calls).toBeLessThan(250 * 40);
  });

  it("opens on the whole machine at 1600 x 900: one tile per cell, nothing per leaf", () => {
    const ctl = controller(1600, 900);
    expect(ctl.lod).toBe("machine");
    frame(ctl.view, null);
    counted.calls = 0;
    const start = performance.now();
    frame(ctl.view, null);
    expect(performance.now() - start).toBeLessThan(150);
    expect(counted.calls).toBeLessThan(250 * 40);
  });

  it("draws every leaf of the whole map at cell level in under 150 ms, a square per node and a fill per state", () => {
    const box = { width: 2600, height: 1600 };
    const ctl = controller(box.width, box.height);
    expect(ctl.lod).toBe("cell");
    frame(ctl.view, null, box);
    counted.calls = 0;
    const start = performance.now();
    frame(ctl.view, null, box);
    expect(performance.now() - start).toBeLessThan(150);
    // 5000 leaves: a bar and an uplink each, and one rect per node (50 000) in a path per state:
    // a few calls per node at most, never a fill per node.
    expect(counted.calls).toBeLessThan(5000 * 40);
  });

  it("draws a zoomed leaf level with a selection in under 150 ms", () => {
    const selection = new NodeSelection(index.hosts.length);
    selection.addRange(0, 20000);
    const view = { x: 0, y: 0, k: 5 };
    frame(view, selection);
    const start = performance.now();
    frame(view, selection);
    expect(performance.now() - start).toBeLessThan(150);
  });
});

/** A 2D context that notes where each shape, line end and text was put. */
function placing(width: number, height: number) {
  const seen = { inside: 0, outside: 0, text: 0, tiles: 0 };
  const at = (x: unknown, y: unknown) => {
    if (typeof x !== "number" || typeof y !== "number") return;
    if (x >= -1 && x <= width + 1 && y >= -1 && y <= height + 1) seen.inside += 1;
    else seen.outside += 1;
  };
  const shapes = new Set([
    "rect",
    "roundRect",
    "arc",
    "moveTo",
    "lineTo",
    "fillText",
    "strokeText",
  ]);
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(t, name: string) {
      if (name in t) return t[name];
      return (...args: unknown[]) => {
        if (name === "measureText") return { width: String(args[0]).length * 6 };
        if (name === "fillText") seen.text += 1;
        if (name === "roundRect") seen.tiles += 1;
        if (shapes.has(name)) at(args[0], args[1]);
        if (name === "quadraticCurveTo") at(args[2], args[3]);
        return undefined;
      };
    },
    set: (t, name: string, v) => ((t[name] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, seen };
}

describe("the first picture: a fit shows the whole map, never an empty canvas", () => {
  const SCREENS = [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ];
  for (const fixture of ["cells23", "lab4", "dfly", "torus"]) {
    const { fabric, states } = read(fixture);
    for (const screen of SCREENS) {
      it(`${fixture} on a ${screen.name} (${screen.width} x ${screen.height}) draws its shapes inside the view`, () => {
        const index = buildFabricIndex(fabric);
        const layout = layoutFabric(layoutInputOf(fabric, index));
        const ctl = new FabricMapController(
          layout,
          index,
          null,
          { invalidate() {}, select() {}, hover() {}, openNode() {} },
          () => true,
        );
        ctl.setSize(screen.width, screen.height);
        const { ctx, seen } = placing(screen.width, screen.height);
        drawFabric(ctx, {
          layout,
          index,
          view: ctl.view,
          width: screen.width,
          height: screen.height,
          dpr: 1,
          colors: DEFAULT_COLORS,
          states: applyStates(index, states),
          selection: null,
          hover: null,
        });
        expect(seen.inside).toBeGreaterThan(20);
        expect(seen.text).toBeGreaterThan(0);
        // Fitted: nothing worth drawing lies outside the screen.
        expect(seen.outside / (seen.inside + seen.outside)).toBeLessThan(0.02);
      });
    }
  }

  it("cells23 opens on its cells with their state fractions, and on its tiles on a phone", () => {
    const desktop = rig(cells.fabric, 1440, 900);
    expect(desktop.ctl.lod).toBe("cell");
    const phone = rig(cells.fabric, 390, 844);
    expect(phone.ctl.lod).toBe("machine");
  });

  it("the dfly fixture opens as a ring of 16 groups with its 120 global links", () => {
    const { fabric } = read("dfly");
    const r = rig(fabric, 1440, 900);
    expect(r.layout.strategy).toBe("ring");
    expect(r.layout.tiles).toHaveLength(16);
    expect(r.layout.cables.filter((c) => c.kind === "global")).toHaveLength(120);
  });
});

describe("the components, rendered on the server", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let load: (path: string) => Promise<{ default: Component }>;

  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      appType: "custom",
      server: { middlewareMode: true, watch: null },
      plugins: [vue()],
      resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
    });
    load = (path) => server.ssrLoadModule(path) as Promise<{ default: Component }>;
  });

  afterAll(async () => {
    await server.close();
  });

  it("the map's canvas is an image with the one-line summary as its name, and a key", async () => {
    const { default: FabricMap } = await load("/src/components/fabric/FabricMap.vue");
    const index = buildFabricIndex(cells.fabric);
    const input = layoutInputOf(cells.fabric, index);
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(FabricMap, {
            input,
            states: applyStates(index, cells.states),
            selection: new NodeSelection(index.hosts.length),
          }),
      }),
    );
    const idle = expandHostlist(cells.states.idle).length;
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="23 cells, 396 leaves, 4248 nodes, ${idle} idle"`);
    // The key lists the states with their counts, as text.
    expect(html).toContain("idle");
    expect(html).toContain(idle.toLocaleString("en-US"));
  });

  it("the key is a strip after the map's stage, not inside it, and says nothing without a state", async () => {
    const { default: FabricMap } = await load("/src/components/fabric/FabricMap.vue");
    const index = buildFabricIndex(cells.fabric);
    const input = layoutInputOf(cells.fabric, index);
    const render = async (states: ReturnType<typeof applyStates> | null) =>
      renderToString(
        createSSRApp({
          render: () =>
            h(FabricMap, { input, states, selection: new NodeSelection(index.hosts.length) }),
        }),
      );
    const html = await render(applyStates(index, cells.states));
    const stage = html.indexOf('class="fm-stage"');
    const key = html.indexOf('data-testid="fabric-key-state"');
    expect(stage).toBeGreaterThan(-1);
    expect(key).toBeGreaterThan(stage);
    // Everything of the stage (canvas, zoom control) closes before the key opens.
    const before = html.slice(stage, key);
    expect(before).toContain("<canvas");
    expect(before).toContain("fm-tools");
    expect(html.slice(key)).not.toContain("<canvas");
    // With no node state there is no state line; the page's notice says it.
    const bare = await render(null);
    expect(bare).not.toContain("No live node state");
    expect(bare).not.toContain("fk-state");
  });

  it("the group list is a tree of the groups with node counts, as text", async () => {
    const { default: FabricGroupList } = await load("/src/components/fabric/FabricGroupList.vue");
    const index = buildFabricIndex(cells.fabric);
    const selection = new NodeSelection(index.hosts.length);
    selection.addRange(0, 180);
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(FabricGroupList, {
            index,
            states: applyStates(index, cells.states),
            selection,
            version: 1,
          }),
      }),
    );
    expect(html).toContain('role="tree"');
    expect(html.match(/role="treeitem"/g)).toHaveLength(24);
    // One figure per row ("1,538 idle"), the group's size and raw id in the row's title, and the
    // display name ("cell 1") as the text.
    const idle = expandHostlist(cells.states.idle).length;
    expect(html).toContain(`>${idle.toLocaleString("en-US")} idle<`);
    expect(html).toContain("· 4,248 nodes");
    expect(html).toContain('title="cell001 · 180 nodes"');
    expect(html).toContain(">cell 1<");
    expect(html).not.toContain("cell001<");
    expect(html).not.toContain("nodes,");
    // The selected cell says so to a screen reader; the others do not.
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain("selected");
  });
});
