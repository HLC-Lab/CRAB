/**
 * The placement of a finished run: the layout record turned into rows and one summary line, and
 * the section that shows them (the SFC is rendered to a string through a throwaway Vite server,
 * as in FabricMap.spec.ts: the unit environment has no DOM).
 */
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobPlacement, PlacementGroup } from "@/api/types";
import { describePlacement, levelNamesOf, NO_FACTS } from "@/lib/placement";

/** One group with hosts node0001.. on the given [leaf, above] pairs, one pair per host. */
function group(
  name: string,
  request: PlacementGroup["requested"],
  hosts: [string, string | null, string | null][],
): PlacementGroup {
  return {
    name,
    requested: { nodes: null, share: null, switch: null, within: null, hosts: null, ...request },
    hosts: hosts.map(([host, switch_, above]) => ({ host, switch: switch_, above })),
  };
}

function record(groups: PlacementGroup[], extra: Partial<JobPlacement> = {}): JobPlacement {
  return { met: true, reasons: [], facts: "slurm", seed: null, groups, ...extra };
}

function numbered(count: number, leaf: string, above: string, from = 1) {
  return Array.from({ length: count }, (_, i): [string, string, string] => [
    `node${String(from + i).padStart(4, "0")}`,
    leaf,
    above,
  ]);
}

describe("describePlacement", () => {
  it("one group in one leaf", () => {
    const view = describePlacement(
      record([group("all", { nodes: 4, switch: "a" }, numbered(4, "leaf1", "cell1"))]),
    );
    expect(view.summary).toBe("4 nodes, 1 level 1 switch, 1 leaf, requested layout met");
    expect(view.rows).toEqual([
      {
        name: "all",
        requested: "4 nodes, switch a",
        hosts: "node[0001-0004]",
        count: 4,
        leaves: "leaf1",
        above: "cell1",
      },
    ]);
  });

  it("a group over 3 leaves in one cell, named by the fabric's levels", () => {
    const hosts = [
      ...numbered(16, "leaf1", "cell1", 1),
      ...numbered(16, "leaf2", "cell1", 17),
      ...numbered(16, "leaf3", "cell1", 33),
    ];
    const names = levelNamesOf([
      { index: 0, name: "leaf" },
      { index: 1, name: "cell" },
      { index: 2, name: "system" },
    ]);
    const view = describePlacement(
      record([group("job", { nodes: 48, within: "near" }, hosts)]),
      names,
    );
    expect(view.summary).toBe("48 nodes, 1 cell, 3 leaves, requested layout met");
    expect(view.rows[0].requested).toBe("48 nodes, within near");
    expect(view.rows[0].leaves).toBe("leaf[1-3]");
    expect(view.rows[0].above).toBe("cell1");
    expect(view.rows[0].hosts).toBe("node[0001-0048]");
  });

  it("two groups across cells count distinct leaves and level-1 switches", () => {
    const view = describePlacement(
      record([
        group("victim", { nodes: 3, switch: "a" }, numbered(3, "leaf1", "cell1", 1)),
        group("noise", { nodes: 3, switch: "b" }, [
          ["node0010", "leaf1", "cell1"],
          ["node0020", "leaf7", "cell2"],
          ["node0021", "leaf7", "cell2"],
        ]),
      ]),
      levelNamesOf([
        { index: 0, name: "leaf" },
        { index: 1, name: "cell" },
      ]),
    );
    expect(view.summary).toBe("6 nodes, 2 cells, 2 leaves, requested layout met");
    expect(view.rows[1].leaves).toBe("leaf[1,7]");
    expect(view.rows[1].above).toBe("cell[1-2]");
  });

  it("a pinned hosts group shows the pin as a hostlist", () => {
    const view = describePlacement(
      record([
        group("pinned", { nodes: 3, hosts: ["node0003", "node0001", "node0002"] }, [
          ["node0003", "leaf1", "cell1"],
          ["node0001", "leaf1", "cell1"],
          ["node0002", "leaf1", "cell1"],
        ]),
      ]),
    );
    expect(view.rows[0].requested).toBe("3 nodes, hosts node[0001-0003]");
  });

  it("a share group shows the percentage", () => {
    const view = describePlacement(
      record([group("rest", { share: 25 }, numbered(2, "leaf1", "cell1"))]),
    );
    expect(view.rows[0].requested).toBe("25% of the nodes");
  });

  it("an unmet record says so and carries the engine's reasons", () => {
    const reasons = ["group noise spans 2 switches one level above the leaves (cell1, cell2)"];
    const view = describePlacement(
      record(
        [
          group("noise", { nodes: 2, within: "near" }, [
            ["node0004", "leaf2", "cell1"],
            ["node0017", "leaf5", "cell2"],
          ]),
        ],
        {
          met: false,
          reasons,
        },
      ),
    );
    expect(view.met).toBe(false);
    expect(view.reasons).toEqual(reasons);
    expect(view.summary).toBe("2 nodes, 2 level 1 switches, 2 leaves, requested layout not met");
  });

  it("no switch facts: the hosts show, no leaf is invented", () => {
    const view = describePlacement(
      record(
        [
          group("all", { nodes: 2 }, [
            ["node0001", null, null],
            ["node0002", null, null],
          ]),
        ],
        { facts: null },
      ),
    );
    expect(view.summary).toBe(`2 nodes, ${NO_FACTS}, requested layout met`);
    expect(view.rows[0].leaves).toBe(NO_FACTS);
    expect(view.rows[0].above).toBe("");
    expect(view.rows[0].hosts).toBe("node[0001-0002]");
  });

  it("a leaf without a level above counts the leaves only", () => {
    const view = describePlacement(
      record([
        group("all", { nodes: 2 }, [
          ["node0001", "leaf1", null],
          ["node0002", "leaf1", null],
        ]),
      ]),
    );
    expect(view.summary).toBe("2 nodes, 1 leaf, requested layout met");
  });

  it("a host missing from the facts is counted apart", () => {
    const view = describePlacement(
      record([
        group("all", { nodes: 2 }, [
          ["node0001", "leaf1", "cell1"],
          ["node0002", null, null],
        ]),
      ]),
    );
    expect(view.rows[0].leaves).toBe("leaf1 (1 without switch facts)");
  });

  it("the random seed is passed on", () => {
    expect(describePlacement(record([], { seed: 7 })).seed).toBe(7);
    expect(describePlacement(record([])).seed).toBeNull();
  });
});

