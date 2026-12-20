/**
 * The node interior view, rendered to a string on the server.
 *
 * The unit environment here is plain node (no DOM, no @vue/test-utils), so the component is
 * compiled by a throwaway Vite server, as in FabricMap.spec.ts, and mounted in an SSR app. The
 * store is seeded through the pinia state, since `onMounted` (which loads) does not run on the
 * server. Hover and the matrix toggle are started through the component's `initial*` props.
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

const LIVE = fixture<NodeDetailAnswer>("node-live.json");
const SWITCH = fixture<NodeDetailAnswer>("node-nvswitch.json");
const CPU = fixture<NodeDetailAnswer>("node-cpu.json");
const HIDDEN = fixture<NodeDetailAnswer>("node-hidden.json");
const DOC_CPU = fixture<NodeDetailAnswer>("node-documented-cpu.json");
const DOC_GPU = fixture<NodeDetailAnswer>("node-documented.json");
const NO_JOB: NodeDetailAnswer = {
  schema: 2,
  node_detail_version: 1,
  host: "node0002",
  available: false,
  node_facts: "hidden",
  notes: [
    "This cluster hides node details from users, and you have no running job on node0002 to probe it.",
  ],
};
const CELLS = fixture<{ fabric: Fabric }>("cells23.json").fabric;

interface Entry {
  status: "idle" | "loading" | "ready" | "error";
  answer: NodeDetailAnswer | null;
  error: string | null;
  refreshing: boolean;
}

/** The start tag of the first element carrying `attr`, or "" when there is none. */
function tagOf(html: string, attr: string): string {
  const m = html.match(
    new RegExp(`<[a-z]+[^>]*${attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^>]*>`),
  );
  return m === null ? "" : m[0];
}

