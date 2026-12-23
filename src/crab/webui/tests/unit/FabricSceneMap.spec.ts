/**
 * The new map's shell, rendered on the server: what the page and the browser tests read from it
 * before (and without) any WebGL. Its behaviour is the controller's (stageController.spec.ts).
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

  const index = buildFabricIndex(cells.fabric);
  const input = layoutInputOf(cells.fabric, index);
  const render = async (states: ReturnType<typeof applyStates> | null) => {
    const { default: FabricSceneMap } = await load("/src/components/fabric/FabricSceneMap.vue");
    return renderToString(
      createSSRApp({
        render: () =>
          h(FabricSceneMap, { input, states, selection: new NodeSelection(index.hosts.length) }),
      }),
    );
  };

  it("names the whole map in one line, idle nodes included", async () => {
    const html = await render(applyStates(index, cells.states));
    const idle = expandHostlist(cells.states.idle).length;
    expect(html).toContain('data-testid="scene-map"');
    expect(html).toContain(`aria-label="23 cells, 396 leaves, 4248 nodes, ${idle} idle"`);
  });

  it("says nothing about idle without states, and keeps the tools before the key", async () => {
    const html = await render(null);
    expect(html).toContain('aria-label="23 cells, 396 leaves, 4248 nodes"');
    const order = [
      'class="fm-stage"',
      'aria-label="Zoom in"',
      "Fit the whole map",
      "Internals",
      "fm-sr",
    ];
    const at = order.map((part) => html.indexOf(part));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
