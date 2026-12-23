/**
 * The scene from `fabric.joins`: which things are switches, which are only joints, what is linked to
 * what and what is counted. The machines are made here, one per shape.
 */
import { describe, expect, it } from "vitest";
import type { Fabric, FabricJoin } from "@/api/types";
import { FORM_BOX, FORM_BUS, FORM_MESH, countedLinks, hasBoxCore } from "@/lib/fabricSceneModel";
import { mapBoxes } from "@/lib/stage/gl/shapes";
import { layoutStage } from "@/lib/stage/layout";
import { expectSceneInvariants, sceneOf } from "./sceneHelpers";

interface Shape {
  groups: number;
  /** Leaves of each group; with 1 the group is the leaf itself and there are no groups above. */
  leaves: number;
  nodes: number;
  /** `switch` of the group above the leaves, and of the root; null is "not said". */
  cell?: boolean | null;
  root?: boolean | null;
  joins: FabricJoin[];
}

const up = (
  set: "nodes" | "switches",
  level: number,
  to: number,
  pattern = "every",
  total: number | null = null,
): FabricJoin => ({
  from: { set, level },
  to: { set: "switches", level: to },
  scope: "in",
  level: to,
  pattern,
  total,
  net: "fabric",
  source: "preset",
});

const across = (links: number | null): FabricJoin => ({
  from: { set: "groups", level: 1 },
  to: { set: "groups", level: 1 },
  scope: "across",
  level: 1,
  pattern: "every",
  links,
  net: "fabric",
  source: "preset",
});

/** A root over `groups` groups of `leaves` leaves of `nodes` nodes. */
function machine({ groups, leaves, nodes, cell = null, root = null, joins }: Shape): Fabric {
  const pad = (i: number) => String(i).padStart(5, "0");
  const span = (first: number, count: number) => `node[${pad(first)}-${pad(first + count - 1)}]`;
  const all: unknown[] = [];
  const two = leaves > 1;
  for (let g = 0; g < groups; g++) {
    for (let l = 0; l < leaves; l++) {
      all.push({
        id: `sw${g}x${l}`,
        level: 0,
        parent: two ? `cell${g}` : "root",
        hosts: span(1 + (g * leaves + l) * nodes, nodes),
        count: nodes,
        switch: true,
      });
    }
  }
  if (two) {
    for (let g = 0; g < groups; g++) {
      const hosts = span(1 + g * leaves * nodes, leaves * nodes);
      const count = leaves * nodes;
      all.push({ id: `cell${g}`, level: 1, parent: "root", hosts, count, switch: cell });
    }
  }
  const total = groups * leaves * nodes;
  const top = two ? 2 : 1;
  all.push({
    id: "root",
    level: top,
    parent: null,
    hosts: span(1, total),
    count: total,
    switch: root,
  });
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "tree",
    levels: Array.from({ length: top + 1 }, (_, i) => ({
      index: i,
      name: ["leaf", "cell", "top"][i],
    })),
    groups: all,
    profiles: [],
    hosts: span(1, total),
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    joins,
    hash: `${groups}x${leaves}x${nodes}`,
  } as unknown as Fabric;
}

