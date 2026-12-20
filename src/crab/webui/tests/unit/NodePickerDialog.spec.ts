/**
 * The node picker dialog of the Layout pane, rendered on the server, and the one line of preview
 * under its form choice. The unit environment is plain node (no DOM), so the dialog is compiled by
 * a throwaway Vite server and rendered to a string, as `FabricView.spec.ts` does, with the API
 * client swapped for a fake whose answers are the real cells23 fixtures. What a click does is
 * tested where the logic lives: `layoutPicks.spec.ts` for the writing, and here for the preview
 * line, its debounce and its stale answers (pure functions and a timer, no component needed).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  FabricAnswer,
  FabricStateAnswer,
  LayoutPreviewAnswer,
  QueueAnswer,
  TrafficAnswer,
} from "@/api/types";
import { fromLayout } from "@/lib/config";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { expandHostlist } from "@/lib/hostlist";
import {
  PREVIEW_DELAY_MS,
  createPreviewRunner,
  levelNames,
  previewLine,
  type PreviewContext,
  type PreviewState,
} from "@/lib/layoutPicks";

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

const fake = {
  fabric: vi.fn<(name: string, opts?: { refresh?: boolean }) => Promise<FabricAnswer>>(),
  fabricState: vi.fn<(name: string) => Promise<FabricStateAnswer>>(),
  queue: vi.fn<(name: string) => Promise<QueueAnswer>>(),
  traffic: vi.fn<(name: string) => Promise<TrafficAnswer>>(),
  layoutPreview: vi.fn<(name: string, config: unknown) => Promise<LayoutPreviewAnswer>>(),
};
(globalThis as Record<string, unknown>).__pickerFakeApi = { remotes: fake };

const FAKE_CLIENT = `
export class ApiError extends Error {
  constructor(env, status) { super(env.message); this.code = env.code; this.status = status; }
}
export const api = globalThis.__pickerFakeApi;
`;

const LEAF = expandHostlist("node[0001-0004]");
const TWO_LEAVES = expandHostlist("node[0001-0004,0011-0014]");
const TWO_CELLS = expandHostlist("node[0001-0004,0181-0184]");

describe("the node picker dialog, rendered on the server", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let server: ViteDevServer;
  let NodePickerDialog: Component;
  let useFabricStore: () => ReturnType<typeof import("@/stores/fabric").useFabricStore>;
  let useAuthorStore: () => ReturnType<typeof import("@/stores/author").useAuthorStore>;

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
    const load = <T>(path: string) => server.ssrLoadModule(path) as Promise<T>;
    NodePickerDialog = (
      await load<{ default: Component }>("/src/components/author/NodePickerDialog.vue")
    ).default;
    useFabricStore = (
      await load<{ useFabricStore: typeof useFabricStore }>("/src/stores/fabric.ts")
    ).useFabricStore;
    useAuthorStore = (
      await load<{ useAuthorStore: typeof useAuthorStore }>("/src/stores/author.ts")
    ).useAuthorStore;
  });

  afterAll(async () => {
    await server.close();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function loaded() {
    fake.fabric.mockResolvedValue(cells.fabric);
    fake.fabricState.mockResolvedValue(cells.state);
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useFabricStore();
    await store.load("lab");
    store.startPolling("lab");
    await vi.waitFor(() => expect(store.states).not.toBeNull());
    store.stopPolling();
    const author = useAuthorStore();
    Object.assign(
      author.draft.layout,
      fromLayout({ groups: { A: { nodes: 2 }, B: { nodes: 2 } } }),
    );
    return { pinia, store, author };
  }

  const props = (initialHosts: string[], extra: Record<string, unknown> = {}) => ({
    remote: "lab",
    groupName: "A",
    groupIndex: 0,
    initialHosts,
    ...extra,
  });

  async function render(pinia: Pinia, p: Record<string, unknown>): Promise<string> {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: { render: () => null } },
        { path: "/remotes", component: { render: () => null } },
      ],
    });
    await router.push("/");
    await router.isReady();
    const app = createSSRApp({ render: () => h(NodePickerDialog, p) });
    app.use(pinia);
    app.use(router);
    return renderToString(app);
  }

  /** The dialog's own bindings (handlers, computeds) and the events it emits. */
  async function bindingsOf(pinia: Pinia, p: Record<string, unknown>) {
    const emit = vi.fn();
    let bindings: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- the compiled dialog's bindings
    const setup = (NodePickerDialog as unknown as { setup: (p: unknown, c: unknown) => unknown })
      .setup;
    const app = createSSRApp({
      setup() {
        bindings = setup(p, { emit, expose() {}, attrs: {}, slots: {} });
        return () => null;
      },
    });
    app.use(pinia);
    await renderToString(app);
    return { bindings, emit };
  }

  it("is titled with the group and the remote", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props(LEAF));
    expect(html).toContain("Choose nodes for A on lab");
    expect(html).toContain('role="dialog"');
  });

  it("offers a leaf selection the leaf, pin and count forms, in that order", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props(LEAF));
    const leaf = html.indexOf("On one leaf switch");
    const pin = html.indexOf("These exact hosts");
    const count = html.indexOf("Count only (placement is dropped)");
    expect(leaf).toBeGreaterThan(-1);
    expect(pin).toBeGreaterThan(leaf);
    expect(count).toBeGreaterThan(pin);
    expect(html).not.toContain("Within one");
    // The first form is the default.
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="leaf"[^>]*checked/);
    expect(html).toContain("Use 4 nodes");
  });

  it("offers a selection of two leaves of one cell within, named by the fabric's level", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props(TWO_LEAVES));
    expect(html).toContain("Within one cell");
    expect(html).not.toContain("On one leaf switch");
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="within"[^>]*checked/);
  });

  it("offers a selection across two cells only pin and count, and says pin ties the file", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props(TWO_CELLS));
    expect(html).not.toContain("On one leaf switch");
    expect(html).not.toContain("Within one");
    expect(html).toContain("These exact hosts");
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="pin"[^>]*checked/);
    expect(html).toContain("This config then only runs on lab.");
  });

  it("disables Apply and offers no form while nothing is selected", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props([]));
    expect(html).not.toContain('type="radio"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Use nodes/);
  });

  it("says how many of the group's hosts the cluster does not have", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props([...LEAF, "gone1", "gone2"]));
    expect(html).toContain("2 of the group&#39;s hosts were not found on lab.");
    expect(html).toContain("Use 4 nodes");
  });

  it("apply emits the selected host names and the chosen form", async () => {
    const { pinia } = await loaded();
    const { bindings, emit } = await bindingsOf(pinia, props(LEAF));
    bindings.apply();
    expect(emit).toHaveBeenCalledWith("apply", { nodes: LEAF, form: "leaf" });
  });

  it("apply with an empty selection emits nothing", async () => {
    const { pinia } = await loaded();
    const { bindings, emit } = await bindingsOf(pinia, props([]));
    bindings.apply();
    expect(emit).not.toHaveBeenCalledWith("apply", expect.anything());
  });

  it("a pick that shares a node with another group's pick shows the engine's message", async () => {
    const { pinia, author, store } = await loaded();
    author.applyGroupPick(store.index!, "lab", 1, LEAF, "leaf");
    const html = await render(pinia, props(expandHostlist("node[0003-0006]")));
    expect(html).toContain("share node node0003");
  });

  it("shows what the parent could not write", async () => {
    const { pinia } = await loaded();
    const html = await render(pinia, props(LEAF, { applyError: "Something stopped the write." }));
    expect(html).toContain("Something stopped the write.");
  });
});

