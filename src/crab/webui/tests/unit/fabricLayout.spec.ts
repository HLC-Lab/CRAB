/**
 * The fabric layout engine: world-space geometry for the canvas map. Pure logic, no Vue, no
 * drawing. The two real fabrics (tests/fixtures/fabric) pin the flat and the tree shapes; the
 * dragonfly, torus, uneven and 50k fabrics are built inline here, with literal expectations
 * (counts, radii, pitches) that do not come from the code under test.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex, type FabricIndex } from "@/lib/fabricIndex";
import {
  hitTest,
  layersAt,
  layoutFabric,
  lodAt,
  nodeCable,
  nodeRect,
  queryBox,
  uplinkIsStub,
  uplinkStub,
  type FabricLayout,
  type LayoutCable,
  type LayoutInput,
  type Rect,
} from "@/lib/fabricLayout";
import { withGlobalLinks } from "./globalLinks";

function fixture(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return withGlobalLinks(JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric);
}

const EPS = 1e-6;

function pad5(n: number): string {
  return String(n).padStart(5, "0");
}

function rangeText(first: number, last: number): string {
  return first === last ? `n${pad5(first)}` : `n[${pad5(first)}-${pad5(last)}]`;
}

/** A tree fabric: each entry of `cells` lists the node counts of that cell's leaves. */
function makeFabric(cells: number[][], top: boolean): Fabric {
  const groups: Fabric["groups"] = [];
  let next = 1;
  let leafSeq = 1;
  cells.forEach((leaves, c) => {
    const cellId = `cell${c + 1}`;
    const cellFirst = next;
    const leafGroups: Fabric["groups"] = [];
    for (const count of leaves) {
      leafGroups.push({
        id: `sw${leafSeq++}`,
        level: 0,
        parent: cellId,
        hosts: rangeText(next, next + count - 1),
        count,
      });
      next += count;
    }
    groups.push(...leafGroups, {
      id: cellId,
      level: 1,
      parent: top ? "top" : null,
      hosts: rangeText(cellFirst, next - 1),
      count: next - cellFirst,
    });
  });
  const total = next - 1;
  if (top)
    groups.push({ id: "top", level: 2, parent: null, hosts: rangeText(1, total), count: total });
  const levels = [
    { index: 0, name: "leaf" },
    { index: 1, name: "level1" },
    ...(top ? [{ index: 2, name: "level2" }] : []),
  ];
  return {
    fabric_version: 1,
    source: "synthetic",
    levels,
    groups,
    profiles: [],
    hosts: rangeText(1, total),
    unplaced: "",
    notes: [],
    hash: "synthetic",
  };
}

function inputFor(fabric: Fabric, extra: Partial<LayoutInput> = {}): LayoutInput {
  return { index: buildFabricIndex(fabric), ...extra };
}

function overlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS
  );
}

/** `eps` is looser for node rects: node centres are float32. */
function inside(inner: Rect, outer: Rect, eps = EPS): boolean {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.w <= outer.x + outer.w + eps &&
    inner.y + inner.h <= outer.y + outer.h + eps
  );
}

function expectNoOverlapAmongSiblings(layout: FabricLayout, index: FabricIndex): void {
  const lists: number[][] = [index.roots, ...index.groups.map((g) => g.children)];
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = layout.groups[list[i]];
        const b = layout.groups[list[j]];
        if (overlap(a, b)) throw new Error(`${a.id} overlaps ${b.id}`);
      }
    }
  }
}

function expectChildrenInsideParent(layout: FabricLayout, index: FabricIndex): void {
  index.groups.forEach((group, g) => {
    if (group.parent === -1) return;
    const child = layout.groups[g];
    const parent = layout.groups[group.parent];
    if (!inside(child, parent)) throw new Error(`${child.id} sticks out of ${parent.id}`);
  });
}

function expectNodesDisjointAndInWorld(layout: FabricLayout): void {
  const world: Rect = { x: 0, y: 0, w: layout.world.w, h: layout.world.h };
  const rects: Rect[] = [];
  for (let i = 0; i < layout.nodeCount; i++) {
    const rect = nodeRect(layout, i);
    expect(inside(rect, world, 1e-3), `node ${i} inside the world`).toBe(true);
    rects.push(rect);
  }
  // Sorted by x so the pair check stays cheap on a few thousand nodes.
  const order = rects.map((_, i) => i).sort((a, b) => rects[a].x - rects[b].x);
  for (let p = 0; p < order.length; p++) {
    for (let q = p + 1; q < order.length; q++) {
      if (rects[order[q]].x >= rects[order[p]].x + rects[order[p]].w) break;
      if (overlap(rects[order[p]], rects[order[q]]))
        throw new Error(`nodes ${order[p]} and ${order[q]} overlap`);
    }
  }
}

function cablesOf(layout: FabricLayout, kind: LayoutCable["kind"]): LayoutCable[] {
  return layout.cables.filter((c) => c.kind === kind);
}

