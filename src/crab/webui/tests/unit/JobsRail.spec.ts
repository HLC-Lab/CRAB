/**
 * The jobs rail: what it lists, in which order, and what hovering and clicking a row tells the
 * page. The unit environment is plain node (no DOM, no component test library), so the .vue file
 * is compiled by a throwaway Vite server and rendered to a string for the markup checks. The
 * handlers its template calls are run directly for the events: a script-setup component compiled
 * for the server returns its top-level bindings from `setup`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp, h, shallowReactive, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { buildJobModel, type JobModel, type PendingJob, type RunningJob } from "@/lib/jobOverlay";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const index = buildFabricIndex(fixture<{ fabric: Fabric }>("cells23.json").fabric);
const queue = fixture<QueueAnswer>("cells23.queue.json");
const model: JobModel = buildJobModel(index, queue);

interface Handlers {
  lightRunning(job: RunningJob): void;
  lightPending(job: PendingJob): void;
  clear(): void;
  pick(job: RunningJob, event: { shiftKey: boolean; altKey: boolean }): void;
}

type Emit = (event: string, ...args: unknown[]) => void;

/** Run the component's setup inside an app (the server-compiled wrapper asks for its context). */
async function handlersOf(component: Component, emit: Emit): Promise<Handlers> {
  const setup = (component as unknown as { setup: (props: unknown, ctx: unknown) => unknown })
    .setup;
  const ctx = { emit, expose: () => {}, attrs: {}, slots: {} };
  let handlers: Handlers | null = null;
  const app = createSSRApp({
    setup() {
      handlers = setup(shallowReactive({ model }), ctx) as Handlers;
      return () => null;
    },
  });
  await renderToString(app);
  return handlers as unknown as Handlers;
}

describe("the jobs rail", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let JobsRail: Component;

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
    JobsRail = (
      (await server.ssrLoadModule("/src/components/fabric/JobsRail.vue")) as {
        default: Component;
      }
    ).default;
  });

  afterAll(async () => {
    await server.close();
  });

  async function render(props: Record<string, unknown>): Promise<string> {
    return renderToString(createSSRApp({ render: () => h(JobsRail, props) }));
  }

  function rowIds(html: string): string[] {
    return [...html.matchAll(/data-testid="job-row-([^"]+)"/g)].map((m) => m[1]);
  }

  it("lists the running jobs by size, then the pending ones, with the counts", async () => {
    const html = await render({ model });
    expect(html).toContain("264 running · 44 pending · 2,541 nodes busy");
    const ids = rowIds(html);
    // Only the rows near the view are in the page; each list says how long it really is.
    expect(ids.length).toBeLessThan(120);
    expect(ids.slice(0, 3)).toEqual(model.running.slice(0, 3).map((r) => r.job.id));
    expect(ids).toContain(model.running[263].job.id);
    expect(ids.at(-1)).toBe(model.pending[43].job.id);
    expect(html).toContain('aria-setsize="264"');
    expect(html).toContain('aria-setsize="44"');
    expect(html).toContain('aria-posinset="264"');
    expect(html.indexOf("Running")).toBeLessThan(html.indexOf("Pending"));
  });

  it("paints each job's swatch with its palette colour, and 'other' past the palette", async () => {
    for (const color of [1, 12, 13]) {
      const job = model.running.find((r) => r.color === color)!;
      const html = await render({ model, initialSearch: job.job.id });
      expect(html).toContain(`background:var(--fab-job-${color === 13 ? "other" : color})`);
    }
  });

  it("shows how long a pending job waits and why", async () => {
    const html = await render({ model, initialFilters: { pending: true } });
    expect(html).toContain("in 51m");
    expect(html).toContain("Resources");
    expect(html).toContain("Priority");
  });

  it("applies the filters and the search it starts with", async () => {
    const pending = await render({ model, initialFilters: { pending: true } });
    expect(pending).toContain('aria-setsize="44"');
    expect(rowIds(pending)[0]).toBe(model.pending[0].job.id);
    expect(pending).toContain('aria-pressed="true"');
    expect(pending).not.toContain("Running <");
    const mine = rowIds(await render({ model, initialFilters: { mine: true } }));
    expect(mine.length).toBeGreaterThan(0);
    const byId = new Map(
      [...model.running.map((r) => r.job), ...model.pending.map((p) => p.job)].map((j) => [
        j.id,
        j,
      ]),
    );
    for (const id of mine) expect(byId.get(id)?.mine).toBe(true);
    const crab = rowIds(await render({ model, initialFilters: { crab: true } }));
    for (const id of crab) expect(byId.get(id)?.name.startsWith("crab_")).toBe(true);
    expect(rowIds(await render({ model, initialSearch: "1000001" }))).toEqual(["1000001"]);
    const none = await render({ model, initialSearch: "no such job anywhere" });
    expect(rowIds(none)).toHaveLength(0);
    expect(none).toContain("No job matches.");
  });

  it("says the cluster shows only your jobs, shows a failed poll over the last answer", async () => {
    const own = await render({ model, banner: "This cluster shows only your jobs" });
    expect(own).toContain("This cluster shows only your jobs");
    const failed = await render({ model, error: "The cluster did not answer." });
    expect(failed).toContain("The cluster did not answer.");
    expect(failed).toContain("Showing the last answer.");
    expect(rowIds(failed).length).toBeGreaterThan(0);
  });

  it("says why when there is no queue yet", async () => {
    expect(await render({ model: null, loading: true })).toContain("Reading the queue");
    expect(await render({ model: null, unavailable: "squeue is not installed here" })).toContain(
      "squeue is not installed here",
    );
  });

  it("emits the job's node set when a row is hovered, and null when the pointer leaves", async () => {
    const events: unknown[][] = [];
    const rail = await handlersOf(JobsRail, (...args) => events.push(args));
    const first = model.running[0];
    rail.lightRunning(first);
    expect(events[0]).toEqual(["hover", { id: first.job.id, nodes: first.nodes }]);
    // A pending job lights the nodes Slurm plans for it.
    const wait = model.pending[0];
    rail.lightPending(wait);
    expect(events[1]).toEqual(["hover", { id: wait.job.id, nodes: wait.expected }]);
    rail.clear();
    expect(events[2]).toEqual(["hover", null]);
  });

  it("selects the job on a click: replace, shift adds, alt takes out", async () => {
    const events: unknown[][] = [];
    const rail = await handlersOf(JobsRail, (...args) => events.push(args));
    const job = model.running[2];
    rail.pick(job, { shiftKey: false, altKey: false });
    rail.pick(job, { shiftKey: true, altKey: false });
    rail.pick(job, { shiftKey: false, altKey: true });
    expect(events.map((e) => [e[0], e[2]])).toEqual([
      ["select", "replace"],
      ["select", "add"],
      ["select", "subtract"],
    ]);
    expect(events.every((e) => e[1] === job)).toBe(true);
  });
});
