/**
 * The node view as the node level of the map (`inMap`), rendered to a string on the server as in
 * NodeView.spec.ts: the leaf switch as a bar over the node, a cable per NIC port labelled with its
 * rate, the Ethernet port apart, the "documented, not measured" tag, and the text list for screen
 * readers. Without `inMap` the view is the one it always was.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createPinia } from "pinia";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Fabric, NodeDetailAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const DOC = fixture<NodeDetailAnswer>("node-documented.json");
const LIVE = fixture<NodeDetailAnswer>("node-live.json");
const FABRIC = fixture<{ fabric: Fabric }>("physical7k.json").fabric;

describe("the node level, rendered on the server", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let load: (path: string) => Promise<{ default: Component }>;

  beforeAll(async () => {
    (globalThis as { document?: unknown }).document = { querySelector: () => null };
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: () => null },
      configurable: true,
    });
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
  }, 60000);

  afterAll(async () => {
    await server.close();
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  async function render(
    answer: NodeDetailAnswer,
    props: Record<string, unknown> = {},
    host = answer.host,
  ): Promise<string> {
    const { default: NodeView } = await load("/src/components/fabric/NodeView.vue");
    const pinia = createPinia();
    pinia.state.value.nodeDetail = {
      entries: { [`c\u0000${host}`]: { status: "ready", answer, error: null, refreshing: false } },
    };
    const app = createSSRApp({ render: () => h(NodeView, { remote: "c", host, ...props }) });
    app.use(pinia);
    return renderToString(app);
  }

  const index = buildFabricIndex(FABRIC);
  const facts = "16 nodes · 4 × 200 Gb/s each · 32 × 400 Gb/s up";

  it("draws the leaf switch as a bar with its facts, and a labelled cable per port", async () => {
    const html = await render(DOC, { index, inMap: true, leafFacts: facts });
    expect(html).toContain('data-part="leafbar"');
    expect(html).toContain(facts);
    expect(html.match(/200 Gb\/s IB/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html.match(/data-kind="stub"/g)).toHaveLength(5);
  });

  it("draws the Ethernet port to a box of its own", async () => {
    const html = await render(DOC, { index, inMap: true });
    expect(html.match(/class="ebox"/g)).toHaveLength(1);
    expect(html).toContain("25 Gb/s Eth");
    expect(html).toContain("does not go to the InfiniBand leaf switch");
  });

  it("tags a documented node and does not ask for a probe", async () => {
    const html = await render(DOC, { index, inMap: true });
    expect(html).toContain('data-testid="node-documented"');
    expect(html).toContain("documented, not measured");
    expect(html).not.toContain("No probe yet");
    expect(html.match(/data-part="gpu\d"/g)).toHaveLength(4);
    expect(html.match(/data-part="numa\d"/g)).toHaveLength(4);
  });

  it("lists the interior as text for a screen reader", async () => {
    const html = await render(DOC, { index, inMap: true });
    expect(html).toContain('class="nv-sr"');
    expect(html).toMatch(/<li[^>]*>NIC0 mlx5_0:1: 200 Gb\/s IB, to leaf \d+\.\d+/);
    expect(html).toMatch(/<li[^>]*>NIC2 mlx5_2:1: 25 Gb\/s Eth, to Ethernet/);
    expect(html).toMatch(/<li[^>]*>GPU0:/);
    expect(html).toMatch(/<li[^>]*>NUMA 0: /);
  });

  it("draws a documented node like a probed one: GPU model, NVLinks, CPU, memory, disk", async () => {
    const html = await render(DOC, { index, inMap: true });
    expect(html).toContain("H100");
    expect(html).toContain("64 GB");
    expect(html).not.toContain("memory unknown");
    expect(html).toContain("NV6 between every pair");
    expect(html).toContain("Intel Xeon Platinum 8460Y+");
    expect(html).toContain("128 GB");
    expect(html).toContain("nvme0n1 · 480 GB");
    expect(html.match(/data-part="disk\d"/g)).toHaveLength(1);
    expect(html).toMatch(/<li[^>]*>Disk nvme0n1 · 480 GB, on NUMA 3/);
  });

  it("keeps the reasons to one line with the rest on demand in the map", async () => {
    const html = await render(DOC, { index, inMap: true });
    expect(html).not.toContain('class="nv-missing"');
    expect(html).toContain("+1 more");
    expect(html).not.toContain('class="nv-pop"');
    expect(html).toContain('class="nv inmap"');
  });

  it("leaves the view as it was without inMap", async () => {
    const html = await render(LIVE, { index });
    expect(html).not.toContain('data-part="leafbar"');
    expect(html).not.toContain('class="nv-sr"');
    expect(html).not.toContain("documented, not measured");
    expect(html).toContain("source: probe-live");
  });

  it("says a live probe is measured, not documented", async () => {
    const html = await render(LIVE, { inMap: true });
    expect(html).not.toContain("documented, not measured");
    expect(html).toContain('data-part="leafbar"');
  });
});