describe("lab4: a flat fabric", () => {
  const layout = layoutFabric(inputFor(fixture("lab4.json")));

  it("picks the flat strategy and places the four nodes without overlap inside the world", () => {
    expect(layout.strategy).toBe("flat");
    expect(layout.nodeCount).toBe(4);
    expectNodesDisjointAndInWorld(layout);
  });

  it("is one star: the switch bar has four ports and each node its own cable", () => {
    const leaf = layout.groups[0];
    expect(leaf.leaf).toBe(true);
    expect(leaf.portCount).toBe(4);
    expect(leaf.bar).not.toBeNull();
    const ports = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const cable = nodeCable(layout, i);
      expect(cable).not.toBeNull();
      ports.add(cable!.x1.toFixed(3));
      expect(cable!.y1).toBeCloseTo(leaf.bar!.y + leaf.bar!.h, 4);
      expect(cable!.x2).toBeCloseTo(layout.nodeX[i], 4);
    }
    expect(ports.size).toBe(4);
  });

  it("always draws the finest layer, since a flat fabric has no cells to zoom through", () => {
    expect(lodAt(layout, 0.01)).toBe("leaf");
    expect(lodAt(layout, 50)).toBe("leaf");
  });
});

describe("cells23: a real three-level tree", () => {
  const index = buildFabricIndex(fixture("cells23.json"));
  const layout = layoutFabric({ index });
  const leaves = index.groups.map((g, i) => (g.level === 0 ? i : -1)).filter((i) => i >= 0);
  const cells = index.groups.map((g, i) => (g.level === 1 ? i : -1)).filter((i) => i >= 0);

  it("picks the tree strategy and gives every group a rect", () => {
    expect(layout.strategy).toBe("tree");
    expect(leaves).toHaveLength(396);
    expect(cells).toHaveLength(23);
    index.groups.forEach((_, g) => {
      const group = layout.groups[g];
      expect(group.placed).toBe(true);
      expect(group.w).toBeGreaterThan(0);
      expect(group.h).toBeGreaterThan(0);
    });
  });

  it("gives each leaf bar one port per node, each on the bar, never two on the same spot", () => {
    for (const g of leaves) {
      const leaf = layout.groups[g];
      const count = index.groups[g].count;
      expect(leaf.nodeCount).toBe(count);
      expect(leaf.portCount).toBe(count);
      const bar = leaf.bar as Rect;
      const spots = new Set<string>();
      for (let k = 0; k < leaf.nodeCount; k++) {
        const node = layout.leafNodes[leaf.nodeStart + k];
        expect(index.leafOf[node]).toBe(g);
        expect(layout.portX[node]).toBeGreaterThanOrEqual(bar.x - 1e-4);
        expect(layout.portX[node]).toBeLessThanOrEqual(bar.x + bar.w + 1e-4);
        expect(layout.portY[node]).toBeCloseTo(bar.y + bar.h, 4);
        spots.add(layout.portX[node].toFixed(3));
      }
      expect(spots.size).toBe(count);
    }
  });

  it("wires every node as a star: its own port on top, itself at the bottom", () => {
    for (let node = 0; node < layout.nodeCount; node++) {
      const cable = nodeCable(layout, node)!;
      const rect = nodeRect(layout, node);
      expect(cable.x1).toBe(layout.portX[node]);
      expect(cable.y1).toBe(layout.portY[node]);
      expect(cable.x2).toBeCloseTo(rect.x + rect.w / 2, 4);
      expect(cable.y2).toBeCloseTo(rect.y, 4);
      // The cable's top end is a port on the bar, which sits above every node of the leaf.
      expect(cable.y1).toBeLessThan(cable.y2);
    }
  });

  it("draws one uplink per leaf to its cell and one per cell to the top", () => {
    const uplinks = cablesOf(layout, "uplink");
    expect(uplinks).toHaveLength(419);
    for (const g of leaves) {
      const mine = uplinks.filter((c) => c.from === index.groups[g].id);
      expect(mine).toHaveLength(1);
      const parent = index.groups[index.groups[g].parent];
      expect(mine[0].to).toBe(parent.id);
      const leafBar = layout.groups[g].bar as Rect;
      const parentBar = layout.groups[index.groups[g].parent].bar as Rect;
      expect(mine[0].y1).toBeCloseTo(leafBar.y, 6);
      expect(mine[0].x1).toBeGreaterThanOrEqual(leafBar.x - EPS);
      expect(mine[0].x1).toBeLessThanOrEqual(leafBar.x + leafBar.w + EPS);
      expect(mine[0].y2).toBeCloseTo(parentBar.y + parentBar.h, 6);
      expect(mine[0].x2).toBeGreaterThanOrEqual(parentBar.x - EPS);
      expect(mine[0].x2).toBeLessThanOrEqual(parentBar.x + parentBar.w + EPS);
    }
    for (const g of cells) {
      const mine = uplinks.filter((c) => c.from === index.groups[g].id);
      expect(mine).toHaveLength(1);
      expect(mine[0].to).toBe("top");
    }
  });

  it("keeps siblings apart and children inside their parent", () => {
    expectNoOverlapAmongSiblings(layout, index);
    expectChildrenInsideParent(layout, index);
    expectNodesDisjointAndInWorld(layout);
  });

  it("is deterministic: the same input gives the same numbers", () => {
    const again = layoutFabric({ index });
    expect(Array.from(again.nodeX)).toEqual(Array.from(layout.nodeX));
    expect(Array.from(again.nodeY)).toEqual(Array.from(layout.nodeY));
    expect(again.groups).toEqual(layout.groups);
    expect(again.cables).toEqual(layout.cables);
    expect(again.world).toEqual(layout.world);
  });

  describe("uplink stubs at cell zoom", () => {
    const k = 5;
    const cell7 = layout.groups[index.groupIndexOf.get("cell007") as number];
    // The window of a screen 700 x 450 px centred on cell 7, in world units.
    const cx = cell7.x + cell7.w / 2;
    const cy = cell7.y + cell7.h / 2;
    const port: Rect = { x: cx - 350 / k, y: cy - 225 / k, w: 700 / k, h: 450 / k };
    const upOf = (id: string) =>
      cablesOf(layout, "uplink").find((c) => c.from === id) as LayoutCable;

    it("makes the cell uplinks stubs: the top switch is off screen", () => {
      for (const c of cells) {
        const id = index.groups[c].id;
        // cell003 sits right under the top switch: its uplink is a few units long and stays whole.
        expect(uplinkIsStub(upOf(id), port, k), id).toBe(id !== "cell003");
      }
    });

    it("keeps the leaf uplinks of the cell in view whole: their cell switch is on screen", () => {
      for (const leaf of index.groups[index.groupIndexOf.get("cell007") as number].children) {
        expect(uplinkIsStub(upOf(index.groups[leaf].id), port, k)).toBe(false);
      }
    });

    it("draws nothing as a stub when the whole map is on screen", () => {
      const all: Rect = { x: 0, y: 0, w: layout.world.w, h: layout.world.h };
      for (const c of cablesOf(layout, "uplink")) expect(uplinkIsStub(c, all, 0.5)).toBe(false);
    });

    it("does not shorten a short uplink: only a path longer than the stub is cut", () => {
      const tiny: LayoutCable = {
        kind: "uplink",
        from: "a",
        to: "b",
        x1: 0,
        y1: 10,
        x2: 0,
        y2: 8,
        mult: 1,
      };
      expect(uplinkIsStub(tiny, { x: 100, y: 100, w: 5, h: 5 }, 3)).toBe(false);
    });

    it("cuts the path at the stub length, from the child end, with a direction to follow", () => {
      const cell = upOf(index.groups[cells[0]].id);
      const stub = uplinkStub(cell, 2);
      expect(stub.points.slice(0, 2)).toEqual([cell.x1, cell.y1]);
      let length = 0;
      for (let i = 2; i < stub.points.length; i += 2) {
        length += Math.hypot(
          stub.points[i] - stub.points[i - 2],
          stub.points[i + 1] - stub.points[i - 1],
        );
      }
      expect(length).toBeCloseTo(2, 6);
      const tip = stub.points.slice(-2);
      expect(tip).toEqual([stub.ax, stub.ay]);
      // The uplink of a cell leaves its switch bar upwards: the stub points the same way.
      expect(Math.hypot(stub.dx, stub.dy)).toBeCloseTo(1, 6);
      expect(stub.dy).toBeLessThan(0);
    });

    it("keeps a path shorter than the stub whole", () => {
      const short: LayoutCable = {
        kind: "uplink",
        from: "a",
        to: "b",
        x1: 0,
        y1: 10,
        x2: 0,
        y2: 8,
        mult: 1,
      };
      const stub = uplinkStub(short, 4);
      expect(stub.points).toEqual([0, 10, 0, 8]);
    });
  });
});