describe("levelNamesOf", () => {
  it("falls back to leaf and level 1 without a fabric or without names", () => {
    expect(levelNamesOf(null)).toEqual({ leaf: "leaf", above: "level 1" });
    expect(levelNamesOf([{ index: 0, name: "  " }])).toEqual({ leaf: "leaf", above: "level 1" });
  });

  it("uses the fabric's names, leaf first", () => {
    expect(
      levelNamesOf([
        { index: 1, name: "cell" },
        { index: 0, name: "edge" },
      ]),
    ).toEqual({ leaf: "edge", above: "cell" });
  });
});

describe("PlacementSection, rendered on the server", () => {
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

  async function render(placement: JobPlacement | null): Promise<string> {
    const { default: PlacementSection } = await load("/src/components/jobs/PlacementSection.vue");
    return renderToString(createSSRApp({ render: () => h(PlacementSection, { placement }) }));
  }

  it("shows the summary, one row per group and the hostlist", async () => {
    const html = await render(
      record([
        group("victim", { nodes: 3, switch: "a" }, numbered(3, "leaf1", "cell1")),
        group("pinned", { nodes: 1, hosts: ["node0009"] }, [["node0009", "leaf3", "cell1"]]),
      ]),
    );
    expect(html).toContain("4 nodes, 1 level 1 switch, 2 leaves, requested layout met");
    expect(html).toContain("victim");
    expect(html).toContain("3 nodes, switch a");
    expect(html).toContain("node[0001-0003]");
    expect(html).toContain("1 node, hosts node0009");
    expect(html).toContain("Leaf");
    expect(html).toContain("Level 1");
  });

  it("an unmet layout lists the reasons", async () => {
    const html = await render(
      record([group("noise", { nodes: 1, within: "near" }, [["node0004", "leaf2", "cell1"]])], {
        met: false,
        reasons: ["group noise spans 2 switches"],
      }),
    );
    expect(html).toContain("requested layout not met");
    expect(html).toContain("group noise spans 2 switches");
  });

  it("renders nothing without a placement", async () => {
    const html = await render(null);
    expect(html).not.toContain("Placement");
  });
});
