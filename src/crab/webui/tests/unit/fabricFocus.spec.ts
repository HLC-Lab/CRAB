/**
 * Which links a selection or a hover lights, and the island-to-core wiring they run along, on
 * `physical7k` (a core of 5 groups of switches, 3 CPU islands and 7 GPU islands).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { coreLinkText, coreWiring, hitCoreLink } from "@/lib/fabricCoreWiring";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { hoverFocus, selectionFocus } from "@/lib/fabricFocus";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { cacheOf } from "@/lib/fabricMapHit";
import { NodeSelection } from "@/lib/selection";

function setup(name: string) {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
  const index = buildFabricIndex(fabric);
  return { index, layout: layoutFabric(layoutInputOf(fabric, index)) };
}

const s = setup("physical7k");
const group = (id: string) => s.index.groupIndexOf.get(id) as number;
const cache = cacheOf(s.layout, s.index);

function selectionOf(...ranges: [number, number][]): NodeSelection {
  const selection = new NodeSelection(s.index.hosts.length);
  for (const [a, b] of ranges) selection.addRange(a, b);
  return selection;
}

describe("the wiring from the islands to the core", () => {
  const links = coreWiring(s.layout, s.index);

  it("has one link per island per core group", () => {
    // 3 CPU and 7 GPU islands, 5 core groups.
    expect(links).toHaveLength(10 * 5);
    const islands = s.index.groups[group("core")].children.filter(
      (g) => s.index.groups[g].level > 0,
    );
    expect(islands).toHaveLength(10);
    for (const island of islands) {
      expect(links.filter((l) => l.island === island).map((l) => l.block)).toEqual([0, 1, 2, 3, 4]);
    }
  });

  it("spreads an island's uplinks evenly over the core groups", () => {
    const cpu = links.find((l) => l.island === group("spine01"))!;
    const gpu = links.find((l) => l.island === group("spine04"))!;
    expect([cpu.count, cpu.gbps, cpu.blocks]).toEqual([72, 400, 5]);
    expect([gpu.count, gpu.gbps, gpu.blocks]).toEqual([32, 400, 5]);
    expect(coreLinkText(cpu)).toBe("72 × 400 Gb/s to core group 1");
  });

  it("starts at the island's uplink and ends under the middle of that core group's switches", () => {
    const island = group("spine04");
    const up = s.layout.cables[cache.uplinkOf[island]];
    const mine = links.filter((l) => l.island === island);
    for (const l of mine) {
      expect([l.x1, l.y1]).toEqual([up.x1, up.y1]);
      expect(l.y2).toBeLessThan(l.y1);
    }
    // Left to right, one core group after the other.
    const xs = mine.map((l) => l.x2);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("is empty when the fabric documents no network", () => {
    const plain = setup("cells23");
    expect(coreWiring(plain.layout, plain.index)).toEqual([]);
  });

  it("finds a link by a point on its line, and nothing far from every line", () => {
    const l = links[7];
    const mid = { x: (l.x1 + l.x2) / 2, y: (l.y1 + l.y2) / 2 };
    const at = hitCoreLink(s.layout, s.index, mid.x, mid.y, 0.5);
    expect(links[at].island === l.island || at === 7).toBe(true);
    expect(hitCoreLink(s.layout, s.index, -50, -50, 0.5)).toBe(-1);
  });
});

describe("the links a selection lights", () => {
  it("lights nothing for an empty selection", () => {
    expect(selectionFocus(s.layout, s.index, selectionOf())).toBeNull();
    expect(selectionFocus(s.layout, s.index, null)).toBeNull();
  });

  it("lights an island's leaf uplinks, its own uplink and its links to every core group", () => {
    const island = group("spine04");
    const [a, b] = s.index.groups[island].ranges[0];
    const focus = selectionFocus(s.layout, s.index, selectionOf([a, b]))!;
    expect(focus.source).toBe("selection");
    const leaves = s.index.groups[island].children;
    const lit = [...focus.cables].reduce((n, v) => n + v, 0);
    expect(lit).toBe(leaves.length + 1);
    for (const leaf of leaves) expect(focus.cables[cache.uplinkOf[leaf]]).toBe(1);
    expect(focus.cables[cache.uplinkOf[island]]).toBe(1);
    const links = coreWiring(s.layout, s.index);
    links.forEach((l, i) => expect(focus.links[i], `link ${i}`).toBe(l.island === island ? 1 : 0));
    // Another island's leaves stay dim.
    expect(focus.cables[cache.uplinkOf[s.index.groups[group("spine05")].children[0]]]).toBe(0);
  });

  it("lights a leaf's uplink and the way from its island to the core", () => {
    const leaf = group("sw091");
    const [a, b] = s.index.groups[leaf].ranges[0];
    const focus = selectionFocus(s.layout, s.index, selectionOf([a, b]))!;
    const island = s.index.groups[leaf].parent;
    expect(focus.cables[cache.uplinkOf[leaf]]).toBe(1);
    expect(focus.cables[cache.uplinkOf[island]]).toBe(1);
    expect([...focus.cables].reduce((n, v) => n + v, 0)).toBe(2);
    const links = coreWiring(s.layout, s.index);
    expect(links.filter((_, i) => focus.links[i] === 1).every((l) => l.island === island)).toBe(
      true,
    );
    expect([...focus.links].reduce((n, v) => n + v, 0)).toBe(5);
  });

  it("lights the way up of one node, and only its leaf", () => {
    const node = s.index.indexOf.get("node6481") as number;
    const focus = selectionFocus(s.layout, s.index, selectionOf([node, node + 1]))!;
    const leaf = s.index.leafOf[node];
    expect(focus.groups[leaf]).toBe(1);
    expect(focus.cables[cache.uplinkOf[leaf]]).toBe(1);
    expect([...focus.cables].reduce((n, v) => n + v, 0)).toBe(2);
  });

  it("is the same object while the selection does not change, and a new one when it does", () => {
    const selection = selectionOf([0, 72]);
    const first = selectionFocus(s.layout, s.index, selection);
    expect(selectionFocus(s.layout, s.index, selection)).toBe(first);
    selection.addRange(72, 144);
    expect(selectionFocus(s.layout, s.index, selection)).not.toBe(first);
  });
});

describe("the preview of a hover", () => {
  it("lights a hovered node's way up, and says which node", () => {
    const node = s.index.indexOf.get("node6481") as number;
    const focus = hoverFocus(s.layout, s.index, { kind: "node", node })!;
    expect(focus.source).toBe("hover");
    expect(focus.node).toBe(node);
    expect(focus.cables[cache.uplinkOf[s.index.leafOf[node]]]).toBe(1);
  });

  it("lights a hovered island's leaves and its links, not another island's", () => {
    const island = group("spine04");
    const focus = hoverFocus(s.layout, s.index, { kind: "group", group: island })!;
    for (const leaf of s.index.groups[island].children) {
      expect(focus.cables[cache.uplinkOf[leaf]]).toBe(1);
    }
    expect(focus.cables[cache.uplinkOf[s.index.groups[group("spine05")].children[0]]]).toBe(0);
  });

  it("lights the island of a hovered core link", () => {
    const links = coreWiring(s.layout, s.index);
    const at = links.findIndex((l) => l.island === group("spine02") && l.block === 3);
    const focus = hoverFocus(s.layout, s.index, { kind: "bundle", link: at })!;
    expect(focus.cables[cache.uplinkOf[group("spine02")]]).toBe(1);
    links.forEach((l, i) => expect(focus.links[i]).toBe(l.island === group("spine02") ? 1 : 0));
  });

  it("is null with no hover", () => {
    expect(hoverFocus(s.layout, s.index, null)).toBeNull();
  });
});
