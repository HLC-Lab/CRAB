// Selection to layout: turn node sets picked on the fabric into the `layout` block the engine
// reads under `global_options.layout` (core/allocation/layout.py, ADR-050). Pure: no Vue, no
// fetch, no store; the input is the `FabricIndex` and plain node-index arrays.
//
// One set can be written four ways, strongest first:
//   leaf    every node is on one leaf: `{nodes, switch: <label>}`
//   within  the nodes share one switch one level above the leaves (a cell): `{nodes, within: "near"}`
//   pin     the exact hosts: `{nodes, hosts: [...]}` (ties the file to this cluster)
//   count   only the number of nodes: `{nodes}` (placement is dropped)
// Labels are abstract (`switch1`, `switch2`, ...) so the file stays portable. A shared vector
// file, tests/fixtures/layout_from_selection.json, is resolved by the engine's own tests.

import type { FabricIndex } from "@/lib/fabricIndex";

export type Form = "leaf" | "within" | "pin" | "count";

export interface SetInput {
  name: string;
  /** Node indices of the set (order and duplicates do not matter). */
  nodes: number[];
  form: Form;
}

export interface LayoutFromSets {
  /** The raw object the engine reads under `global_options.layout`. */
  layout: Record<string, unknown>;
  /** Short plain sentences, one per fact the user must know. */
  notes: string[];
}

/** Node indices ascending and without duplicates. */
function normalized(nodes: number[]): number[] {
  return [...new Set(nodes)].sort((a, b) => a - b);
}

/**
 * The cell of a leaf: its parent group when that is one level above the leaves, else -1. A leaf with
 * no parent, or one that hangs straight under a higher switch (a login leaf under the top, with no
 * level-1 switch of its own), is in no cell, so "within one cell" is never offered for it.
 */
function cellOf(index: FabricIndex, leaf: number): number {
  const parent = index.groups[leaf].parent;
  return parent !== -1 && index.groups[parent].level === 1 ? parent : -1;
}

/** How many different cells the fabric's leaves sit under (a leaf in no cell is not a cell). */
function cellCount(index: FabricIndex): number {
  const cells = new Set<number>();
  index.groups.forEach((group, g) => {
    const cell = group.level === 0 && group.count > 0 ? cellOf(index, g) : -1;
    if (cell !== -1) cells.add(cell);
  });
  return cells.size;
}

/** The forms a node set can be written as, strongest first; an empty set has none. */
export function availableForms(index: FabricIndex, nodes: number[]): Form[] {
  const set = normalized(nodes);
  if (set.length === 0) return [];
  const leaves = new Set<number>();
  for (const node of set) leaves.add(index.leafOf[node]);
  if (leaves.has(-1)) return ["pin", "count"];
  if (leaves.size === 1) return ["leaf", "pin", "count"];
  const cells = new Set<number>();
  for (const leaf of leaves) cells.add(cellOf(index, leaf));
  if (cells.size === 1 && !cells.has(-1) && cellCount(index) > 1) return ["within", "pin", "count"];
  return ["pin", "count"];
}

/** A leaf group's chain: itself, then its parents up to the top (`TopologyFacts.chains`). */
function leafChain(index: FabricIndex, leaf: number): number[] {
  const chain: number[] = [];
  let group = leaf;
  while (group !== -1) {
    chain.push(group);
    group = index.groups[group].parent;
  }
  return chain;
}

/** Python `_chain_distance`: the first position where two chains agree, else the longer length. */
function chainDistance(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) return i;
  }
  return Math.max(a.length, b.length);
}

const MAX_DISTANCE = new WeakMap<FabricIndex, number>();

/** The largest distance between two leaves that have nodes (`TopologyFacts.max_distance`). */
function maxLeafDistance(index: FabricIndex): number {
  const known = MAX_DISTANCE.get(index);
  if (known !== undefined) return known;
  const chains: number[][] = [];
  index.groups.forEach((group, g) => {
    if (group.level === 0 && group.count > 0) chains.push(leafChain(index, g));
  });
  let best = 0;
  for (let i = 0; i < chains.length; i++) {
    for (let j = i + 1; j < chains.length; j++) {
      best = Math.max(best, chainDistance(chains[i], chains[j]));
    }
  }
  MAX_DISTANCE.set(index, best);
  return best;
}

/**
 * Write the layout for sets of nodes, each in the form chosen for it. Groups keep the given names
 * and order. Throws when a set is empty, a form is not allowed for its set, or two sets share a node.
 */
export function layoutFromSets(index: FabricIndex, sets: SetInput[]): LayoutFromSets {
  const owner = new Map<number, string>();
  const prepared = sets.map((item) => {
    const nodes = normalized(item.nodes);
    if (nodes.length === 0) throw new Error(`set "${item.name}" has no nodes`);
    for (const node of nodes) {
      const other = owner.get(node);
      if (other !== undefined) {
        throw new Error(`sets "${other}" and "${item.name}" share node ${index.hosts[node]}`);
      }
      owner.set(node, item.name);
    }
    if (!availableForms(index, nodes).includes(item.form)) {
      throw new Error(`set "${item.name}" cannot use ${item.form}`);
    }
    return { name: item.name, nodes, form: item.form };
  });

  const groups: Record<string, Record<string, unknown>> = {};
  const switches: Record<string, { from: string; distance: "near" | "far" }> = {};
  const notes: string[] = [];
  const labelOfLeaf = new Map<number, string>();
  const leafOfLabel: number[] = [];

  for (const item of prepared) {
    const group: Record<string, unknown> = { nodes: item.nodes.length };
    if (item.form === "leaf") {
      const leaf = index.leafOf[item.nodes[0]];
      let label = labelOfLeaf.get(leaf);
      if (label === undefined) {
        leafOfLabel.push(leaf);
        label = `switch${leafOfLabel.length}`;
        labelOfLeaf.set(leaf, label);
      }
      group.switch = label;
    } else if (item.form === "within") {
      group.within = "near";
    } else if (item.form === "pin") {
      group.hosts = item.nodes.map((node) => index.hosts[node]);
      notes.push(`Group "${item.name}" pins these hosts, so the file only works on this cluster.`);
    } else {
      notes.push(`Group "${item.name}" keeps only the node count: its placement is dropped.`);
    }
    groups[item.name] = group;
  }

  // Every label after the first is tied to switch1 by the distance between their leaves.
  if (leafOfLabel.length > 1) {
    const first = leafChain(index, leafOfLabel[0]);
    const largest = maxLeafDistance(index);
    for (let i = 1; i < leafOfLabel.length; i++) {
      const distance = chainDistance(first, leafChain(index, leafOfLabel[i]));
      if (distance === 1) switches[`switch${i + 1}`] = { from: "switch1", distance: "near" };
      else if (distance === largest && distance >= 2)
        switches[`switch${i + 1}`] = { from: "switch1", distance: "far" };
      else
        notes.push(
          `The distance between switch1 and switch${i + 1} cannot be written as near or far, so no rule is written for it.`,
        );
    }
  }

  const layout: Record<string, unknown> = { groups };
  if (Object.keys(switches).length > 0) layout.switches = switches;
  return { layout, notes };
}