describe("an uneven tree", () => {
  const cycle = (n: number) => Array.from({ length: n }, (_, i) => (i % 20) + 1);
  const fabric = makeFabric([[5], [1, 12, 20], cycle(40)], true);
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric({ index });

  it("lays out cells of 1, 3 and 40 leaves with 1 to 20 nodes each, without overlap", () => {
    expect(layout.strategy).toBe("tree");
    expect(index.hosts).toHaveLength(5 + 33 + 420);
    expectNoOverlapAmongSiblings(layout, index);
    expectChildrenInsideParent(layout, index);
    expectNodesDisjointAndInWorld(layout);
  });

  it("keeps a sensible aspect for the whole world", () => {
    const ratio = layout.world.w / layout.world.h;
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(3);
  });

  it("also lays out a two-level forest (cells with no top) and nodes that are in no group", () => {
    const forest = makeFabric([[3, 3], [4], [2, 2, 2]], false);
    forest.hosts = `${forest.hosts},stray[1-3]`;
    const forestIndex = buildFabricIndex(forest);
    const forestLayout = layoutFabric({ index: forestIndex });
    expect(forestLayout.strategy).toBe("tree");
    expect(forestLayout.nodeCount).toBe(19);
    expectNoOverlapAmongSiblings(forestLayout, forestIndex);
    for (let i = 0; i < forestLayout.nodeCount; i++) {
      expect(Number.isFinite(forestLayout.nodeX[i])).toBe(true);
      expect(Number.isFinite(forestLayout.nodeY[i])).toBe(true);
    }
    // The strays have no leaf, hence no port and no node cable.
    const stray = forestIndex.indexOf.get("stray1") as number;
    expect(nodeCable(forestLayout, stray)).toBeNull();
    expectNodesDisjointAndInWorld(forestLayout);
  });
});

