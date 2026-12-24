// The cables of a node: measured wins over documented, rates are listed and never averaged, and the
// map draws as many lines as there are cables.
import { describe, expect, it } from "vitest";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { nodeLinkRows } from "@/lib/fabricPhysical";
import { cablesOfNode, cablesSummary, hostsUnder, ratesText } from "@/lib/nodeCables";
import { dropLines } from "@/lib/stage/gl/bundles";
import { pathPoints } from "@/lib/stage/gl/curve";
import { linksOf } from "@/lib/stage/face";
import { fabricLayer } from "@/lib/nodeWiring";
import type { NodeModel } from "@/lib/nodeLayout";
import { layoutStage } from "@/lib/stage/layout";
import type { Fabric, FabricNetworkPorts } from "@/api/types";
import { fixtureFabric, sceneOf } from "./sceneHelpers";

const measured = (gbps: (number | null)[], note?: string): FabricNetworkPorts => ({
  count: gbps.length,
  gbps,
  host: "node0001",
  probed_at: "2026-03-01T10:00:00Z",
  ...(note === undefined ? {} : { note }),
});

/** The fixture fabric with every profile measured as `ports`. */
function withPorts(name: string, ports: FabricNetworkPorts): Fabric {
  const fabric = fixtureFabric(name);
  return { ...fabric, profiles: fabric.profiles.map((p) => ({ ...p, network_ports: ports })) };
}

describe("cables of a node", () => {
  it("are the measured ports, over what the preset documents", () => {
    const documented = buildFabricIndex(fixtureFabric("physical7k"));
    const said = cablesOfNode(documented, 0);
    expect(said.source).toBe("documented");
    const index = buildFabricIndex(withPorts("physical7k", measured([100, 100, 100, 100])));
    expect(cablesOfNode(index, 0)).toMatchObject({
      source: "measured",
      gbps: [100, 100, 100, 100],
    });
  });

  it("are not known where nobody measured or documented them", () => {
    const index = buildFabricIndex({ ...fixtureFabric("dept31"), physical: undefined });
    expect(cablesOfNode(index, 0)).toMatchObject({ source: null, gbps: [] });
    expect(nodeLinkRows(index, 0)).toEqual([]);
  });

  it("list rates that differ, never a mean", () => {
    expect(ratesText([100, 100, 100, 100])).toBe("4 × 100 Gb/s");
    expect(ratesText([200])).toBe("200 Gb/s");
    expect(ratesText([200, 200, 25])).toBe("2 × 200 + 25 Gb/s");
    expect(ratesText([200, null])).toBe("200 Gb/s + 1 cable");
    expect(ratesText([null, null])).toBe("2 cables");
  });

  it("say measured on the cards, with what the preset says differently", () => {
    const ports = measured([100, 100], "the preset says 4 × 200 Gb/s");
    const index = buildFabricIndex(withPorts("physical7k", ports));
    expect(nodeLinkRows(index, 0)).toEqual([
      { label: "node links", value: expect.stringMatching(/^2 × 100 Gb\/s.* · measured$/) },
      { label: "note", value: "the preset says 4 × 200 Gb/s" },
    ]);
    const leaf = index.leafOf[0];
    expect(cablesSummary(index, hostsUnder(index, leaf))).toContain("2 × 100 Gb/s");
    expect(cablesSummary(index, hostsUnder(index, leaf))).toContain("measured");
  });

  it("draw as many lines on the map as the node has cables", () => {
    for (const n of [1, 4]) {
      const scene = sceneOf(withPorts("physical7k", measured(Array(n).fill(100))));
      const lines = dropLines(scene, layoutStage(scene, 2.4));
      const per = new Map<number, number>();
      lines.node.forEach((node) => node >= 0 && per.set(node, (per.get(node) ?? 0) + 1));
      expect(per.size).toBe(scene.nodeCables.n);
      expect(new Set(per.values())).toEqual(new Set([n]));
    }
  });
});

describe("a cable at its port", () => {
  const win = { w: 3000, h: 800 };

  it("arrives straight along the port's axis, however flat its run", () => {
    // Much wider than tall, both ways up, with and without a tray to go down.
    for (const rise of [120, -120]) {
      const a: [number, number] = [100.5, 400];
      const b: [number, number] = [2600.5, 400 + rise];
      for (const lane of [null, { x: 2500.5, y: 400 + rise / 2, turn: rise, sideways: false }]) {
        const points = pathPoints({ a, b, lane, stub: 12 }, win).map((s) => s.p);
        const [first, second] = points;
        const [last, before] = [points[points.length - 1], points[points.length - 2]];
        for (const [end, next] of [
          [first, second],
          [last, before],
        ]) {
          expect(next[0]).toBeCloseTo(end[0], 6);
          expect(Math.abs(next[1] - end[1])).toBeGreaterThanOrEqual(12 - 1e-6);
        }
        expect(first).toEqual(a);
        expect(last).toEqual(b);
      }
    }
  });

  it("enters a tile's side level, with a straight piece before the edge", () => {
    const lane = { x: 500, y: 200, turn: 90, sideways: true };
    const points = pathPoints({ a: [400, 100], b: [540, 260], lane, stub: 12 }, win).map(
      (s) => s.p,
    );
    const [before, last] = points.slice(-2);
    expect(last).toEqual([540, 260]);
    expect(before[1]).toBeCloseTo(last[1], 6);
    expect(last[0] - before[0]).toBeGreaterThan(10);
  });
});

describe("the high speed network of a node", () => {
  const model = (layers: string[]) =>
    ({
      nics: layers.map((layer, i) => ({
        ports: [{ dev: `c${i}:1`, layer, rateMbps: 200000, up: i === 0 ? false : true }],
      })),
    }) as unknown as NodeModel;

  it("is InfiniBand, or the Ethernet ports of a node with none", () => {
    expect(fabricLayer(model(["InfiniBand", "Ethernet"]))).toBe("InfiniBand");
    expect(fabricLayer(model(["Ethernet", "Ethernet"]))).toBe("Ethernet");
  });

  it("counts its active ports", () => {
    expect(linksOf(model(["InfiniBand", "InfiniBand", "Ethernet"]))).toEqual({ rates: [200] });
  });
});