describe("the preview line", () => {
  const index = buildFabricIndex(cells.fabric.fabric!);
  const names = levelNames(index);
  const ctx = (form: PreviewContext["form"]): PreviewContext => ({
    form,
    groupName: "A",
    leafName: names.leaf,
    unitName: names.unit,
  });
  const answer = (rest: Partial<LayoutPreviewAnswer>): PreviewState => ({
    kind: "answer",
    answer: { ok: true, errors: [], warnings: [], checked_at: "2026-12-20T10:00:00Z", ...rest },
  });
  const pickOf = (rest: Record<string, unknown> = {}) => ({
    met: true,
    all_idle: true,
    busy: {},
    reasons: [],
    groups: [
      { name: "A", hosts: "node[0001-0004]", count: 4, leaves: ["sw0001"], above: ["cell001"] },
    ],
    ...rest,
  });

  it("names the fabric's own levels", () => {
    expect(names).toEqual({ leaf: "leaf", unit: "cell" });
  });

  it("says nothing before the first change and while checking says so", () => {
    expect(previewLine({ kind: "idle" }, ctx("leaf"))).toBe("");
    expect(previewLine({ kind: "checking" }, ctx("leaf"))).toBe("Checking with crab validate…");
  });

  it("explains that errors in the config come first", () => {
    const state = answer({ ok: false, errors: ["global_options: no benchmark", "second"] });
    expect(previewLine(state, ctx("leaf"))).toBe(
      "The preview runs once the config has no errors. First: global_options: no benchmark",
    );
  });

  it("shows the pick's own reason when a strict unmet pick is what makes validate fail", () => {
    const text =
      "This cluster hides node details from users (Slurm PrivateData=nodes), so CRAB cannot pick nodes before the run.";
    const unmet = answer({
      ok: false,
      errors: [`the job's node layout could not be met: ${text}`],
      layout_pick: pickOf({ met: false, unavailable: text, groups: [] }),
    });
    expect(previewLine(unmet, ctx("leaf"))).toBe(text);
    const otherError = answer({
      ok: false,
      errors: ["global_options: no benchmark"],
      layout_pick: pickOf({ met: true, groups: [] }),
    });
    expect(previewLine(otherError, ctx("leaf"))).toBe(
      "The preview runs once the config has no errors. First: global_options: no benchmark",
    );
  });

  it("says a leaf or within pick cannot be previewed without a preset, a pin or count says nothing", () => {
    const state = answer({ layout_pick: null });
    const message = "No preset on this cluster's profile, so CRAB cannot preview the pick.";
    expect(previewLine(state, ctx("leaf"))).toBe(message);
    expect(previewLine(state, ctx("within"))).toBe(message);
    expect(previewLine(state, ctx("pin"))).toBe("");
    expect(previewLine(state, ctx("count"))).toBe("");
  });

  it("says why the engine could not pick, in the engine's own words", () => {
    const state = answer({
      layout_pick: pickOf({
        met: false,
        unavailable: "could not read the cluster's nodes (sinfo): timed out",
        groups: [],
      }),
    });
    expect(previewLine(state, ctx("leaf"))).toBe(
      "Could not read the cluster's nodes (sinfo): timed out",
    );
  });

  it("shows the engine's text as is for a site that hides node details", () => {
    const text =
      "This cluster hides node details from users (Slurm PrivateData=nodes), so CRAB cannot pick nodes before the run.";
    const state = answer({
      layout_pick: pickOf({ met: false, unavailable: text, groups: [] }),
    });
    expect(previewLine(state, ctx("leaf"))).toBe(text);
    expect(previewLine(state, ctx("within"))).toBe(text);
  });

  it("lists the reasons a pick is not met", () => {
    const state = answer({
      layout_pick: pickOf({
        met: false,
        reasons: ["switch1: 3 free nodes of 4", "within: no cell"],
      }),
    });
    expect(previewLine(state, ctx("leaf"))).toBe(
      "Not met: switch1: 3 free nodes of 4; within: no cell",
    );
  });

  it("says where a met pick would run, all idle", () => {
    expect(previewLine(answer({ layout_pick: pickOf() }), ctx("leaf"))).toBe(
      "Would run on 4 nodes, 1 leaf in 1 cell, all idle",
    );
  });

  it("counts several leaves and cells, and the busy nodes of this group", () => {
    const state = answer({
      layout_pick: pickOf({
        all_idle: false,
        busy: { node0001: "allocated", node0002: "mixed", node0999: "down" },
        groups: [
          {
            name: "A",
            hosts: "node[0001-0004,0011-0014]",
            count: 8,
            leaves: ["sw0001", "sw0002"],
            above: ["cell001"],
          },
        ],
      }),
    });
    expect(previewLine(state, ctx("within"))).toBe(
      "Would run on 8 nodes, 2 leaves in 1 cell, 2 busy",
    );
  });

  it("gives the expected start as the cluster's own clock", () => {
    const state = answer({
      layout_pick: pickOf({
        all_idle: false,
        busy: { node0001: "allocated" },
        expected_start: "2026-12-20T14:30:00+01:00",
      }),
    });
    expect(previewLine(state, ctx("leaf"))).toBe(
      "Would run on 4 nodes, 1 leaf in 1 cell, 1 busy, expected start 14:30",
    );
  });

  it("uses singular for one node and leaves a fabric without cells out of it", () => {
    const state = answer({
      layout_pick: pickOf({
        groups: [{ name: "A", hosts: "node0001", count: 1, leaves: ["sw0001"], above: ["c"] }],
      }),
    });
    expect(
      previewLine(state, { form: "leaf", groupName: "A", leafName: "switch", unitName: null }),
    ).toBe("Would run on 1 node, 1 switch, all idle");
  });

  it("reports a failed request", () => {
    expect(previewLine({ kind: "error", message: "the cluster is unreachable" }, ctx("leaf"))).toBe(
      "Preview failed: the cluster is unreachable",
    );
  });

  it("shows a conflict as it is", () => {
    expect(previewLine({ kind: "conflict", message: "sets share node" }, ctx("pin"))).toBe(
      "sets share node",
    );
  });
});