describe("a dragonfly: nine groups of four leaves of eight nodes", () => {
  const fabric = makeFabric(
    Array.from({ length: 9 }, () => [8, 8, 8, 8]),
    false,
  );
  const index = buildFabricIndex(fabric);
  const links: NonNullable<LayoutInput["links"]> = [];
  for (let a = 1; a <= 9; a++) {
    for (let b = a + 1; b <= 9; b++) links.push({ a: `cell${a}`, b: `cell${b}`, kind: "global" });
  }
  const layout = layoutFabric({ index, hint: "dragonfly", links });

  it("picks the ring strategy and puts the group centres on one circle", () => {
    expect(layout.strategy).toBe("ring");
    expect(layout.ring).not.toBeNull();
    const { cx, cy } = layout.ring!;
    const radii = index.roots.map((g) => {
      const r = layout.groups[g];
      return Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy);
    });
    expect(radii).toHaveLength(9);
    for (const radius of radii) expect(Math.abs(radius - radii[0])).toBeLessThan(EPS);
    expect(radii[0]).toBeGreaterThan(0);
    expectNoOverlapAmongSiblings(layout, index);
    expectChildrenInsideParent(layout, index);
    expectNodesDisjointAndInWorld(layout);
  });

  it("draws the 36 global links, each leaving group a's rim on the side that faces b", () => {
    const globals = cablesOf(layout, "global");
    expect(globals).toHaveLength(36);
    const rect = (id: string) => layout.groups[index.groupIndexOf.get(id) as number];
    const onRim = (r: Rect, x: number, y: number) => {
      const onX = Math.abs(x - r.x) < EPS || Math.abs(x - (r.x + r.w)) < EPS;
      const onY = Math.abs(y - r.y) < EPS || Math.abs(y - (r.y + r.h)) < EPS;
      const withinX = x >= r.x - EPS && x <= r.x + r.w + EPS;
      const withinY = y >= r.y - EPS && y <= r.y + r.h + EPS;
      return (onX && withinY) || (onY && withinX);
    };
    const centre = (r: Rect) => [r.x + r.w / 2, r.y + r.h / 2];
    for (const cable of globals) {
      const a = rect(cable.from);
      const b = rect(cable.to);
      expect(onRim(a, cable.x1, cable.y1)).toBe(true);
      expect(onRim(b, cable.x2, cable.y2)).toBe(true);
      const [ax, ay] = centre(a);
      const [bx, by] = centre(b);
      expect(Math.hypot(cable.x1 - bx, cable.y1 - by)).toBeLessThan(Math.hypot(ax - bx, ay - by));
      expect(Math.hypot(cable.x2 - ax, cable.y2 - ay)).toBeLessThan(Math.hypot(ax - bx, ay - by));
      // Bowed towards the ring centre: the control point is nearer to it than the chord's middle.
      const { cx, cy } = layout.ring!;
      expect(cable.ctrl).toBeDefined();
      const mid = [(cable.x1 + cable.x2) / 2, (cable.y1 + cable.y2) / 2];
      expect(Math.hypot(cable.ctrl![0] - cx, cable.ctrl![1] - cy)).toBeLessThan(
        Math.hypot(mid[0] - cx, mid[1] - cy),
      );
    }
    // Eight links leave every group, each from its own spot on the rim.
    for (let g = 1; g <= 9; g++) {
      const ends = globals
        .filter((c) => c.from === `cell${g}` || c.to === `cell${g}`)
        .map((c) =>
          (c.from === `cell${g}` ? [c.x1, c.y1] : [c.x2, c.y2]).map((v) => v.toFixed(4)).join(","),
        );
      expect(ends).toHaveLength(8);
      expect(new Set(ends).size).toBe(8);
    }
  });

  it("draws no uplinks when none are declared", () => {
    expect(cablesOf(layout, "uplink")).toHaveLength(0);
  });

  it("merges a link listed twice into one cable with the multiplicity added up", () => {
    const doubled = layoutFabric({
      index,
      hint: "dragonfly",
      links: [
        { a: "cell1", b: "cell2", kind: "global", mult: 2 },
        { a: "cell2", b: "cell1", kind: "global", mult: 3 },
      ],
    });
    const globals = cablesOf(doubled, "global");
    expect(globals).toHaveLength(1);
    expect(globals[0].mult).toBe(5);
  });
});

