/**
 * The Phase P3 surfaces, rendered to a string on the server (the unit environment is plain node, so
 * the .vue files are compiled by a throwaway Vite server, as in JobsRail.spec.ts): the pulse line in
 * the header, the forecast box in the Jobs rail, the usage line of your own job in the rail, and the
 * usage and memory bar in the node panel.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createPinia } from "pinia";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Fabric, ForecastAnswer, NodeDetailAnswer, QueueAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { buildJobModel } from "@/lib/jobOverlay";
import { usageView } from "@/lib/jobUsage";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const index = buildFabricIndex(fixture<{ fabric: Fabric }>("cells23.json").fabric);
const queue = fixture<QueueAnswer>("cells23.queue.json");
// One of the running jobs becomes yours, with its usage as `crab jobs --usage` gives it.
const target = queue.running![0];
const withUsage: QueueAnswer = {
  ...queue,
  running: queue.running!.map((j) =>
    j.id === target.id
      ? {
          ...j,
          mine: true,
          usage: { steps: [{ step: "batch", ave_cpu_s: 725, max_rss_bytes: 3.1 * 1024 ** 3 }] },
          energy_j: 4200,
        }
      : j,
  ),
};
const model = buildJobModel(index, withUsage);
const LIVE = fixture<NodeDetailAnswer>("node-live.json");

describe("the P3 surfaces, rendered on the server", () => {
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
  });

  afterAll(async () => {
    await server.close();
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  async function render(
    path: string,
    props: Record<string, unknown>,
    setup?: (app: ReturnType<typeof createSSRApp>) => void,
  ): Promise<string> {
    const { default: Component } = await load(path);
    const app = createSSRApp({ render: () => h(Component, props) });
    setup?.(app);
    return renderToString(app);
  }

  describe("the pulse line in the header", () => {
    const bar = async (extra: Record<string, unknown>) => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: "/remotes", component: { render: () => null } }],
      });
      await router.push("/remotes");
      return render(
        "/src/components/fabric/FabricTopBar.vue",
        {
          remote: "lab",
          summary: "7,612 nodes",
          stateTime: "",
          savedAt: "",
          mode: "state",
          panelOpen: false,
          loading: false,
          hasFabric: true,
          ...extra,
        },
        (app) => app.use(router),
      );
    };

    it("is one line with the partitions' totals in its tooltip", async () => {
      const html = await bar({
        pulse: "2,852 running · 4,819 waiting · cycle 25 s",
        pulseTitle: "acc: 1,120 nodes",
      });
      expect(html).toContain('data-testid="fabric-pulse"');
      expect(html).toContain("2,852 running · 4,819 waiting · cycle 25 s");
      expect(html).toContain('title="acc: 1,120 nodes"');
    });

    it("is absent when there is no pulse", async () => {
      expect(await bar({})).not.toContain("fabric-pulse");
    });
  });

  describe("the forecast box", () => {
    const base = {
      defaults: { nodes: "1", gpus: "4", time: "10" },
      loading: false,
      answer: null,
      error: null,
      known: 0,
    };

    it("starts closed with the form's defaults in its boxes", async () => {
      const html = await render("/src/components/fabric/ForecastBox.vue", base);
      expect(html).toContain("Where would it land?");
      expect(html).not.toMatch(/<details[^>]* open/);
      expect(html).toContain('value="1"');
      expect(html).toContain('value="4"');
      expect(html).toContain('value="10"');
      expect(html).toContain("Ask");
    });

    it("says it is asking while a request is out", async () => {
      const html = await render("/src/components/fabric/ForecastBox.vue", {
        ...base,
        loading: true,
      });
      expect(html).toContain("Asking Slurm…");
      expect(html).toMatch(
        /data-testid="forecast-ask"[^>]*disabled|disabled[^>]*data-testid="forecast-ask"/,
      );
    });

    it("opens with the start, the partition and the node count when it has an answer", async () => {
      const answer: ForecastAnswer = {
        schema: 2,
        start: "2026-12-23T16:16:00+02:00",
        taken_at: "2026-12-21T07:16:00Z",
        nodes: ["a1", "a2"],
        partition: "boost",
      };
      const html = await render("/src/components/fabric/ForecastBox.vue", {
        ...base,
        answer,
        known: 2,
      });
      expect(html).toMatch(/<details[^>]* open/);
      expect(html).toContain("in 2 d 7 h · Wed 16:16");
      expect(html).toContain("boost · 2 nodes");
      expect(html).toContain("Clear");
    });

    it("gives Slurm's refusal verbatim", async () => {
      const refused = "Requested node configuration is not available";
      const html = await render("/src/components/fabric/ForecastBox.vue", {
        ...base,
        answer: { schema: 2, refused, nodes: [] },
      });
      expect(html).toContain(refused);
      expect(html).toMatch(
        /class="[^"]*\brefused\b[^"]*" role="status" data-testid="forecast-result"/,
      );
    });

    it("shows a failed request as an error", async () => {
      const html = await render("/src/components/fabric/ForecastBox.vue", {
        ...base,
        error: "ssh timed out",
      });
      expect(html).toContain("ssh timed out");
    });
  });

  describe("the usage of your own job", () => {
    it("is a line under the job's row in the rail, and none under the others", async () => {
      const html = await render("/src/components/fabric/JobsRail.vue", { model });
      expect(html).toContain(`data-testid="job-usage-${target.id}"`);
      expect(html).toContain("batch 00:12:05 · peak 3.1 GiB · 4.2 kJ");
      expect(html.match(/data-testid="job-usage-/g)).toHaveLength(1);
    });

    it("is in the node panel's strip, with the peak memory against the node's memory", async () => {
      const view = usageView(withUsage.running!.find((j) => j.id === target.id)!)!;
      const pinia = createPinia();
      pinia.state.value.nodeDetail = {
        entries: {
          "c\u0000node0001": { status: "ready", answer: LIVE, error: null, refreshing: false },
        },
      };
      const html = await render(
        "/src/components/fabric/NodePanel.vue",
        { remote: "c", host: "node0001", usage: view },
        (app) => app.use(pinia),
      );
      expect(html).toContain('data-testid="node-usage"');
      expect(html).toContain("batch 00:12:05 · peak 3.1 GiB · 4.2 kJ");
      const bar = html.match(/data-testid="node-mem"[^>]*>\s*<i style="width:\s*(\d+)%/);
      expect(bar).not.toBeNull();
      expect(Number(bar![1])).toBeGreaterThanOrEqual(2);
      expect(Number(bar![1])).toBeLessThan(100);
      expect(html).toContain("Peak memory 3.1 GiB of");
    });

    it("is not in the node panel without it", async () => {
      const pinia = createPinia();
      pinia.state.value.nodeDetail = {
        entries: {
          "c\u0000node0001": { status: "ready", answer: LIVE, error: null, refreshing: false },
        },
      };
      const html = await render(
        "/src/components/fabric/NodePanel.vue",
        { remote: "c", host: "node0001" },
        (app) => app.use(pinia),
      );
      expect(html).not.toContain("node-usage");
    });
  });
});