describe("asking the cluster, after the selection settles", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const ok = (id: string): LayoutPreviewAnswer => ({
    ok: true,
    errors: [],
    warnings: [],
    layout_pick: null,
    checked_at: id,
  });

  it("waits for the delay, shows checking meanwhile, then the answer", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async (arg: string) => ok(arg));
    const states: PreviewState[] = [];
    const runner = createPreviewRunner<string>({ run, onChange: (s) => states.push(s) });
    runner.schedule("one");
    expect(states).toEqual([{ kind: "checking" }]);
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledWith("one");
    expect(states.at(-1)).toEqual({ kind: "answer", answer: ok("one") });
  });

  it("asks once for a burst of changes, with the last one", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async (arg: string) => ok(arg));
    const runner = createPreviewRunner<string>({ run, onChange: () => {} });
    runner.schedule("a");
    await vi.advanceTimersByTimeAsync(300);
    runner.schedule("b");
    await vi.advanceTimersByTimeAsync(300);
    runner.schedule("c");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("c");
  });

  it("drops the answer of an older request that arrives after a newer one was asked", async () => {
    vi.useFakeTimers();
    const resolvers: Array<(a: LayoutPreviewAnswer) => void> = [];
    const run = vi.fn(
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- typed so run accepts the key
      (_arg: string) => new Promise<LayoutPreviewAnswer>((resolve) => resolvers.push(resolve)),
    );
    const states: PreviewState[] = [];
    const runner = createPreviewRunner<string>({ run, onChange: (s) => states.push(s) });
    runner.schedule("old");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    runner.schedule("new");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    expect(run).toHaveBeenCalledTimes(2);
    // The new answer arrives first, the old one after it: the old one must not replace it.
    resolvers[1](ok("new"));
    await vi.advanceTimersByTimeAsync(0);
    resolvers[0](ok("old"));
    await vi.advanceTimersByTimeAsync(0);
    const answers = states.filter((s) => s.kind === "answer");
    expect(answers).toEqual([{ kind: "answer", answer: ok("new") }]);
  });

  it("drops an answer that arrives after cancel, and a failure of a stale request", async () => {
    vi.useFakeTimers();
    let fail: (e: Error) => void = () => {};
    const run = vi.fn(() => new Promise<LayoutPreviewAnswer>((_, reject) => (fail = reject)));
    const states: PreviewState[] = [];
    const runner = createPreviewRunner<string>({ run, onChange: (s) => states.push(s) });
    runner.schedule("x");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    runner.cancel();
    fail(new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    expect(states.some((s) => s.kind === "error")).toBe(false);
  });

  it("turns a failed request into an error state", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => {
      throw new Error("the cluster is unreachable");
    });
    const states: PreviewState[] = [];
    const runner = createPreviewRunner<string>({ run, onChange: (s) => states.push(s) });
    runner.schedule("x");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    expect(states.at(-1)).toEqual({ kind: "error", message: "the cluster is unreachable" });
  });
});
