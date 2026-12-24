/**
 * The documented network (`fabric_physical`) on the map: the kind of each group, the names and facts
 * a tile and a leaf carry, the rows of switch glyphs (the spines of an island, the core's groups),
 * the fan of a leaf's uplink bundle, and the words of the hover cards. Pure: no canvas. Without
 * `physical` every name, card and layout is what it was.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { describeTarget, layoutInputOf } from "@/lib/fabricMapCard";
import { groupLabel, groupTitle } from "@/lib/fabricNames";
import {
  contentionOf,
  fanWindow,
  fitLine,
  glyphCentres,
  leafFacts,
  networkTag,
  nodeLinksText,
  physicalFacts,
  switchRow,
  upLinksText,
} from "@/lib/fabricPhysical";

function read(name: string): Fabric {
  const url = new URL(`./../fixtures/fabric/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

const phys = read("physical7k");
const index = buildFabricIndex(phys);
const layout = layoutFabric(layoutInputOf(phys, index));
const at = (id: string) => index.groupIndexOf.get(id) as number;

describe("the kind of each group", () => {
  it("indexes the documented kinds and the kind of every group", () => {
    expect(index.physical).toBeTruthy();
    expect(index.physical!.kinds.map((k) => k.name)).toEqual([
      "CPU leaf",
      "GPU leaf",
      "CPU island",
      "GPU island",
      "core",
    ]);
    expect(index.physical!.kindOf[at("sw001")]).toBe(0);
    expect(index.physical!.kindOf[at("sw091")]).toBe(1);
    expect(index.physical!.kindOf[at("spine01")]).toBe(2);
    expect(index.physical!.kindOf[at("spine04")]).toBe(3);
    expect(index.physical!.kindOf[at("core")]).toBe(4);
  });

  it("leaves a group the preset does not describe without a kind", () => {
    const bare = phys.groups.find((g) => g.level === 0 && g.physical == null)!;
    expect(index.physical!.kindOf[at(bare.id)]).toBe(-1);
  });

  it("has no physical index when the fabric documents nothing", () => {
    const plain = buildFabricIndex(read("cells23"));
    expect(plain.physical ?? null).toBeNull();
  });
});

describe("names", () => {
  it("names an island by its kind and its place among the groups of its level", () => {
    expect(groupLabel(index, at("spine04"))).toBe("GPU island 4");
    expect(groupLabel(index, at("spine01"))).toBe("CPU island 1");
    expect(groupTitle(index, at("spine10"))).toBe("GPU island 10");
  });

  it("keeps the leaf names", () => {
    expect(groupLabel(index, at("sw091"))).toMatch(/^leaf 4\.1$/);
  });

  it("is unchanged without physical", () => {
    const plain = read("cells23");
    const i = buildFabricIndex(plain);
    expect(groupLabel(i, 1)).toBe(groupLabel(i, 1));
    expect(
      i.groups.some((_, g) => /island/.test(groupLabel(i, g))),
      "no kind names",
    ).toBe(false);
  });
});

describe("facts", () => {
  it("says the spines and the contention to the parent on an island's tile", () => {
    expect(physicalFacts(index, at("spine04"))).toBe("8 spines · 2:1 to core");
    expect(physicalFacts(index, at("spine01"))).toBe("18 spines · 3:2 to core");
  });

  it("says nothing for a group without a kind", () => {
    const bare = phys.groups.find((g) => g.level === 0 && g.physical == null)!;
    expect(physicalFacts(index, at(bare.id))).toBe("");
    expect(leafFacts(index, at(bare.id))).toBe("");
  });

  it("says nodes, node links and uplinks in a leaf's header", () => {
    const g = at("sw091");
    const nodes = index.groups[g].count;
    expect(leafFacts(index, g)).toBe(`${nodes} nodes · 4 × 200 Gb/s each · 32 × 400 Gb/s up`);
  });

  it("writes a node's links, shared cards included", () => {
    expect(nodeLinksText({ count: 4, gbps: 200 })).toBe("4 × 200 Gb/s");
    expect(nodeLinksText({ count: 1, gbps: 100, shared_by: 2 })).toBe(
      "100 Gb/s, card shared by 2 nodes",
    );
    expect(upLinksText({ count: 32, gbps: 400 })).toBe("32 × 400 Gb/s");
  });

  it("takes the contention the preset wrote, else works it out from the links", () => {
    expect(contentionOf(index, at("spine04"))).toBe("2:1");
    // 16 nodes x 4 x 200 down, 32 x 400 up.
    expect(contentionOf(index, at("sw091"))).toBe("1:1");
    // 72 nodes, one 200 card per two nodes, 18 x 400 up.
    expect(contentionOf(index, at("sw001"))).toBe("1:1");
    expect(contentionOf(index, at("core"))).toBeNull();
  });
});

describe("the rows of switches", () => {
  it("draws one glyph per spine along the top of an island", () => {
    const g = at("spine04");
    const row = switchRow(layout, index, g)!;
    expect(row.count).toBe(8);
    expect(row.groups).toBe(1);
    const xs = glyphCentres(row);
    expect(xs).toHaveLength(8);
    const rect = layout.groups[g];
    for (const x of xs) {
      expect(x).toBeGreaterThan(rect.x);
      expect(x).toBeLessThan(rect.x + rect.w);
    }
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    expect(glyphCentres(row)).toEqual(xs);
  });

  it("draws the core as five groups of nine", () => {
    const row = switchRow(layout, index, at("core"))!;
    expect(row.count).toBe(45);
    expect(row.groups).toBe(5);
    const xs = glyphCentres(row);
    expect(xs).toHaveLength(45);
    const within = xs[1] - xs[0];
    const across = xs[9] - xs[8];
    expect(across).toBeGreaterThan(within * 1.5);
  });

  it("has no row for a leaf, a group without a kind, or a fabric without physical", () => {
    expect(switchRow(layout, index, at("sw091"))).toBeNull();
    const plain = read("cells23");
    const i = buildFabricIndex(plain);
    const l = layoutFabric(layoutInputOf(plain, i));
    for (let g = 0; g < i.groups.length; g++) expect(switchRow(l, i, g)).toBeNull();
  });

  it("fans a leaf's bundle to the spines around it", () => {
    const row = switchRow(layout, index, at("spine04"))!;
    const left = fanWindow(row, row.x);
    const right = fanWindow(row, row.x + row.w);
    const middle = fanWindow(row, row.x + row.w / 2);
    expect(left).toEqual([0, 1, 2, 3, 4, 5]);
    expect(right).toEqual([2, 3, 4, 5, 6, 7]);
    expect(middle).toHaveLength(6);
    expect(middle[0]).toBeGreaterThan(0);
    expect(middle[5]).toBeLessThan(7);
    // Fewer spines than the fan is wide: every spine.
    expect(fanWindow({ ...row, count: 3 }, row.x)).toEqual([0, 1, 2]);
  });
});

describe("labels that fit", () => {
  it("takes the longest option that fits, else none", () => {
    const fits = (room: number) => (s: string) => s.length * 7 <= room;
    const options = ["GPU island 4 · 8 spines · 2:1 to core", "GPU island 4"];
    expect(fitLine(options, fits(400))).toBe(options[0]);
    expect(fitLine(options, fits(100))).toBe(options[1]);
    expect(fitLine(options, fits(40))).toBeNull();
  });
});

describe("the source tag", () => {
  it("names the documented network, the Slurm tree, or nothing", () => {
    expect(networkTag(index)).toBe("Network from: site documentation");
    const slurm = buildFabricIndex(read("cells23"));
    expect(networkTag(slurm)).toBe("Network from: Slurm");
    expect(networkTag(buildFabricIndex(read("lab4")))).toBeNull();
  });
});

describe("the hover cards", () => {
  it("names a leaf's uplink bundle with its spines, links and contention", () => {
    const g = at("sw091");
    const cable = layout.cables.findIndex((c) => c.kind === "uplink" && c.from === "sw091");
    const card = describeTarget(index, layout, null, null, { kind: "cable", cable });
    expect(card.title).toBe(`${groupLabel(index, g)} → 8 spines`);
    expect(card.subtitle).toBe("32 × 400 Gb/s, 1:1");
  });

  it("names an island's uplink to the core", () => {
    const cable = layout.cables.findIndex((c) => c.kind === "uplink" && c.from === "spine04");
    const card = describeTarget(index, layout, null, null, { kind: "cable", cable });
    expect(card.title).toBe("GPU island 4 → core");
    expect(card.subtitle).toBe("160 × 400 Gb/s, 2:1");
  });

  it("says a node's links on its card", () => {
    const node = index.groups[at("sw091")].ranges[0][0];
    const card = describeTarget(index, layout, null, null, { kind: "node", node });
    expect(card.rows.find((r) => r.label === "node links")?.value).toBe(
      "4 × 200 Gb/s · one per GPU",
    );
  });

  it("says a leaf without a kind has no documented facts", () => {
    const bare = phys.groups.find((g) => g.level === 0 && g.physical == null)!;
    const card = describeTarget(index, layout, null, null, { kind: "leaf", group: at(bare.id) });
    expect(card.rows.find((r) => r.label === "network")?.value).toBe("no documented facts");
  });

  it("leaves a plain fabric's cards as they were", () => {
    const plain = read("cells23");
    const i = buildFabricIndex(plain);
    const l = layoutFabric(layoutInputOf(plain, i));
    const card = describeTarget(i, l, null, null, { kind: "leaf", group: 1 });
    expect(card.rows.some((r) => r.label === "network")).toBe(false);
  });
});
