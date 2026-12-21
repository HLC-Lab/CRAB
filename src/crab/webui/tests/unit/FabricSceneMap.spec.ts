/**
 * `FabricSceneMap.vue` is a drop-in for `FabricMap.vue`: the same props, emits and exposed methods,
 * the same markup contract (a canvas image named by a one-line summary, a key strip after the stage).
 * Its behaviour is `SceneController`'s (fabricSceneController.spec.ts); this spec checks the shell, as
 * FabricMap.spec.ts does for the old map, by rendering the component's markup on the server.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Fabric } from "@/api/types";
import { applyStates, buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { buildSceneBundle } from "@/lib/fabricSceneUse";
import { expandHostlist } from "@/lib/hostlist";
import { NodeSelection } from "@/lib/selection";

function read(name: string): { fabric: Fabric; states: Record<string, string> } {
  const parse = (file: string) =>
    JSON.parse(
      readFileSync(fileURLToPath(new URL(`./../fixtures/fabric/${file}`, import.meta.url)), "utf8"),
    );
  return { fabric: parse(`${name}.json`).fabric, states: parse(`${name}.state.json`).states };
}

const cells = read("cells23");

// Cold module transforms are slow when the machine is busy.
vi.setConfig({ testTimeout: 30_000 });

describe("the scene map, rendered on the server", () => {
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

  it("the canvas is an image with the same one-line summary as the old map, and a key", async () => {
    const { default: FabricSceneMap } = await load("/src/components/fabric/FabricSceneMap.vue");
    const index = buildFabricIndex(cells.fabric);
    const input = layoutInputOf(cells.fabric, index);
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(FabricSceneMap, {
            input,
            states: applyStates(index, cells.states),
            selection: new NodeSelection(index.hosts.length),
          }),
      }),
    );
    const idle = expandHostlist(cells.states.idle).length;
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="23 cells, 396 leaves, 4248 nodes, ${idle} idle"`);
    expect(html).toContain('data-testid="scene-map"');
    expect(html).toContain("idle");
    expect(html).toContain(idle.toLocaleString("en-US"));
  });

  it("has the old map's stage, tools and key order, and an empty summary says nothing about idle", async () => {
    const { default: FabricSceneMap } = await load("/src/components/fabric/FabricSceneMap.vue");
    const index = buildFabricIndex(cells.fabric);
    const input = layoutInputOf(cells.fabric, index);
    const render = async (states: ReturnType<typeof applyStates> | null) =>
      renderToString(
        createSSRApp({
          render: () =>
            h(FabricSceneMap, { input, states, selection: new NodeSelection(index.hosts.length) }),
        }),
      );
    const html = await render(applyStates(index, cells.states));
    const stage = html.indexOf('class="fm-stage"');
    const key = html.indexOf('data-testid="fabric-key-state"');
    expect(stage).toBeGreaterThan(-1);
    expect(key).toBeGreaterThan(stage);
    const before = html.slice(stage, key);
    expect(before).toContain("<canvas");
    expect(before).toContain("fm-tools");
    expect(before).toContain('aria-label="Zoom in"');
    expect(before).toContain('aria-label="Zoom out"');
    expect(before).toContain(">Fit<");
    expect(html.slice(key)).not.toContain("<canvas");
    const bare = await render(null);
    expect(bare).not.toContain("fk-state");
    expect(bare).toContain('aria-label="23 cells, 396 leaves, 4248 nodes"');
  });

  it("takes a bundle the page built, and the old map's extra props, without rendering them", async () => {
    const { default: FabricSceneMap } = await load("/src/components/fabric/FabricSceneMap.vue");
    const index = buildFabricIndex(cells.fabric);
    const input = layoutInputOf(cells.fabric, index);
    const bundle = buildSceneBundle(input);
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(FabricSceneMap, {
            input,
            bundle,
            states: null,
            selection: new NodeSelection(index.hosts.length),
            overlay: null,
            lit: null,
            cableLoad: null,
            layout: null,
            cardExtra: null,
            mode: "state",
            source: "none",
            match: null,
            partial: false,
            version: 3,
          }),
      }),
    );
    expect(html).toContain('data-testid="scene-map"');
    expect(html).not.toContain("fabric-card");
  });
});
