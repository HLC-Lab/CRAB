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
import type { FabricAnswer, FabricStateAnswer, RemoteListItem } from "@/api/types";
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
const lab = {
  fabric: {
    ...fixture<FabricAnswer>("lab4.json"),
    cached_at: "2026-01-01T00:00:00Z",
    from_cache: false,
  },
  state: fixture<FabricStateAnswer>("lab4.state.json"),
};

/** What the fake client answers; each test sets it before the store loads. */
const fake = {
  fabric: vi.fn<(name: string, opts?: { refresh?: boolean }) => Promise<FabricAnswer>>(),
  fabricState: vi.fn<(name: string) => Promise<FabricStateAnswer>>(),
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
  let RemotesView: Component;
  let useFabricStore: () => ReturnType<typeof import("@/stores/fabric").useFabricStore>;
  let useRemotesStore: () => ReturnType<typeof import("@/stores/remotes").useRemotesStore>;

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
    RemotesView = (await load<{ default: Component }>("/src/views/RemotesView.vue")).default;
    useFabricStore = (
      await load<{ useFabricStore: typeof useFabricStore }>("/src/stores/fabric.ts")
    ).useFabricStore;
    useRemotesStore = (
      await load<{ useRemotesStore: typeof useRemotesStore }>("/src/stores/remotes.ts")
    ).useRemotesStore;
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
    expect(html).toContain('placeholder="node[0001-0003]"');
    expect(html).toContain("Nothing selected");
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
    expect(html).toContain("No live node state");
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

  it("the mode comes from the URL: jobs shows its note in the side panel, and a reload keeps it", async () => {
    const { pinia } = await loaded(cells);
    const jobs = await page(FabricView, "/remotes/lab/fabric?mode=jobs", pinia);
    expect(jobs.html).toContain("Jobs on the map come in the next step.");
    expect(jobs.html).toContain('id="fabric-panel"');
    const traffic = await page(FabricView, "/remotes/lab/fabric?mode=traffic", pinia);
    expect(traffic.html).toContain("Traffic on the map comes in the next step.");
    // Switching the mode is a router replace: the URL gains `?mode=`, and loses it for State.
    await jobs.router.replace({ query: { mode: "traffic" } });
    expect(jobs.router.currentRoute.value.fullPath).toBe("/remotes/lab/fabric?mode=traffic");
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
