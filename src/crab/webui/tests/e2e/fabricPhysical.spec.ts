/**
 * The map of a machine whose preset documents the network behind the Slurm switch tree
 * (`physical7k`: a core, 3 CPU islands and 7 GPU islands), and the node level: zooming from a leaf
 * into one node inside the map, with the leaf switch as a bar and a cable per NIC port. The fabric
 * and the node answer are the physical7k and node-documented fixtures served through `page.route`.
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

async function open(page: Page, query = "", width = 1440, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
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

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

test("a documented machine says so, and its groups carry the kind's name", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("network-tag")).toHaveText(/network: documented \(preset\)/);
  const tree = page.getByRole("tree", { name: "Groups" });
  await expect(tree.getByRole("treeitem", { name: /^GPU island 4 / })).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: /^CPU island 1 / })).toBeVisible();
});

test("the key explains the spine and bundle marks in this mode", async ({ page }) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  await expect(page.locator("[data-testid^=fabric-key-]").first()).toContainText(/spine/i);
});

test("a node deep link opens the node panel with the full path, and Esc leaves it", async ({
  page,
}) => {
  await open(page, "?node=node6481");
  const panel = page.getByTestId("fabric-node");
  await expect(panel.getByRole("heading", { name: "node6481" })).toBeVisible();
  await expect(page.getByTestId("node-documented")).toHaveText(/documented, not measured/);
  await expect(panel.getByTestId("node-specs")).toBeVisible();
  await expect(page.locator(".nv-svg")).toHaveCount(0);
  await expect(title(page)).toHaveText(
    /^Fabric\s*\/\s*lab\s*\/\s*GPU island 4\s*\/\s*leaf 4\.1\s*\/\s*node6481(\s*←)?\s*$/,
  );
  // The node panel docks beside the map: there is no second panel for the same node.
  await expect(panel).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/node=/);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab(\s*\/.*)?$/);
});

test("a crumb of the path leaves the node and zooms out to its group", async ({ page }) => {
  await open(page, "?node=node6481");
  await expect(page.getByTestId("fabric-node")).toBeVisible();
  await title(page).getByRole("button", { name: "GPU island 4" }).click();
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab\s*\/\s*GPU island 4(\s*←)?\s*$/);
});

test("zooming from the machine into an island, a leaf and a node, then Esc back out", async ({
  page,
}) => {
  await open(page);
  await expect(page.getByTestId("network-tag")).toBeVisible();
  await zoomToGroup(page, /^GPU island 4 /);
  await expect(title(page)).toHaveText(/GPU island 4/);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  await expect(title(page)).toHaveText(/GPU island 4\s*\/\s*leaf 4\.1(\s*←)?\s*$/);
  // Inside the leaf: hover a node and press Enter, which opens the hovered node and moves nothing.
  // The leaf is centred and its neighbours stay in view, so the probe stays on the middle of the map.
  const leafTitle = ((await title(page).textContent()) ?? "").replace(/\s+/g, "");
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.locator("canvas.fm-canvas").focus();
  let inside = false;
  for (let row = 0; row < 7 && !inside; row++) {
    for (let col = 0; col < 7 && !inside; col++) {
      await page.mouse.move(
        box.x + box.width * (0.47 + col * 0.01),
        box.y + box.height * (0.3 + row * 0.07),
      );
      await page.waitForTimeout(60);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(250);
      inside = (await page.getByTestId("fabric-node").count()) > 0;
    }
  }
  expect(inside).toBe(true);
  await expect(title(page)).toHaveText(/GPU island 4\s*\/\s*leaf 4\.\d+\s*\/\s*node\d+/);
  await expect(page.getByTestId("node-documented")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
  await expect(title(page)).toHaveText(/leaf 4\.\d+(\s*←)?\s*$/);
  expect(((await title(page).textContent()) ?? "").replace(/\s+/g, "")).toBe(leafTitle);
});

test("the node panel lists the interior details, and there is no second node view", async ({
  page,
}) => {
  await open(page, "?node=node6481");
  await expect(page.getByTestId("fabric-node")).toHaveCount(1);
  await expect(page.locator(".nv-svg")).toHaveCount(0);
  const specs = page.getByTestId("fabric-node").getByTestId("node-specs");
  await expect(specs).toBeVisible();
  const lines = await specs.locator("p").allTextContents();
  expect(lines.length).toBeGreaterThan(8);
  expect(lines.join(" ")).toMatch(/NIC\d/);
  expect(lines.join(" ")).toMatch(/GPU\d/);
});
