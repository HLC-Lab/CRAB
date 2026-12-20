/**
 * The top of a documented tree as a band: its switch groups as labelled blocks with their glyphs,
 * above the bar the islands' uplinks reach. Any number of groups (one block for a plain spine
 * layer, five for MareNostrum's core), and a fabric that documents no top switch has no band.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { coreBand, glyphCentres, switchRow } from "@/lib/fabricPhysical";

function physical7k(): Fabric {
  const url = new URL("./../fixtures/fabric/physical7k.json", import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
}

function laidOut(fabric: Fabric) {
  const index = buildFabricIndex(fabric);
  const layout = layoutFabric(layoutInputOf(fabric, index));
  return { index, layout, root: layout.roots[0] };
}

/** physical7k with its top kind made of `groups` groups of switches. */
function withTopGroups(groups: number | null): Fabric {
  const fabric = physical7k();
  const top = fabric.physical!.kinds.find((k) => k.name === "core")!;
  top.switch_groups = groups;
  return fabric;
}

/** A two-level tree: two leaves under one spine layer of four switches (no islands, no core). */
function fatTree(): Fabric {
  return {
    fabric_version: 1,
    source: "slurm-topology",
    layout_hint: "tree",
    levels: [
      { index: 0, name: "leaf" },
      { index: 1, name: "spine" },
    ],
    groups: [
      { id: "leafA", level: 0, parent: "top", hosts: "n[1-4]", count: 4, physical: 0 },
      { id: "leafB", level: 0, parent: "top", hosts: "n[5-8]", count: 4, physical: 0 },
      { id: "top", level: 1, parent: null, hosts: "n[1-8]", count: 8, physical: 1 },
    ],
    profiles: [],
    hosts: "n[1-8]",
    unplaced: "",
    notes: [],
    links: [],
    coords: null,
    physical: {
      source: "test",
      kinds: [
        { name: "leaf", level: 0, groups: "leaf[A-B]", switches: 1 },
        { name: "spine", level: 1, groups: "top", switches: 4, model: "Q-2" },
      ],
    },
    hash: "x",
  } as unknown as Fabric;
}

describe.each([1, 3, 5])("the core band of a top kind with %i group(s) of switches", (groups) => {
  const { index, layout, root } = laidOut(withTopGroups(groups));
  const band = coreBand(layout, index, root)!;

  it("has one labelled block per group, in order, apart, inside the band", () => {
    expect(band).not.toBeNull();
    expect(band.blocks).toHaveLength(groups);
    for (let i = 0; i < groups; i += 1) {
      const b = band.blocks[i];
      expect(b.x).toBeGreaterThanOrEqual(band.x);
      expect(b.x + b.w).toBeLessThanOrEqual(band.x + band.w);
      if (i > 0) expect(b.x).toBeGreaterThan(band.blocks[i - 1].x + band.blocks[i - 1].w);
    }
    expect(band.blocks.reduce((n, b) => n + b.count, 0)).toBe(45);
  });

  it("names each group by its kind and its switch count", () => {
    if (groups === 1) {
      expect(band.blocks[0].label).toBe("core · 45 switches");
    } else {
      band.blocks.forEach((b, i) => {
        expect(b.label).toBe(`core group ${i + 1} · ${b.count} switches`);
      });
    }
  });

  it("says its facts in a title: the kind, the count, the groups", () => {
    expect(band.title).toContain("core");
    expect(band.title).toContain("45 switches");
    if (groups > 1) expect(band.title).toContain(`${groups} groups`);
  });

  it("sits above the top switch bar, which the uplinks reach, and holds the glyph row", () => {
    const bar = layout.groups[root].bar!;
    expect(band.y + band.h).toBeLessThanOrEqual(bar.y);
    const row = switchRow(layout, index, root)!;
    expect(row.y).toBeGreaterThan(band.y);
    expect(row.y).toBeLessThan(band.y + band.h);
    for (const x of glyphCentres(row)) {
      expect(band.blocks.some((b) => x >= b.x && x <= b.x + b.w)).toBe(true);
    }
  });

  it("makes the world taller than the same fabric would be without a band", () => {
    expect(layout.groups[root].bar!.y - layout.groups[root].y).toBeGreaterThan(10);
  });
});

describe("the core band of other fabrics", () => {
  it("is one block for a spine layer with no groups, with the model in the title", () => {
    const { index, layout, root } = laidOut(fatTree());
    const band = coreBand(layout, index, root)!;
    expect(band.blocks).toHaveLength(1);
    expect(band.blocks[0].label).toBe("spine · 4 switches");
    expect(band.title).toContain("Q-2");
  });

  it("is absent when the preset documents nothing", () => {
    const fabric = physical7k();
    delete (fabric as { physical?: unknown }).physical;
    fabric.groups.forEach((g) => delete (g as { physical?: number }).physical);
    const { index, layout, root } = laidOut(fabric);
    expect(coreBand(layout, index, root)).toBeNull();
  });

  it("is absent for a group that is not the top", () => {
    const { index, layout } = laidOut(physical7k());
    const island = index.groupIndexOf.get("spine01")!;
    expect(coreBand(layout, index, island)).toBeNull();
  });
});

describe("the machine layout grouped by kind", () => {
  const { index, layout, root } = laidOut(physical7k());
  const rect = (id: string) => layout.groups[index.groupIndexOf.get(id)!];
  const gpu = ["spine04", "spine05", "spine06", "spine07", "spine08", "spine09", "spine10"];
  const cpu = ["spine01", "spine02", "spine03"];

  it("puts every island of a kind in one row, and the kinds in rows of their own", () => {
    const gpuY = new Set(gpu.map((id) => rect(id).y.toFixed(3)));
    const cpuY = new Set(cpu.map((id) => rect(id).y.toFixed(3)));
    expect(gpuY.size).toBe(1);
    expect(cpuY.size).toBe(1);
    expect([...gpuY][0]).not.toBe([...cpuY][0]);
  });

  it("gives a group that no documented kind describes a block of its own", () => {
    const other = rect("sw161");
    for (const id of [...gpu, ...cpu]) {
      const g = rect(id);
      const apart = other.y >= g.y + g.h || other.y + other.h <= g.y;
      expect(apart, id).toBe(true);
    }
  });

  it("names each block with its kind and how many it holds, above its row", () => {
    const sections = layout.sections.filter((s) => s.group === root);
    expect(sections.map((s) => s.label).sort()).toEqual([
      "CPU island · 3",
      "GPU island · 7",
      "other · 1",
    ]);
    const of = (label: string) => sections.find((s) => s.label === label)!;
    expect(of("GPU island · 7").y + of("GPU island · 7").h).toBeLessThanOrEqual(rect("spine04").y);
    expect(of("CPU island · 3").y + of("CPU island · 3").h).toBeLessThanOrEqual(rect("spine01").y);
    expect(of("other · 1").y + of("other · 1").h).toBeLessThanOrEqual(rect("sw161").y);
  });

  it("draws no block headings for a fabric that documents nothing", () => {
    const fabric = physical7k();
    delete (fabric as { physical?: unknown }).physical;
    fabric.groups.forEach((g) => delete (g as { physical?: number }).physical);
    expect(laidOut(fabric).layout.sections).toEqual([]);
  });

  it("draws none when all the kids are of one kind", () => {
    expect(laidOut(fatTree()).layout.sections).toEqual([]);
  });
});
