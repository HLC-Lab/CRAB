/**
 * The links of a documented machine (`physical7k`) and the move into a node: the key says what the
 * links are, a selection lights the links up to the core and Esc puts them out, and opening a node is
 * one eased move of the sheet out of the node's tile that Esc plays back (cut when the visitor asks for
 * reduced motion). The fabric and node answers are fixtures served through `page.route`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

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

async function open(page: Page, query = ""): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: { ...fixture("physical7k.json"), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No live state in this test.", nodes: {} },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No queue in this test.", jobs: [] },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-documented.json"), host } });
  });
  await page.goto(`/remotes/lab/fabric${query}`);
}

const title = (page: Page) => page.locator(".fv-title");
const key = (page: Page) => page.getByTestId("fabric-key-state");

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

/** Zoom into a leaf and open the first node found by hovering and pressing Enter. */
async function openANode(page: Page): Promise<void> {
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.locator("canvas.fm-canvas").focus();
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 7; col++) {
      await page.mouse.move(
        box.x + box.width * (0.25 + col * 0.08),
        box.y + box.height * (0.3 + row * 0.07),
      );
      await page.waitForTimeout(60);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      if ((await page.getByTestId("fabric-node").count()) > 0) return;
    }
  }
  throw new Error("no node opened");
}

test("the key names the links to the core", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("network-tag")).toBeVisible();
  await expect(key(page)).toContainText("core link");
});

test("a selected island lights its links up to the core, and Esc puts them out", async ({
  page,
}) => {
  await open(page);
  await expect(key(page)).not.toContainText("selected path");
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: /^GPU island 4 / });
  await row.focus();
  await page.keyboard.press("Space");
  await expect(key(page)).toContainText("selected path");
  await page.locator("canvas.fm-canvas").focus();
  await page.keyboard.press("Escape");
  await expect(key(page)).not.toContainText("selected path");
});

test("opening a node docks its panel and zooms to its tile; Esc brings the camera back", async ({
  page,
}) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const stage = page.getByTestId("scene-map");
  const before = Number(await stage.getAttribute("data-tile-width"));
  await openANode(page);
  const dock = page.getByTestId("fabric-node");
  await expect(dock).toBeVisible();
  await expect(dock.getByRole("heading", { level: 2 })).toBeVisible();
  await expect(stage).toHaveAttribute("data-level", "part");
  // The level turns to part while the camera is still on its way: wait for it to arrive.
  await expect
    .poll(async () => Number(await stage.getAttribute("data-tile-width")))
    .toBeGreaterThan(300);
  await page.keyboard.press("Escape");
  await expect(dock).toHaveCount(0);
  await expect(page).not.toHaveURL(/node=/);
  await page.waitForTimeout(700);
  const after = Number(await stage.getAttribute("data-tile-width"));
  expect(Math.abs(after - before)).toBeLessThan(before * 0.6 + 4);
});

test("the open node stays on the canvas, with its panel docked beside the map", async ({
  page,
}) => {
  await open(page);
  await openANode(page);
  const dock = page.getByTestId("fabric-node");
  await expect(dock).toBeVisible();
  await expect(page.getByTestId("scene-map")).toHaveAttribute("data-level", "part");
  const mapBox = (await page.locator(".fv-map").boundingBox())!;
  const dockBox = (await dock.boundingBox())!;
  expect(dockBox.x).toBeGreaterThanOrEqual(mapBox.x + mapBox.width - 1);
  await expect(page.locator(".nv-svg")).toHaveCount(0);
});

test("with reduced motion the camera cuts to a node and back", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await openANode(page);
  const dock = page.getByTestId("fabric-node");
  await expect(dock).toBeVisible();
  await expect(page.getByTestId("scene-map")).toHaveAttribute("data-level", "part");
  await page.keyboard.press("Escape");
  await expect(dock).toHaveCount(0);
  await expect(page.getByTestId("scene-map")).not.toHaveAttribute("data-level", "part");
});

test("a deep link to a node opens its panel beside the map", async ({ page }) => {
  await open(page, "?node=node6481");
  await expect(
    page.getByTestId("fabric-node").getByRole("heading", { name: "node6481" }),
  ).toBeVisible();
  await expect(page.locator(".nv-svg")).toHaveCount(0);
  await expect(title(page)).toContainText("node6481");
});
