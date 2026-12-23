/**
 * Polish pass C on the real page: the canvas names groups as the list does, the node diagram's
 * boxes show their lines whole, the torus wrap labels read cleanly, and the facet row takes no
 * empty band. Fixtures are the committed answers served through `page.route`.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { onOldMap } from "./oldMap";

const SHOTS = process.env.CRAB_SHOTS_DIR;

type Name = "cells23" | "dfly" | "torus" | "lab4";
type Theme = "dark" | "light";

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

const REMOTE = {
  name: "lab",
  transport: "ssh",
  host: "login.example.org",
  port: 22,
  user: "me",
  auth: "agent",
  hostkey_policy: "strict",
  remote_crab: "~",
  connected: true,
};

async function serve(page: Page, name: Name, node = "node-live.json"): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...onOldMap(name, fixture(`${name}.json`)),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture(`${name}.state.json`) }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.traffic.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture(node), host } });
  });
}

async function shot(page: Page, fixtureName: string, view: string, theme: Theme = "dark") {
  if (!SHOTS) return;
  await page.evaluate(
    (t) => document.documentElement.classList.toggle("light", t === "light"),
    theme,
  );
  await page.waitForTimeout(450);
  const size = page.viewportSize()?.width ?? 1440;
  await page.screenshot({
    path: join(SHOTS, `P-fix-${fixtureName}-w${size}-${theme}-${view}.png`),
  });
}

async function open(page: Page, name: Name, query = "", width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await serve(page, name);
  await page.goto(`/remotes/lab/fabric${query}`);
  await expect(page.getByRole("img", { name: /nodes/ }).first()).toBeVisible();
  await page.waitForTimeout(450);
}

test("shots: the map in every mode and the torus", async ({ page }) => {
  await open(page, "cells23");
  await shot(page, "cells23", "state");
  await shot(page, "cells23", "state", "light");
  await open(page, "cells23", "?mode=traffic");
  await shot(page, "cells23", "traffic");
  await open(page, "cells23", "?mode=jobs");
  await shot(page, "cells23", "jobs");
  await page.unrouteAll();
  await open(page, "dfly");
  await shot(page, "dfly", "state");
  await page.unrouteAll();
  await open(page, "torus");
  await shot(page, "torus", "state");
  await shot(page, "torus", "state", "light");
});

test("shots: the node drawer for every node kind", async ({ page }) => {
  for (const node of ["node-live", "node-nvswitch", "node-cpu"]) {
    await page.unrouteAll();
    await page.setViewportSize({ width: 1440, height: 900 });
    await serve(page, "dfly", `${node}.json`);
    await page.goto("/remotes/lab/fabric?node=node0001");
    const drawer = page.getByTestId("fabric-node");
    await expect(drawer.getByRole("heading", { name: "node0001" })).toBeVisible();
    await expect(drawer.locator("svg.nv-svg")).toBeVisible();
    await shot(page, node, "node");
    if (node === "node-live") {
      await shot(page, node, "node", "light");
      await page.unrouteAll();
      await page.setViewportSize({ width: 390, height: 844 });
      await serve(page, "dfly", `${node}.json`);
      await page.goto("/remotes/lab/fabric?node=node0001");
      await expect(page.getByTestId("fabric-node").locator("svg.nv-svg")).toBeVisible();
      await shot(page, node, "node");
    }
  }
});

test("the node diagram cuts no line of a NIC or GPU box at the 1440 drawer", async ({ page }) => {
  for (const node of ["node-live", "node-nvswitch", "node-cpu"]) {
    await page.unrouteAll();
    await page.setViewportSize({ width: 1440, height: 900 });
    await serve(page, "dfly", `${node}.json`);
    await page.goto("/remotes/lab/fabric?node=node0001");
    const drawer = page.getByTestId("fabric-node");
    await expect(drawer.locator("svg.nv-svg")).toBeVisible();
    const cut = await drawer
      .locator("svg.nv-svg g.nic text, svg.nv-svg g.gpu text")
      .evaluateAll((els) => els.map((el) => el.textContent ?? "").filter((t) => t.includes("…")));
    expect(cut, node).toEqual([]);
  }
});

test("a facet adds no band: the tools row keeps its height and the count is in the result bar", async ({
  page,
}) => {
  await open(page, "cells23");
  const tools = page.locator(".fv-tools");
  const before = (await tools.boundingBox())!;
  const mapBefore = (await page.locator(".fv-map").boundingBox())!;
  // The row is one line of chips: no empty band under it.
  expect(before.height).toBeLessThan(55);
  await page.getByRole("button", { name: "Idle now" }).click();
  const result = page.locator(".fv-result");
  await expect(result.getByText("1,538 of 4,248 nodes match")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
  const after = (await tools.boundingBox())!;
  const mapAfter = (await page.locator(".fv-map").boundingBox())!;
  expect(after.height).toBe(before.height);
  expect(mapAfter.y).toBe(mapBefore.y);
  expect(mapAfter.height).toBe(mapBefore.height);
  await shot(page, "cells23", "facet");
  await result.getByRole("button", { name: "Select matching" }).click();
  await expect(page.getByTestId("fabric-result")).toContainText("1,538 nodes");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText("nodes match")).toHaveCount(0);
});

test("shots: jobs at cell level and the picker at 1024", async ({ page }) => {
  await open(page, "cells23", "?mode=jobs");
  await shot(page, "cells23", "jobs-cell");
  await page.unrouteAll();
  await page.setViewportSize({ width: 1024, height: 700 });
  await serve(page, "cells23");
  await page.route(/\/api\/experiments$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/remotes\/[^/]+\/layout-preview$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        errors: [],
        warnings: [],
        layout_pick: null,
        checked_at: "2026-12-20T10:00:00Z",
      },
    }),
  );
  await page.goto("/author");
  await page.locator(".rail li", { hasText: "Layout" }).click();
  await page.locator(".layout-editor .add-group").click();
  await page.locator(".layout-editor .group-name").fill("victim");
  await page.getByRole("button", { name: "Choose on cluster" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose nodes for victim on lab" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Hostlist").fill("node[0001-0004]");
  await page.waitForTimeout(600);
  await shot(page, "picker", "within");
});

test("shots: zoomed in, group names on the canvas fit their tiles", async ({ page }) => {
  await open(page, "cells23");
  const canvas = page.locator("canvas.fm-canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 220, box.y + 120);
  for (const [name, clicks] of [
    ["zoom-a", 3],
    ["zoom-b", 3],
  ] as const) {
    for (let i = 0; i < clicks; i++) await page.mouse.wheel(0, -300);
    await page.waitForTimeout(500);
    await shot(page, "cells23", name);
  }
});