describe("the dfly fixture: one root over 16 groups, global links between the groups", () => {
  const fabric = fixture("dfly.json");
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric({
    index,
    hint: fabric.layout_hint,
    links: fabric.links,
  });

  it("rings the root's children, not the root", () => {
    expect(index.roots).toHaveLength(1);
    expect(layout.strategy).toBe("ring");
    expect(layout.tiles).toHaveLength(16);
    expect(layout.roots).toEqual(layout.tiles);
    for (const g of layout.tiles) expect(index.groups[g].level).toBe(1);
    // The root itself is not drawn.
    expect(layout.groups[index.roots[0]].placed).toBe(false);
  });

  it("puts the 16 group centres on one circle", () => {
    const { cx, cy } = layout.ring!;
    const radii = layout.tiles.map((g) => {
      const r = layout.groups[g];
      return Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy);
    });
    expect(radii).toHaveLength(16);
    for (const radius of radii) expect(Math.abs(radius - radii[0])).toBeLessThan(EPS);
    expectNodesDisjointAndInWorld(layout);
  });

  it("draws one global cable per pair of groups: 120", () => {
    const globals = cablesOf(layout, "global");
    expect(globals).toHaveLength(120);
    const pairs = new Set(globals.map((c) => [c.from, c.to].sort().join("|")));
    expect(pairs.size).toBe(120);
  });

  it("routes every global curve around the ring centre: no point of it enters another group", () => {
    const rects = layout.tiles.map((g) => layout.groups[g]);
    const point = (c: LayoutCable, t: number): [number, number] => {
      const u = 1 - t;
      const [qx, qy] = c.ctrl!;
      return [
        u * u * c.x1 + 2 * u * t * qx + t * t * c.x2,
        u * u * c.y1 + 2 * u * t * qy + t * t * c.y2,
      ];
    };
    const within = (r: Rect, x: number, y: number) =>
      x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h;
    for (const cable of cablesOf(layout, "global")) {
      for (const g of rects) {
        if (g.id === cable.from || g.id === cable.to) continue;
        expect(within(g, cable.ctrl![0], cable.ctrl![1]), `ctrl of ${cable.from}-${cable.to}`).toBe(
          false,
        );
        for (let s = 0; s <= 24; s++) {
          const [x, y] = point(cable, s / 24);
          if (within(g, x, y)) throw new Error(`${cable.from}-${cable.to} runs through ${g.id}`);
        }
      }
    }
  });

  it("bows a link between neighbours shallowly and keeps a link across the ring near the centre", () => {
    const { cx, cy, r } = layout.ring!;
    const depth = (c: LayoutCable) => {
      // How far the middle of the curve is from the chord's middle, over the chord's length.
      const mx = 0.25 * c.x1 + 0.25 * c.x2 + 0.5 * c.ctrl![0];
      const my = 0.25 * c.y1 + 0.25 * c.y2 + 0.5 * c.ctrl![1];
      const chord = Math.hypot(c.x2 - c.x1, c.y2 - c.y1);
      return Math.hypot(mx - (c.x1 + c.x2) / 2, my - (c.y1 + c.y2) / 2) / chord;
    };
    for (const cable of cablesOf(layout, "global")) {
      // A curve never bulges more than a third of its own length, so it never loops back.
      expect(depth(cable)).toBeLessThanOrEqual(0.34);
      // And it stays inside the ring.
      for (const t of [0.25, 0.5, 0.75]) {
        const u = 1 - t;
        const x = u * u * cable.x1 + 2 * u * t * cable.ctrl![0] + t * t * cable.x2;
        const y = u * u * cable.y1 + 2 * u * t * cable.ctrl![1] + t * t * cable.y2;
        expect(Math.hypot(x - cx, y - cy)).toBeLessThan(r);
      }
    }
  });

  it("hits a group at machine level and a node at leaf level", () => {
    const first = layout.groups[layout.tiles[0]];
    const x = first.x + first.w / 2;
    const y = first.y + first.h / 2;
    expect(hitTest(layout, x, y, "machine")).toEqual({ kind: "group", group: layout.tiles[0] });
    expect(hitTest(layout, layout.nodeX[0], layout.nodeY[0], "leaf")).toEqual({
      kind: "node",
      node: 0,
    });
  });
});

