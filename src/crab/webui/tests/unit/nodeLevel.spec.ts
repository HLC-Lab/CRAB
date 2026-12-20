/**
 * The node level of the map: a node's interior drawn in the map's own area, under its leaf switch.
 * The model of a documented node (the preset's `topology`, no probe), the layout with a leaf bar
 * on top and a cable per NIC port (Ethernet drawn apart), and the zoom path and the transitions
 * map -> leaf -> node -> back. Pure: no DOM.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, NodeDetailAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  levelCrumbs,
  nextLevel,
  nodeCrumbs,
  nodeLevelOf,
  type MapLevel,
} from "@/lib/fabricNodeLevel";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { FabricMapController, NODE_ENTER_K, type MapListener } from "@/lib/fabricMapController";
import { boxesOverlap, buildNodeModel, layoutNode } from "@/lib/nodeLayout";

function read<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const DOC = read<NodeDetailAnswer>("node-documented.json");
const LIVE = read<NodeDetailAnswer>("node-live.json");
const phys = read<{ fabric: Fabric }>("physical7k.json").fabric;
const index = buildFabricIndex(phys);

describe("a documented node", () => {
  const model = buildNodeModel(DOC, { leaf: "leaf 4.1" });

  it("is documented, not probed, and says so instead of asking for a probe", () => {
    expect(model.documented).toBe(true);
    expect(model.hasProbe).toBe(false);
    expect(model.missing.join(" ")).not.toContain("No probe yet");
  });

  it("has its four GPUs, its NIC cards and its four NUMA domains from the preset", () => {
    expect(model.gpus).toHaveLength(4);
    expect(model.nics.length).toBeGreaterThanOrEqual(4);
    expect(model.domains).toHaveLength(4);
    expect(model.domainsKnown).toBe(true);
  });

  it("does not invent NVLinks or sockets it was not told", () => {
    // The preset's description lists them (see nodeDocumented.spec.ts); one without does not.
    const bare = structuredClone(DOC);
    const topology = bare.topology as Record<string, unknown>;
    for (const key of ["cpu", "memory", "gpu_info", "gpu_links", "disks"]) delete topology[key];
    const plain = buildNodeModel(bare, { leaf: "leaf 4.1" });
    expect(plain.nvPairs).toHaveLength(0);
    expect(plain.nvswitch).toBeNull();
    expect(plain.sockets).toHaveLength(0);
  });

  it("is not documented when a probe exists", () => {
    expect(buildNodeModel(LIVE).documented).toBe(false);
  });
});

describe("the layout with a leaf bar", () => {
  const model = buildNodeModel(DOC, { leaf: "leaf 4.1" });
  const plain = layoutNode(model);
  const level = layoutNode(model, { leafBar: true });

  it("is the old layout without the option", () => {
    expect(plain.leafBar).toBeNull();
    expect(layoutNode(model).chassis).toEqual(plain.chassis);
  });

  it("puts the leaf switch as a bar above the chassis", () => {
    expect(level.leafBar).not.toBeNull();
    const bar = level.leafBar!;
    expect(bar.leaf.y + bar.leaf.h).toBeLessThan(level.chassis.y);
    expect(level.chassis.y).toBeGreaterThan(plain.chassis.y);
    expect(level.height).toBeGreaterThan(plain.height);
  });

  it("runs each InfiniBand port's cable to the leaf bar, labelled with its rate", () => {
    const bar = level.leafBar!;
    const ib = level.stubs.filter((s) => s.layer === "ib");
    expect(ib).toHaveLength(4);
    for (const s of ib) {
      expect(s.y1).toBeCloseTo(bar.leaf.y + bar.leaf.h, 5);
      expect(s.x).toBeGreaterThanOrEqual(bar.leaf.x);
      expect(s.x).toBeLessThanOrEqual(bar.leaf.x + bar.leaf.w);
      expect(s.label).toBe("200 Gb/s IB");
    }
  });

  it("draws the Ethernet port apart, to a box of its own and not to the InfiniBand leaf", () => {
    const bar = level.leafBar!;
    expect(bar.ethernet).toHaveLength(1);
    const box = bar.ethernet[0];
    const eth = level.stubs.filter((s) => s.layer === "eth");
    expect(eth).toHaveLength(1);
    expect(eth[0].label).toBe("25 Gb/s Eth");
    expect(eth[0].y1).toBeCloseTo(box.y + box.h, 5);
    expect(eth[0].x).toBeGreaterThanOrEqual(box.x);
    expect(eth[0].x).toBeLessThanOrEqual(box.x + box.w);
    expect(boxesOverlap(bar.leaf, box)).toBe(false);
    expect(box.y).toBeGreaterThan(bar.leaf.y + bar.leaf.h);
    expect(box.y + box.h).toBeLessThan(level.chassis.y);
    // No InfiniBand cable runs through the Ethernet box.
    for (const s of level.stubs.filter((x) => x.layer === "ib")) {
      expect(s.x < box.x || s.x > box.x + box.w).toBe(true);
    }
  });

  it("keeps every label clear of the boxes and of the other labels", () => {
    const boxes = level.leafBar!.ethernet;
    const labels = level.stubs.map((s) => ({ x: s.x - 40, y: s.labelY - 9, w: 80, h: 12 }));
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        expect(boxesOverlap(labels[i], labels[j]), `${i} ${j}`).toBe(false);
      }
      for (const box of boxes) expect(boxesOverlap(labels[i], box), `${i}`).toBe(false);
      expect(boxesOverlap(labels[i], level.leafBar!.leaf)).toBe(false);
    }
  });

  it("has no Ethernet box when no port is Ethernet", () => {
    const live = layoutNode(buildNodeModel(LIVE), { leafBar: true });
    expect(live.leafBar!.ethernet).toHaveLength(0);
  });
});

describe("the path and the levels", () => {
  const host = index.hosts[index.groups[index.groupIndexOf.get("sw091") as number].ranges[0][0]];

  it("names the groups on the way down to a node, ending at the node", () => {
    const labels = nodeCrumbs(index, host, null).map((c) => c.label);
    expect(labels).toEqual(["GPU island 4", "leaf 4.1", host]);
  });

  it("puts the node last in the path while the node level is open", () => {
    const zoomed = nodeCrumbs(index, host, null).slice(0, 1);
    expect(levelCrumbs(zoomed, null, index, null).map((c) => c.label)).toEqual(["GPU island 4"]);
    expect(levelCrumbs(zoomed, host, index, null).map((c) => c.label)).toEqual([
      "GPU island 4",
      "leaf 4.1",
      host,
    ]);
  });

  it("walks map -> node -> map, and out through a crumb", () => {
    let level: MapLevel = { kind: "map" };
    level = nextLevel(level, { type: "enter", host });
    expect(level).toEqual({ kind: "node", host });
    expect(nodeLevelOf(level)).toBe(host);
    level = nextLevel(level, { type: "leave" });
    expect(level).toEqual({ kind: "map" });
    expect(nodeLevelOf(level)).toBeNull();
    // Esc on the map level changes nothing; a crumb leaves the node and says where to zoom.
    expect(nextLevel(level, { type: "leave" })).toEqual({ kind: "map" });
    const inNode = nextLevel(level, { type: "enter", host });
    expect(nextLevel(inNode, { type: "crumb", group: 7 })).toEqual({ kind: "map", zoom: 7 });
    expect(nextLevel(inNode, { type: "crumb", group: null })).toEqual({ kind: "map", zoom: null });
    // Entering another node replaces the open one.
    expect(nextLevel(inNode, { type: "enter", host: "other" })).toEqual({
      kind: "node",
      host: "other",
    });
  });
});

describe("zooming right in on a node opens it", () => {
  const layout = layoutFabric(layoutInputOf(phys, index));
  function rig() {
    const opened: number[] = [];
    const listener: MapListener = {
      invalidate: () => {},
      select: () => {},
      hover: () => {},
      openNode: (n) => opened.push(n),
    };
    const ctl = new FabricMapController(layout, index, null, listener, () => true);
    ctl.setSize(1440, 900);
    return { ctl, opened };
  }
  const node = index.groups[index.groupIndexOf.get("sw091") as number].ranges[0][0];
  const pointer = (x: number, y: number) => ({
    x,
    y,
    id: 1,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
  });

  /** A view with node `node` under the pixel (700, 450) at scale `k`. */
  function centre(ctl: FabricMapController, k: number) {
    ctl.view = { k, x: 700 - layout.nodeX[node] * k, y: 450 - layout.nodeY[node] * k };
  }

  it("does so once a node is that close and the wheel still goes in", () => {
    const { ctl, opened } = rig();
    centre(ctl, NODE_ENTER_K - 10);
    ctl.pointerMove(pointer(700, 450));
    ctl.wheel(pointer(700, 450), -100, 0);
    expect(ctl.view.k).toBeGreaterThanOrEqual(NODE_ENTER_K);
    expect(opened).toEqual([node]);
  });

  it("does not while the node is smaller, nor on a wheel going out", () => {
    const { ctl, opened } = rig();
    centre(ctl, 30);
    ctl.pointerMove(pointer(700, 450));
    ctl.wheel(pointer(700, 450), -100, 0);
    expect(opened).toEqual([]);
    centre(ctl, NODE_ENTER_K + 10);
    ctl.pointerMove(pointer(700, 450));
    ctl.wheel(pointer(700, 450), 100, 0);
    expect(opened).toEqual([]);
  });
});
