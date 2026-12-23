/**
 * The fabric page and the Fabric link on a remote's row, rendered on the server.
 *
 * The unit environment is plain node (no DOM, no component test library), so the .vue files are
 * compiled by a throwaway Vite server and rendered to a string, as `FabricMap.spec.ts` does. The
 * API client is the one true boundary: the server swaps `@/api/client` for a fake whose answers are
 * the real cells23 and lab4 fixtures, so the real store loads and polls through it. What a click
 * or a keystroke does is tested in `fabricFacets.spec.ts`, where that logic lives as pure functions.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  FabricAnswer,
  FabricStateAnswer,
  QueueAnswer,
  RemoteListItem,
  TrafficAnswer,
} from "@/api/types";
import { applyHostlistText } from "@/lib/fabricFacets";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const cells = {
  fabric: {
    ...fixture<FabricAnswer>("cells23.json"),
    cached_at: "2026-01-01T00:00:00Z",
    from_cache: false,
  },
  state: fixture<FabricStateAnswer>("cells23.state.json"),
};
const cellsQueue = fixture<QueueAnswer>("cells23.queue.json");
const cellsTraffic = fixture<TrafficAnswer>("cells23.traffic.json");
const lab = {
  fabric: {
    ...fixture<FabricAnswer>("lab4.json"),
    cached_at: "2026-01-01T00:00:00Z",
    from_cache: false,
  },
  state: fixture<FabricStateAnswer>("lab4.state.json"),
};

// A site that hides node details (Slurm PrivateData=nodes): the switch tree alone, and a state for
// the nodes of the user's own jobs only.
const hiddenSite = {
  fabric: {
    ...fixture<FabricAnswer>("hidden7k.json"),
    cached_at: "2026-01-01T00:00:00Z",
    from_cache: false,
  },
  state: fixture<FabricStateAnswer>("hidden7k.state.json"),
};
// The one sentence of the banner, and the two longer notes the answers carry (never shown).
const HIDDEN_NOTICE = "This cluster hides node details: the map shows the switch tree";
const FABRIC_NOTE = "This cluster hides node details from users";
const STATE_NOTE = "Only the nodes of your own jobs have a state";

/** What the fake client answers; each test sets it before the store loads. */
const fake = {
  fabric: vi.fn<(name: string, opts?: { refresh?: boolean }) => Promise<FabricAnswer>>(),
  fabricState: vi.fn<(name: string) => Promise<FabricStateAnswer>>(),
  queue: vi.fn<(name: string) => Promise<QueueAnswer>>(),
  traffic: vi.fn<(name: string) => Promise<TrafficAnswer>>(),
};
(globalThis as Record<string, unknown>).__fabricFakeApi = { remotes: fake };

const FAKE_CLIENT = `
export class ApiError extends Error {
  constructor(env, status) { super(env.message); this.code = env.code; this.status = status; }
}
globalThis.__fabricFakeApiError = ApiError;
export const api = globalThis.__fabricFakeApi;
`;