describe("the node view, rendered on the server", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let load: (path: string) => Promise<{ default: Component }>;

  beforeAll(async () => {
    // The API client reads the session token from the page's <meta> or localStorage when it
    // loads; there is no page here, so empty stand-ins serve until the modules are loaded.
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
  });

  afterAll(async () => {
    await server.close();
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  async function render(
    entry: Partial<Entry>,
    props: Record<string, unknown> = {},
    host = "node0001",
  ): Promise<string> {
    const { default: NodeView } = await load("/src/components/fabric/NodeView.vue");
    const pinia = createPinia();
    const full: Entry = { status: "ready", answer: null, error: null, refreshing: false, ...entry };
    pinia.state.value.nodeDetail = { entries: { [`c\u0000${host}`]: full } };
    const app = createSSRApp({
      render: () => h(NodeView, { remote: "c", host, ...props }),
    });
    app.use(pinia);
    return renderToString(app);
  }

  it("draws the 4-GPU node: GPUs, NICs, NUMA domains, NVLinks and the sources", async () => {
    const html = await render({ answer: LIVE });
    expect(html).toContain("node0001");
    expect(html.match(/data-part="gpu\d"/g)).toHaveLength(4);
    expect(html.match(/data-part="nic\d"/g)).toHaveLength(4);
    expect(html.match(/data-part="numa\d"/g)).toHaveLength(2);
    expect(html).toContain("A100-SXM");
    expect(html).toContain("64 GB");
    expect(html).toContain("NV4 between every pair");
    expect(html.match(/data-kind="nvlink"/g)).toHaveLength(6);
    // Every part names its source on hover, and the strip names the state.
    expect(html).toContain("source: probe-live");
    expect(html).toContain("mixed");
  });

  it("shows the job of yours on the node, and the queue's time left when the caller has it", async () => {
    const plain = await render({ answer: LIVE });
    expect(plain).toContain("7001");
    expect(plain).toContain("crab_osu");
    const withQueue = await render(
      { answer: LIVE },
      { job: { id: "7001", name: "crab_osu", user: "alice", timeLeft: "1h 42m" } },
    );
    expect(withQueue).toContain("1h 42m left");
    const none = await render({ answer: { ...LIVE, job: null } });
    expect(none).toContain("no job of yours");
  });

  it("names the leaf each NIC port plugs into when it gets the fabric index", async () => {
    const index = buildFabricIndex(CELLS);
    const host = index.hosts[0];
    const html = await render({ answer: { ...LIVE, host } }, { index }, host);
    // The display name of the leaf ("leaf 1.1"), once, never the raw switch id.
    expect(html.match(/→ leaf 1\.1/g)).toHaveLength(1);
    expect(html).not.toContain("→ sw0001");
    const bare = await render({ answer: LIVE });
    expect(bare).not.toContain("→ leaf");
  });

  it("a node with no probe says why and draws no GPUs, never inventing what it does not know", async () => {
    const html = await render({ answer: CPU }, {}, "cpu0001");
    expect(html).toContain("No probe yet");
    expect(html).toContain("crab probe --save");
    expect(html).not.toContain('data-part="gpu');
    expect(html).not.toContain('data-part="nic');
    expect(html).toContain("64 cores");
    expect(html).toContain("source: slurm");
    // No probe: no matrix to show, and the toggle says so.
    expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Matrix/);
  });

  it("on a site that hides node details the probe of your job fills the node, and its note shows", async () => {
    const html = await render({ answer: HIDDEN });
    expect(html.match(/data-part="gpu\d"/g)).toHaveLength(4);
    expect(html).toContain("these facts come from the probe in your job");
    expect(html).not.toContain("No probe yet");
  });

  it("on a site that hides node details, a node without a job of yours says why and draws nothing", async () => {
    const html = await render({ answer: NO_JOB }, {}, "node0002");
    expect(html).toContain("you have no running job on node0002 to probe it");
    expect(html.split("hides node details").length - 1).toBe(1);
    expect(html).not.toContain("No probe yet");
    expect(html).not.toContain("no job of yours");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("state unknown");
  });

  it("an NVSwitch node draws one switch bar and names the cached probe as its source", async () => {
    const html = await render({ answer: SWITCH }, {}, "node0101");
    expect(html.match(/data-part="nvsw"/g)).toHaveLength(1);
    expect(html.match(/data-part="gpu\d"/g)).toHaveLength(8);
    expect(html).toContain("NVSwitch");
    expect(html).toContain("source: probe-cache-host");
  });

  it("hovering GPU0 keeps its NIC and its NVLinks lit and dims the rest", async () => {
    const html = await render({ answer: LIVE }, { initialHover: "gpu0" });
    expect(tagOf(html, 'data-part="gpu0"')).toContain("hover");
    expect(tagOf(html, 'data-part="nic0"')).not.toContain("dim");
    expect(tagOf(html, 'data-part="nic1"')).toContain("dim");
    expect(tagOf(html, 'data-part="gpu1"')).toContain("soft");
    const nv = html.match(/<g[^>]*data-kind="nvlink"[^>]*>/g) ?? [];
    expect(nv).toHaveLength(6);
    expect(nv.filter((t) => t.includes("hot"))).toHaveLength(3);
    expect(nv.filter((t) => t.includes("dim"))).toHaveLength(3);
    // The readout line gives the topo row of the hovered GPU as text.
    expect(html).toContain("GPU0");
    expect(html).toMatch(/NV4[^<]*GPU1/);
  });

  it("the Matrix toggle shows the probe's table with its cells and the card names", async () => {
    const html = await render({ answer: LIVE }, { initialMatrix: true });
    expect(html).toContain("<table");
    expect(html.match(/<tr/g)).toHaveLength(7);
    expect(html).toContain("NV4");
    expect(html).toContain("PIX");
    expect(html).toContain("mlx5_0");
    expect(html).toContain("0-15");
    expect(html).not.toContain('data-part="gpu0"');
    expect(html).toContain('aria-pressed="true"');
  });

  it("shows loading, error and refreshing states", async () => {
    const loading = await render({ status: "loading" });
    expect(loading).toContain("Loading");
    const failed = await render({ status: "error", error: "ssh failed" });
    expect(failed).toContain("ssh failed");
    expect(failed).toContain("Try again");
    const refreshing = await render({ answer: LIVE, refreshing: true });
    expect(refreshing).toContain("Refreshing");
    const stale = await render({ answer: LIVE, error: "timed out" });
    expect(stale).toContain("timed out");
    expect(stale).toContain('data-part="gpu0"');
  });

  describe("at the node level of the map", () => {
    const FACTS = [
      "72 nodes · 200 Gb/s per 2 nodes · 160 × 400 Gb/s up",
      "72 nodes · 160 × 400 Gb/s up",
      "72 nodes",
    ];

    /** The text of the leaf bar group. */
    function barText(html: string): string {
      const m = html.match(/<g class="lbar"[\s\S]*?<\/g>/);
      return m === null ? "" : m[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    }

    it("says the leaf's longest facts whole, with no ellipsis, when the bar has room", async () => {
      const html = await render(
        { answer: DOC_CPU },
        { inMap: true, leafFacts: FACTS, index: buildFabricIndex(CELLS) },
      );
      expect(barText(html)).toContain(FACTS[0]);
      expect(barText(html)).not.toContain("…");
    });

    it("says that a NIC card is shared on the card and on its cable", async () => {
      const html = await render({ answer: DOC_CPU }, { inMap: true, sharedBy: 2 });
      const card = html.match(/<g[^>]*data-part="nic0"[\s\S]*?<\/g>/)![0];
      expect(card).toContain("shared by 2 nodes");
      const stub = html.match(/<g[^>]*data-kind="stub"[\s\S]*?<\/g>/)![0];
      expect(stub).toContain("shared by 2 nodes");
    });

    it("says nothing of sharing for a card one node uses", async () => {
      const html = await render({ answer: DOC_CPU }, { inMap: true });
      expect(html).not.toContain("shared by");
    });

    it("keeps the last line of a NIC card clear of its bottom edge", async () => {
      for (const answer of [DOC_CPU, DOC_GPU, LIVE]) {
        const html = await render({ answer }, { inMap: true });
        for (const card of html.match(/<g[^>]*data-part="nic\d"[\s\S]*?<\/g>/g) ?? []) {
          const rect = card.match(/<rect[^>]*class="body"[^>]*>/)![0];
          const y = Number(/ y="([\d.]+)"/.exec(rect)![1]);
          const h = Number(/height="([\d.]+)"/.exec(rect)![1]);
          const lines = [...card.matchAll(/<text[^>]* y="([\d.]+)"/g)].map((m) => Number(m[1]));
          expect(Math.max(...lines)).toBeLessThanOrEqual(y + h - 8);
        }
      }
    });

    it("puts a plate in the chassis colour behind each socket header", async () => {
      const html = await render({ answer: DOC_CPU }, { inMap: true });
      expect(html.match(/class="plate"/g)).toHaveLength(2);
    });

    it("the footer says the first note's first sentence whole and offers the rest", async () => {
      const html = await render({ answer: DOC_CPU }, { inMap: true });
      const read = html.match(/<span[^>]*class="nv-read2-t"[^>]*>([\s\S]*?)<\/span>/)![1];
      const text = read.replace(/<[^>]+>/g, "").trim();
      expect(text).toMatch(/[.!?]$/);
      expect(html).toContain('class="nv-more"');
    });
  });
});
