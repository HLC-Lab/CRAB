/**
 * The hover card of a node: the documented node links and the preset's note read as one line,
 * with a separator, never run together ("4 × 200 Gb/sone per GPU").
 */
import { describe, expect, it } from "vitest";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { describeNode } from "@/lib/fabricMapCard";
import { kindOfGroup, nodeLinkRows } from "@/lib/fabricPhysical";
import { fixtureFabric } from "./sceneHelpers";

const fabric = fixtureFabric("physical7k");
const index = buildFabricIndex(fabric);

function firstNodeOfKind(name: string): number {
  for (let n = 0; n < index.hosts.length; n++) {
    const leaf = index.leafOf[n];
    if (leaf >= 0 && kindOfGroup(index, leaf)?.name === name) return n;
  }
  throw new Error(`no node of kind ${name}`);
}

describe("the node links row of a node card", () => {
  it("joins the value and the preset's note with a separator", () => {
    const gpu = describeNode(index, null, null, firstNodeOfKind("GPU leaf"), null);
    const row = gpu.rows.find((r) => r.label === "node links");
    expect(row).toBeDefined();
    expect(row!.value).toBe("4 × 200 Gb/s · one per GPU");
    expect(row!.muted).toBeUndefined();
  });

  it("keeps a shared card's own note and adds the preset's after the separator", () => {
    const cpu = describeNode(index, null, null, firstNodeOfKind("CPU leaf"), null);
    const row = cpu.rows.find((r) => r.label === "node links");
    expect(row!.value).toBe("200 Gb/s, card shared by 2 nodes · one card per two-node tray");
  });

  it("a kind with no note reads as before", () => {
    const rows = nodeLinkRows(index, firstNodeOfKind("GPU leaf"));
    expect(rows).toHaveLength(1);
    expect(rows[0].value).not.toMatch(/Gb\/s[a-z]/);
  });
});