describe("the fabric page and the remotes list, rendered on the server", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let load: <T>(path: string) => Promise<T>;
  let FabricView: Component;
  let FabricWorkspace: Component;
  let RemotesView: Component;
  let useFabricStore: () => ReturnType<typeof import("@/stores/fabric").useFabricStore>;
  let useRemotesStore: () => ReturnType<typeof import("@/stores/remotes").useRemotesStore>;
  let useQueueStore: () => ReturnType<typeof import("@/stores/queue").useQueueStore>;
  let useTrafficStore: () => ReturnType<typeof import("@/stores/traffic").useTrafficStore>;

  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      appType: "custom",
      server: { middlewareMode: true, watch: null },
      plugins: [
        {
          name: "fake-api-client",
          enforce: "pre",
          resolveId: (id) => (/src\/api\/client(\.ts)?$/.test(id) ? "\0fake-api-client" : null),
          load: (id) => (id === "\0fake-api-client" ? FAKE_CLIENT : null),
        },
        vue(),
      ],
      resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
    });
    load = (path) => server.ssrLoadModule(path) as never;
    FabricView = (await load<{ default: Component }>("/src/views/FabricView.vue")).default;
    FabricWorkspace = (
      await load<{ default: Component }>("/src/components/fabric/FabricWorkspace.vue")
    ).default;
    RemotesView = (await load<{ default: Component }>("/src/views/RemotesView.vue")).default;
    useFabricStore = (
      await load<{ useFabricStore: typeof useFabricStore }>("/src/stores/fabric.ts")
    ).useFabricStore;
    useRemotesStore = (
      await load<{ useRemotesStore: typeof useRemotesStore }>("/src/stores/remotes.ts")
    ).useRemotesStore;
    useQueueStore = (await load<{ useQueueStore: typeof useQueueStore }>("/src/stores/queue.ts"))
      .useQueueStore;
    useTrafficStore = (
      await load<{ useTrafficStore: typeof useTrafficStore }>("/src/stores/traffic.ts")
    ).useTrafficStore;
  });

  afterAll(async () => {
    await server.close();
  });

  async function page(
    component: Component,
    path: string,
    pinia: Pinia,
  ): Promise<{ html: string; router: Router }> {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/remotes", component: { render: () => null } },
        { path: "/remotes/:name/fabric", component },
      ],
    });
    await router.push(path);
    await router.isReady();
    const app = createSSRApp({ render: () => h(component) });
    app.use(pinia);
    app.use(router);
    return { html: await renderToString(app), router };
  }

  /**
   * The page's own top-level bindings (handlers, computeds), reached through `setup` in an app.
   * They live in the workspace component the page renders, so the workspace's setup runs with the
   * props the page would give it: the remote and the mode of the path.
   */
  async function pageBindings(path: string, pinia: Pinia) {
    const component = FabricWorkspace;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/remotes/:name/fabric", component }],
    });
    await router.push(path);
    await router.isReady();
    const route = router.currentRoute.value;
    const props = {
      name: String(route.params.name),
      mode: route.query.mode ?? "state",
      variant: "page",
    };
    let bindings: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- the compiled view's bindings
    const setup = (component as unknown as { setup: (p: unknown, c: unknown) => unknown }).setup;
    const app = createSSRApp({
      setup() {
        bindings = setup(props, { emit() {}, expose() {}, attrs: {}, slots: {} });
        return () => null;
      },
    });
    app.use(pinia);
    app.use(router);
    await renderToString(app);
    return { router, bindings };
  }

  async function loaded(answer: typeof cells) {
    fake.fabric.mockResolvedValue(answer.fabric);
    fake.fabricState.mockResolvedValue(answer.state);
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useFabricStore();
    await store.load("lab");
    store.startPolling("lab");
    await vi.waitFor(() => expect(store.states).not.toBeNull());
    store.stopPolling();
    return { pinia, store };
  }

  it("loads cells23 and says what the fabric is, with exact counts", async () => {
    const { pinia } = await loaded(cells);
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(fake.fabric).toHaveBeenCalledWith("lab", { refresh: false });
    expect(html).toContain("4,248 nodes · 23 cells · 396 leaves");
    expect(html).toContain(">lab<");
    // The facets, the hostlist box with a real placeholder, and an empty result bar.
    expect(html).toContain("Partition");
    expect(html).toContain("Idle now");
    expect(html).toContain('placeholder="e.g. node[0001-0003]"');
    expect(html).toContain("Nothing selected");
    // The how-to is a tooltip and a description, not a line on screen.
    expect(html).not.toContain("Nothing selected. Click");
    expect(html).toContain('aria-describedby="rb-how"');
    // The panel button says what it does, not the mode name the switch already says.
    expect(html).toMatch(/aria-controls="fabric-panel".*?>(Show|Hide) panel<\/span><\/button>/);
    // The map's canvas is named by its summary, and the key counts the states.
    expect(html).toContain('aria-label="23 cells, 396 leaves, 4248 nodes, 1538 idle"');
    expect(html).toContain("1,538");
    // State mode has no side panel and no placeholder note.
    expect(html).not.toContain("come in the next step");
    expect(html).toContain('aria-pressed="true"');
  });

  it("a selection shows in the hostlist box and in the result bar", async () => {
    const { pinia, store } = await loaded(cells);
    applyHostlistText(store.selection!, store.index!, "node[0001-0010]");
    store.selectionChanged();
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain('value="node[0001-0010]"');
    expect(html).toContain("10 nodes");
    expect(html).toContain("1 cell");
    expect(html).toContain("1 leaf");
    expect(html).toContain("4 GPUs/node");
    expect(html).toContain("Copy hostlist");
    expect(html).not.toContain("Nothing selected");
  });

  it("a flat fabric without live state says so and has no Idle now", async () => {
    const { pinia } = await loaded(lab);
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain(">4 nodes<");
    expect(html).not.toContain("leaves");
    expect(html).not.toContain("Idle now");
    // The page's notice says it, once: the map's key keeps quiet about it.
    expect(html.split("A local preset has no node state.").length - 1).toBe(1);
    expect(html).not.toContain("No live node state");
    // One group only: no panel button and no side panel.
    expect(html).not.toContain('aria-controls="fabric-panel"');
    expect(html).not.toContain('id="fabric-panel"');
  });

  it("a site that hides node details says so once, and unknown is not idle", async () => {
    const { pinia, store } = await loaded(hiddenSite);
    expect(store.nodeFacts).toBe("hidden");
    expect(store.statePartial).toBe(true);
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain("7,612 nodes");
    // One notice line, one sentence. The parser's and the state's own notes never reach the page.
    expect(html.split(HIDDEN_NOTICE).length - 1).toBe(1);
    expect(html.split('class="fv-notice"').length - 1).toBe(1);
    expect(html).not.toContain(FABRIC_NOTE);
    expect(html).not.toContain(STATE_NOTE);
    // The facets have nothing to filter and "Idle now" has no idle node to find.
    expect(html).not.toContain("Idle now");
    expect(html).not.toContain("fx-group");
    expect(html).not.toContain("fx-chip");
    expect(html).not.toContain("Filter the map");
    // The key and the canvas name the two states there are, and never claim idle nodes.
    expect(html).toContain("unknown");
    expect(html).toContain("7,610");
    expect(html).toContain("allocated");
    // The key lists every state but shows only those with nodes: idle is there, hidden, at zero.
    expect(html).toMatch(
      /<span class="fk-state" style="display:none;"[^>]*><i class="fk-sw" style="background:var\(--fab-idle\);"/,
    );
    expect(html).toMatch(/aria-label="[^"]*7612 nodes, 7610 unknown"/);
    expect(html).not.toMatch(/\b0 idle\b/);
  });

  it("on a site that hides node details a selection counts allocated and unknown nodes", async () => {
    const { pinia, store } = await loaded(hiddenSite);
    applyHostlistText(store.selection!, store.index!, "node[0001-0010]");
    store.selectionChanged();
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain("10 nodes");
    expect(html).toContain("GPUs unknown");
    expect(html).not.toContain("no GPUs");
    expect(html).toMatch(/allocated <span class="rb-n"[^>]*>2<\/span>/);
    expect(html).toMatch(/unknown <span class="rb-n"[^>]*>8<\/span>/);
  });

  it("a complete state answer shows no notice and keeps its facets", async () => {
    const { pinia, store } = await loaded(cells);
    expect(store.nodeFacts).toBeNull();
    expect(store.statePartial).toBe(false);
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).not.toContain('class="fv-notice"');
    expect(html).toContain("Idle now");
  });

  it("an unavailable fabric shows the store's message and a retry", async () => {
    fake.fabric.mockResolvedValue({
      schema: 2,
      fabric: null,
      available: false,
      note: "crab is not installed on this cluster",
      cached_at: "",
      from_cache: false,
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useFabricStore();
    await store.load("lab");
    expect(store.status).toBe("unavailable");
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain("crab is not installed on this cluster");
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Hostlist");
  });

  it("a failed load shows the error and a retry", async () => {
    const ApiError = (globalThis as Record<string, unknown>).__fabricFakeApiError as new (
      env: { code: string; message: string },
      status: number,
    ) => Error;
    fake.fabric.mockRejectedValue(
      new ApiError({ code: "ssh_failed", message: "The cluster did not answer." }, 502),
    );
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useFabricStore();
    await store.load("lab");
    expect(store.status).toBe("error");
    const { html } = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(html).toContain("The cluster did not answer.");
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
  });

  it("keeps the view on screen while the fabric is read again", async () => {
    const { pinia, store } = await loaded(cells);
    const reading = store.load("lab", { refresh: true });
    expect(store.status).toBe("loading");
    expect((await page(FabricView, "/remotes/lab/fabric", pinia)).html).toContain("fv-main");
    await reading;
  });

  it("the mode comes from the URL: jobs shows the rail, traffic its panel, and a reload keeps it", async () => {
    const { pinia } = await loaded(cells);
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).toContain('data-testid="jobs-rail"');
    expect(jobs.html).not.toContain('data-testid="traffic-panel"');
    expect(jobs.html).toContain('id="fabric-panel"');
    const traffic = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(traffic.html).toContain('data-testid="traffic-panel"');
    expect(traffic.html).not.toContain("come in the next step");
    expect(traffic.html).not.toContain('data-testid="jobs-rail"');
    // Switching the mode is a router replace: the URL gains `?mode=`, and loses it for State.
    await jobs.router.replace({ query: { mode: "traffic" } });
    expect(jobs.router.currentRoute.value.fullPath).toBe("/remotes/lab/fabric?mode=traffic");
  });

  it("jobs mode fills the rail from the queue store, and State mode has no rail", async () => {
    const { pinia } = await loaded(cells);
    fake.queue.mockResolvedValue(cellsQueue);
    const queue = useQueueStore();
    queue.start("lab");
    await vi.waitFor(() => expect(queue.model).not.toBeNull());
    queue.stop();
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).toContain("2,541</b>");
    expect(jobs.html).toContain('data-testid="jobs-tab-running"');
    expect(jobs.html).toContain('data-testid="job-row-1000001"');
    const state = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(state.html).not.toContain('data-testid="jobs-rail"');
  });

  it("the group list stays open under the jobs rail and the traffic panel", async () => {
    const { pinia } = await loaded(cells);
    fake.queue.mockResolvedValue(cellsQueue);
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).toMatch(/<details[^>]*class="fv-groups"[^>]*\bopen\b/);
    const traffic = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(traffic.html).toMatch(/<details[^>]*class="fv-groups"[^>]*\bopen\b/);
  });

  it("a site that hides other users' jobs says so in the rail", async () => {
    const { pinia } = await loaded(cells);
    fake.queue.mockResolvedValue({ ...cellsQueue, visibility: "own" });
    const queue = useQueueStore();
    queue.start("lab");
    await vi.waitFor(() => expect(queue.model).not.toBeNull());
    queue.stop();
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).toContain("This cluster shows only your jobs");
  });

  it("?node= opens the node view as a dialog beside the map, and an unknown host opens nothing", async () => {
    const { pinia } = await loaded(cells);
    const open = await page(FabricView, "/remotes/lab/fabric?node=node0001", pinia);
    expect(open.html).toContain('aria-label="Node node0001"');
    expect(open.html).toContain('role="dialog"');
    expect(open.html).toContain("fv-node");
    const none = await page(FabricView, "/remotes/lab/fabric?node=not-a-node", pinia);
    expect(none.html).not.toContain("fv-node");
    const closed = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(closed.html).not.toContain("fv-node");
  });

  it("opening a node (double-click, Enter) puts it in the URL; Esc and Close take it out", async () => {
    const { pinia, store } = await loaded(cells);
    const { router, bindings } = await pageBindings("/remotes/lab/fabric?mode=jobs", pinia);
    const at = store.index!.indexOf.get("node0007")!;
    bindings.openNode(at);
    await vi.waitFor(() => expect(router.currentRoute.value.query.node).toBe("node0007"));
    // The mode stays.
    expect(router.currentRoute.value.query.mode).toBe("jobs");
    // Esc elsewhere on the page closes it.
    bindings.onKey({ key: "Escape", target: null, ctrlKey: false, metaKey: false, altKey: false });
    await vi.waitFor(() => expect(router.currentRoute.value.query.node).toBeUndefined());
    expect(router.currentRoute.value.query.mode).toBe("jobs");
    bindings.openNode(at);
    await vi.waitFor(() => expect(router.currentRoute.value.query.node).toBe("node0007"));
    bindings.closeNode();
    await vi.waitFor(() => expect(router.currentRoute.value.query.node).toBeUndefined());
  });

  it("clicking a job in the rail selects its nodes through the selection, and undo takes them back", async () => {
    const { pinia, store } = await loaded(cells);
    fake.queue.mockResolvedValue(cellsQueue);
    const queue = useQueueStore();
    queue.start("lab");
    await vi.waitFor(() => expect(queue.model).not.toBeNull());
    queue.stop();
    const { bindings } = await pageBindings("/remotes/lab/fabric?mode=jobs", pinia);
    const job = queue.model!.running[3];
    bindings.selectFromRail(job.nodes, "replace", `job ${job.job.id}`);
    expect(store.selection!.count()).toBe(job.nodes.length);
    expect(store.selection!.undoLabel()).toContain(job.job.id);
    store.selection!.undo();
    expect(store.selection!.count()).toBe(0);
  });

  it("hovering a node of a job lights the whole job and its rail row, a node of no job lights nothing", async () => {
    const { pinia } = await loaded(cells);
    fake.queue.mockResolvedValue(cellsQueue);
    const queue = useQueueStore();
    queue.start("lab");
    await vi.waitFor(() => expect(queue.model).not.toBeNull());
    queue.stop();
    const { bindings } = await pageBindings("/remotes/lab/fabric?mode=jobs", pinia);
    const model = queue.model!;
    const job = model.running[0];
    bindings.onMapHover({ kind: "node", node: job.nodes[2] });
    expect(bindings.lit.value).toEqual(job.nodes);
    expect(bindings.activeJobId.value).toBe(job.job.id);
    const free = model.colors.findIndex((c) => c === 0);
    bindings.onMapHover({ kind: "node", node: free });
    expect(bindings.lit.value).toBeNull();
    expect(bindings.activeJobId.value).toBeNull();
    // A job hovered in the rail wins over the map.
    bindings.onRailHover({ id: "7", nodes: [1, 2, 3] });
    expect(bindings.activeJobId.value).toBe("7");
    bindings.onRailHover(null);
    expect(bindings.activeJobId.value).toBeNull();
  });

  /** Run the queue and the traffic stores once, as the Traffic mode would, then stop them. */
  async function withTraffic(answer: TrafficAnswer | null, queue: QueueAnswer | null) {
    const pinia = (await loaded(cells)).pinia;
    if (queue !== null) {
      fake.queue.mockResolvedValue(queue);
      const q = useQueueStore();
      q.start("lab");
      await vi.waitFor(() => expect(q.model).not.toBeNull());
      q.stop();
    }
    if (answer !== null) {
      fake.traffic.mockResolvedValue(answer);
      const t = useTrafficStore();
      t.start("lab");
      await vi.waitFor(() => expect(t.answer).not.toBeNull());
      t.stop();
    }
    return pinia;
  }

  it("traffic mode names its source in a corner tag and in the panel: measured when it has data", async () => {
    const pinia = await withTraffic(cellsTraffic, cellsQueue);
    const { html } = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(html).toContain('data-testid="traffic-source-tag"');
    expect(html).toMatch(
      /data-testid="traffic-source-tag"[^>]*><span[^>]*>source<\/span> measured/,
    );
    expect(html).toMatch(/data-testid="traffic-source"[^>]*>\s*Measured/);
    // Both sources exist, so the user may pick.
    expect(html).toContain('data-testid="traffic-pick-measured"');
    expect(html).toContain('data-testid="traffic-pick-estimated"');
    // The payload's own words: the failed node, and the link the map has no cable for.
    expect(html).toContain("1 node gave no counters.");
    expect(html).toContain("leaf 2.11 ↔ cell 1");
    expect(html).toContain("12 nodes, busiest NIC 11.0 Gb/s");
  });

  it("with no measurement it falls back to the estimate and shows the reason", async () => {
    const empty: TrafficAnswer = {
      schema: 2,
      measured: false,
      links_stale: false,
      skipped_jobs: 0,
      hosts: {},
      links: [],
      notes: ["No measurement: no running job of yours."],
    };
    const pinia = await withTraffic(empty, cellsQueue);
    const { html } = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(html).toMatch(
      /data-testid="traffic-source-tag"[^>]*><span[^>]*>source<\/span> estimated/,
    );
    expect(html).toContain("No measurement: no running job of yours.");
    expect(html).not.toContain("Measured: No measurement");
    // Only one source has data: no picker.
    expect(html).not.toContain('data-testid="traffic-pick-measured"');
    // The summary names the tiers in the fabric's words.
    expect(html).toContain("leaf → cell");
    expect(html).toContain("cell → top");
  });

  it("with neither source it says so plainly", async () => {
    const pinia = await withTraffic(null, null);
    const { html } = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(html).toMatch(/data-testid="traffic-source-tag"[^>]*><span[^>]*>source<\/span> none/);
    expect(html).toContain("No running jobs to estimate from.");
    expect(html).toContain("No measurement yet.");
    expect(html).not.toContain('data-testid="traffic-tiers"');
  });

  it("the key fits the mode: states in State, no state block in Jobs, thickness in Traffic", async () => {
    const pinia = await withTraffic(cellsTraffic, cellsQueue);
    const state = await page(FabricView, "/remotes/lab/fabric", pinia);
    expect(state.html).toContain('data-testid="fabric-key-state"');
    expect(state.html).toContain("fk-state");
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).not.toContain("fk-state");
    expect(jobs.html).not.toContain('data-testid="fabric-key-traffic"');
    const traffic = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(traffic.html).toContain('data-testid="fabric-key-traffic"');
    expect(traffic.html).toContain("share of link rate");
    expect(traffic.html).toContain("no data");
    expect(traffic.html).not.toContain("fk-state");
  });

  it("each remote's row has a Fabric link to its page", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const remotes = useRemotesStore();
    const item = {
      name: "lab",
      transport: "ssh",
      host: "login.example.org",
      port: 22,
      user: "me",
      auth: "agent",
      hostkey_policy: "strict",
      remote_crab: "~",
      connected: true,
    } as RemoteListItem;
    remotes.items = [item, { ...item, name: "other site" }];
    const { html } = await page(RemotesView, "/remotes/lab/fabric", pinia);
    expect(html).toContain('href="/remotes/lab/fabric"');
    expect(html).toContain('href="/remotes/other%20site/fabric"');
    expect(html).toContain("Fabric</a>");
  });
});