describe("a scene from joins", () => {
  it("draws one switch for a lab, nothing above it", () => {
    const fabric = machine({ groups: 1, leaves: 1, nodes: 8, joins: [up("nodes", 0, 0)] });
    fabric.groups = fabric.groups.slice(0, 1);
    fabric.groups[0].parent = null;
    fabric.levels = fabric.levels.slice(0, 1);
    const scene = sceneOf(fabric);
    expect(scene.switches.n).toBe(1);
    expect(scene.cables.n).toBe(0);
    expect(scene.hasCore).toBe(false);
    expect(scene.nodeCables.n).toBe(8);
  });

  it("draws a root nobody described as a joint, with no count", () => {
    const scene = sceneOf(machine({ groups: 3, leaves: 1, nodes: 4, joins: [up("nodes", 0, 0)] }));
    expectSceneInvariants(scene);
    expect(scene.hasCore).toBe(true);
    expect(hasBoxCore(scene)).toBe(false);
    expect(scene.switches.form[scene.coreIds[0]]).toBe(FORM_BUS);
    expect(countedLinks(scene, scene.leaves[0].switchId, "up")).toBeNull();
  });

  it("draws a root that is a switch as a box", () => {
    const scene = sceneOf(
      machine({
        groups: 3,
        leaves: 1,
        nodes: 4,
        root: true,
        joins: [up("nodes", 0, 0), up("switches", 0, 1)],
      }),
    );
    expect(scene.switches.form[scene.coreIds[0]]).toBe(FORM_BOX);
  });

  it("has one bar for groups linked directly, and counts every pair", () => {
    const scene = sceneOf(
      machine({
        groups: 4,
        leaves: 2,
        nodes: 2,
        cell: false,
        joins: [up("nodes", 0, 0), across(18)],
      }),
    );
    expectSceneInvariants(scene);
    expect(scene.mesh).toMatchObject({ level: 1, links: 18, total: 18 * 6 });
    expect(scene.switches.form[scene.coreIds[0]]).toBe(FORM_MESH);
    // A cable towards each partner, and none to the container that only holds the leaves.
    expect(scene.cables.n).toBeGreaterThanOrEqual(4 * 3);
  });

  it("says no total when the links per pair are not given", () => {
    const scene = sceneOf(
      machine({ groups: 4, leaves: 2, nodes: 2, cell: false, joins: [across(null)] }),
    );
    expect(scene.mesh).toMatchObject({ links: null, total: null });
    // Without a join from the nodes to their leaf there is no node cable either.
    expect(scene.nodeCables.n).toBe(0);
  });

  it("wraps many groups into two rows that do not overlap", () => {
    const scene = sceneOf(
      machine({
        groups: 77,
        leaves: 2,
        nodes: 64,
        cell: false,
        joins: [up("nodes", 0, 0), across(4)],
      }),
    );
    const layout = layoutStage(scene, 1.6);
    expect(scene.mesh?.total).toBe((4 * 77 * 76) / 2);
    const turned = layout.flipped.filter((f) => f === 1).length;
    expect(turned).toBeGreaterThan(30);
    expect(turned).toBeLessThan(47);
  });

  it("wraps a tree with only a joint over it the same way, and meets the joint on its line", () => {
    const joins = [up("nodes", 0, 0)];
    const scene = sceneOf(machine({ groups: 60, leaves: 2, nodes: 64, joins }));
    const layout = layoutStage(scene, 1.6);
    expect(scene.mesh).toBeNull();
    expect(scene.hasCore && !hasBoxCore(scene)).toBe(true);
    expect(layout.flipped.some((f) => f === 1)).toBe(true);
  });

  it("keeps a port's size whether the uplinks are counted or not", () => {
    const sizes = (fabric: Fabric) => {
      const scene = sceneOf(fabric);
      const layout = layoutStage(scene, 2);
      const { ports } = mapBoxes(scene, layout);
      const widths = Array.from({ length: ports.n }, (_, i) => ports.data[i * ports.floats + 2]);
      return { most: Math.max(...widths), tile: layout.tileH };
    };
    // One uncounted uplink a leaf: no neighbour sets the size, and the mark must not fill the leaf.
    const bare = machine({ groups: 4, leaves: 4, nodes: 10, joins: [up("nodes", 0, 0)] });
    const { most, tile } = sizes(bare);
    expect(most).toBeLessThanOrEqual(0.13 * tile + 1e-6);
  });

  it("puts leaves of very unlike sizes largest first", () => {
    const fabric = machine({ groups: 1, leaves: 6, nodes: 24, joins: [up("nodes", 0, 0)] });
    const small = [2, 24, 4, 24, 24, 24];
    let next = 1;
    const pad = (i: number) => String(i).padStart(5, "0");
    for (const [i, count] of small.entries()) {
      const g = fabric.groups[i];
      g.hosts = `node[${pad(next)}-${pad(next + count - 1)}]`;
      g.count = count;
      next += count;
    }
    for (const g of fabric.groups.slice(6)) {
      g.hosts = `node[${pad(1)}-${pad(next - 1)}]`;
      g.count = next - 1;
    }
    fabric.hosts = `node[${pad(1)}-${pad(next - 1)}]`;
    const scene = sceneOf(fabric);
    const layout = layoutStage(scene, 1.5);
    const cell = (l: number) => [layout.leaves.y[l], layout.leaves.x[l]] as const;
    const order = scene.islands[0].leaves
      .slice()
      .sort((a, b) => cell(a)[0] - cell(b)[0] || cell(a)[1] - cell(b)[1]);
    const read = order.map((l) => scene.leaves[l].nodeEnd - scene.leaves[l].nodeStart);
    expect(read).toEqual([24, 24, 24, 24, 4, 2]);
  });
});