describe("a 4 x 4 x 2 torus", () => {
  const hosts = Array.from({ length: 32 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);
  const fabric: Fabric = {
    fabric_version: 1,
    source: "synthetic",
    levels: [{ index: 0, name: "all" }],
    groups: [{ id: "all", level: 0, parent: null, hosts: "t[01-32]", count: 32 }],
    profiles: [],
    hosts: "t[01-32]",
    unplaced: "",
    notes: [],
    hash: "torus",
  };
  const at: Record<string, number[]> = {};
  hosts.forEach((name, i) => {
    at[name] = [i % 4, Math.floor(i / 4) % 4, Math.floor(i / 16)];
  });
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric({
    index,
    hint: "torus",
    coords: { dims: [4, 4, 2], wrap: true, at },
  });

  it("picks the lattice strategy and puts the nodes on a grid, one plane per z", () => {
    expect(layout.strategy).toBe("lattice");
    expect(layout.panels).toHaveLength(2);
    expectNodesDisjointAndInWorld(layout);
    const node = (x: number, y: number, z: number) =>
      index.indexOf.get(hosts[x + 4 * y + 16 * z]) as number;
    // Equal pitch along x and along y inside a plane, and planes side by side with a gap.
    const px = layout.nodeX[node(1, 0, 0)] - layout.nodeX[node(0, 0, 0)];
    const py = layout.nodeY[node(0, 1, 0)] - layout.nodeY[node(0, 0, 0)];
    expect(px).toBeGreaterThan(1);
    expect(py).toBeGreaterThan(1);
    for (let i = 0; i < 3; i++) {
      expect(layout.nodeX[node(i + 1, 2, 1)] - layout.nodeX[node(i, 2, 1)]).toBeCloseTo(px, 4);
      expect(layout.nodeY[node(2, i + 1, 1)] - layout.nodeY[node(2, i, 1)]).toBeCloseTo(py, 4);
    }
    expect(layout.nodeY[node(3, 3, 1)]).toBeCloseTo(layout.nodeY[node(3, 3, 0)], 4);
    expect(layout.nodeX[node(0, 0, 1)]).toBeGreaterThan(layout.nodeX[node(3, 0, 0)] + 1);
    // Every node is inside its plane's panel.
    hosts.forEach((name, i) => {
      const n = index.indexOf.get(name) as number;
      const panel = layout.panels[Math.floor(i / 16)];
      expect(inside(nodeRect(layout, n), panel, 1e-3)).toBe(true);
    });
    // Lattice nodes hang off no switch bar.
    expect(nodeCable(layout, 0)).toBeNull();
  });

  it("draws neighbour cables along each dimension and marks the wrap ones", () => {
    const torus = cablesOf(layout, "torus");
    const plain = torus.filter((c) => !c.wrap);
    const wraps = torus.filter((c) => c.wrap);
    // 3 x 4 x 2 along x, 4 x 3 x 2 along y, 4 x 4 x 1 along z.
    expect(plain).toHaveLength(24 + 24 + 16);
    expect(plain.filter((c) => c.dim === 0)).toHaveLength(24);
    expect(plain.filter((c) => c.dim === 1)).toHaveLength(24);
    expect(plain.filter((c) => c.dim === 2)).toHaveLength(16);
    // Wrap along x and y (4 > 2) in both planes; none along z (2 planes: it would double a cable).
    expect(wraps).toHaveLength(8 + 8);
    expect(wraps.filter((c) => c.dim === 2)).toHaveLength(0);
    const coordOf = (name: string) => at[name];
    for (const cable of wraps) {
      const a = coordOf(cable.from);
      const b = coordOf(cable.to);
      const dim = cable.dim as number;
      expect([a[dim], b[dim]].sort()).toEqual([0, 3]);
      for (let d = 0; d < 3; d++) if (d !== dim) expect(a[d]).toBe(b[d]);
    }
    for (const cable of plain) {
      const a = coordOf(cable.from);
      const b = coordOf(cable.to);
      const dim = cable.dim as number;
      expect(Math.abs(a[dim] - b[dim])).toBe(1);
    }
  });

  it("keeps a node cable's ends on the two nodes it joins", () => {
    const cable = cablesOf(layout, "torus").find(
      (c) => c.from === "t01" && c.to === "t02",
    ) as LayoutCable;
    const a = index.indexOf.get("t01") as number;
    const b = index.indexOf.get("t02") as number;
    expect(cable.x1).toBeCloseTo(layout.nodeX[a], 4);
    expect(cable.y1).toBeCloseTo(layout.nodeY[a], 4);
    expect(cable.x2).toBeCloseTo(layout.nodeX[b], 4);
    expect(cable.y2).toBeCloseTo(layout.nodeY[b], 4);
  });

  it("does not wrap a dimension when the fabric says there is no wrap", () => {
    const flatLattice = layoutFabric({ index, coords: { dims: [4, 4, 2], wrap: false, at } });
    expect(cablesOf(flatLattice, "torus").filter((c) => c.wrap)).toHaveLength(0);
  });

  it("puts hosts without coordinates in a strip under the planes", () => {
    const partial = { ...at };
    delete partial.t05;
    const result = layoutFabric({ index, coords: { dims: [4, 4, 2], wrap: true, at: partial } });
    const loose = index.indexOf.get("t05") as number;
    const lowest = Math.max(...result.panels.map((p) => p.y + p.h));
    expect(result.nodeY[loose]).toBeGreaterThan(lowest);
    expectNodesDisjointAndInWorld(result);
  });
});

describe("hit test and box query", () => {
  const index = buildFabricIndex(fixture("cells23.json"));
  const layout = layoutFabric({ index });
  const leaf0 = layout.groups[index.leafOf[0]];

  it("returns the node under a point at the leaf level, and the leaf on its bar", () => {
    const hit = hitTest(layout, layout.nodeX[5], layout.nodeY[5], "leaf");
    expect(hit).toEqual({ kind: "node", node: 5 });
    const bar = leaf0.bar as Rect;
    expect(hitTest(layout, bar.x + bar.w / 2, bar.y + bar.h / 2, "leaf")).toEqual({
      kind: "leaf",
      group: index.leafOf[0],
    });
  });

  it("returns the whole leaf at the cell level", () => {
    expect(hitTest(layout, leaf0.x + leaf0.w / 2, leaf0.y + leaf0.h - 0.1, "cell")).toEqual({
      kind: "leaf",
      group: index.leafOf[0],
    });
  });

  it("returns the cell tile at the machine level", () => {
    const cell = index.groupIndexOf.get("cell003") as number;
    const rect = layout.groups[cell];
    expect(hitTest(layout, rect.x + rect.w / 2, rect.y + rect.h / 2, "machine")).toEqual({
      kind: "group",
      group: cell,
    });
  });

  it("returns a switch bar's group at the cell level", () => {
    const cell = index.groupIndexOf.get("cell003") as number;
    const bar = layout.groups[cell].bar as Rect;
    expect(hitTest(layout, bar.x + bar.w / 2, bar.y + bar.h / 2, "cell")).toEqual({
      kind: "group",
      group: cell,
    });
  });

  it("returns null in the gaps: between leaves, between cells, between nodes and outside the world", () => {
    const first = index.groups[index.groupIndexOf.get("cell001") as number].children;
    const a = layout.groups[first[0]];
    const b = layout.groups[first[1]];
    // Same row: the strip between two neighbouring leaves.
    expect(a.y).toBeCloseTo(b.y, 6);
    const gapX = (a.x + a.w + b.x) / 2;
    expect(b.x - (a.x + a.w)).toBeGreaterThan(0.5);
    const gapY = a.y + a.h / 2;
    expect(hitTest(layout, gapX, gapY, "leaf")).toBeNull();
    expect(hitTest(layout, gapX, gapY, "cell")).toBeNull();

    const c1 = layout.groups[index.groupIndexOf.get("cell001") as number];
    const c2 = layout.groups[index.groupIndexOf.get("cell002") as number];
    const between =
      c1.x + c1.w < c2.x
        ? (c1.x + c1.w + c2.x) / 2
        : c2.x + c2.w < c1.x
          ? (c2.x + c2.w + c1.x) / 2
          : null;
    if (between !== null) expect(hitTest(layout, between, c1.y + c1.h / 2, "machine")).toBeNull();

    // Between two nodes inside one leaf: on neither node nor bar.
    const k0 = layout.leafNodes[leaf0.nodeStart];
    const k1 = layout.leafNodes[leaf0.nodeStart + 1];
    expect(layout.nodeY[k0]).toBeCloseTo(layout.nodeY[k1], 4);
    const midX = (layout.nodeX[k0] + layout.nodeX[k1]) / 2;
    expect(hitTest(layout, midX, layout.nodeY[k0], "leaf")).toBeNull();

    expect(hitTest(layout, -5, -5, "leaf")).toBeNull();
    expect(hitTest(layout, layout.world.w + 5, layout.world.h + 5, "machine")).toBeNull();
  });

  it("finds nodes of a lattice at every level", () => {
    const fabric = fixture("lab4.json");
    const small = buildFabricIndex(fabric);
    const at: Record<string, number[]> = {
      lab01: [0, 0],
      lab02: [1, 0],
      lab03: [0, 1],
      lab04: [1, 1],
    };
    const lattice = layoutFabric({ index: small, coords: { dims: [2, 2], wrap: false, at } });
    expect(lattice.strategy).toBe("lattice");
    for (const lod of ["machine", "cell", "leaf"] as const) {
      expect(hitTest(lattice, lattice.nodeX[3], lattice.nodeY[3], lod)).toEqual({
        kind: "node",
        node: 3,
      });
    }
    expect(hitTest(lattice, -3, -3, "leaf")).toBeNull();
  });

  it("queryBox returns the nodes whose centre is inside the box, in ascending order", () => {
    const box = queryBox(layout, leaf0.x, leaf0.y, leaf0.x + leaf0.w, leaf0.y + leaf0.h);
    expect(box).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Corners given in any order.
    expect(queryBox(layout, leaf0.x + leaf0.w, leaf0.y + leaf0.h, leaf0.x, leaf0.y)).toEqual(box);
    expect(queryBox(layout, 0, 0, layout.world.w, layout.world.h)).toHaveLength(4248);
    const bar = leaf0.bar as Rect;
    expect(queryBox(layout, bar.x, bar.y, bar.x + bar.w, bar.y + bar.h)).toEqual([]);
  });
});

describe("levels of detail", () => {
  const layout = layoutFabric({ index: buildFabricIndex(fixture("cells23.json")) });
  const scales = [0.001, 0.05, 0.3, 0.9, 1.2, 2, 3, 4, 6, 20, 100];
  const rank = { machine: 0, cell: 1, leaf: 2 } as const;

  it("climbs machine, cell, leaf as the zoom grows and never goes back", () => {
    const ranks = scales.map((s) => rank[lodAt(layout, s)]);
    expect(ranks[0]).toBe(0);
    expect(ranks[ranks.length - 1]).toBe(2);
    expect(ranks).toContain(1);
    for (let i = 1; i < ranks.length; i++) expect(ranks[i]).toBeGreaterThanOrEqual(ranks[i - 1]);
    expect(layout.lod.cell).toBeLessThanOrEqual(layout.lod.leaf);
    expect(lodAt(layout, layout.lod.cell)).not.toBe("machine");
    expect(lodAt(layout, layout.lod.leaf)).toBe("leaf");
  });

  it("says which layers each level draws", () => {
    expect(layersAt("machine")).toMatchObject({
      tiles: true,
      leaves: false,
      uplinks: false,
      nodes: false,
    });
    expect(layersAt("cell")).toMatchObject({
      tiles: false,
      leaves: true,
      uplinks: true,
      nodes: false,
      ports: false,
      nodeCables: false,
    });
    expect(layersAt("leaf")).toMatchObject({
      leaves: true,
      uplinks: true,
      nodes: true,
      ports: true,
      nodeCables: true,
    });
  });

  it("lists the tiles drawn at machine level: the cells under the top", () => {
    expect(layout.tiles).toHaveLength(23);
  });
});

describe("the 50k budget", () => {
  const fabric = makeFabric(
    Array.from({ length: 250 }, () => Array.from({ length: 20 }, () => 10)),
    true,
  );
  const index = buildFabricIndex(fabric);

  it("lays out 250 cells x 20 leaves x 10 nodes in under 450 ms, nodes in typed arrays", () => {
    layoutFabric({ index }); // warm the JIT: the budget is for the steady state of the page
    const start = performance.now();
    const layout = layoutFabric({ index });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(450);
    expect(layout.nodeCount).toBe(50000);
    for (const array of [layout.nodeX, layout.nodeY, layout.portX, layout.portY]) {
      expect(array).toBeInstanceOf(Float32Array);
      expect(array.length).toBe(50000);
    }
    expect(layout.leafNodes).toBeInstanceOf(Int32Array);
    // Groups and cable lists stay plain arrays of thousands, never one entry per node.
    expect(layout.groups).toHaveLength(5251);
    expect(layout.cables.length).toBe(5250);
    expect(layout.world.w / layout.world.h).toBeGreaterThan(0.5);
    expect(layout.world.w / layout.world.h).toBeLessThan(3);
  });
});

describe("a top switch over cells of very different sizes", () => {
  // hidden7k is shaped like a real cluster: three cells of 2160 nodes, seven of 160 nodes and one
  // login leaf, all under one top switch.
  const layout = layoutFabric(inputFor(fixture("hidden7k.json"), { hint: "tree" }));
  const cellRects = layout.groups.filter((g) => g.level === 1 && g.placed);

  it("puts the small cells side by side in one row instead of three to a row", () => {
    const small = cellRects.slice(3);
    expect(small).toHaveLength(7);
    expect(new Set(small.map((g) => g.y.toFixed(3))).size).toBe(1);
  });

  it("keeps the order and never overlaps two cells", () => {
    for (let a = 0; a < cellRects.length; a++) {
      for (let b = a + 1; b < cellRects.length; b++) {
        expect(overlap(cellRects[a], cellRects[b]), `${a} and ${b}`).toBe(false);
      }
    }
    const ys = cellRects.map((g) => g.y);
    expect(ys).toEqual([...ys].sort((p, q) => p - q));
  });

  it("wastes less than a third of the world's area", () => {
    const used = cellRects.reduce((sum, g) => sum + g.w * g.h, 0);
    expect(used / (layout.world.w * layout.world.h)).toBeGreaterThan(0.67);
  });
});
