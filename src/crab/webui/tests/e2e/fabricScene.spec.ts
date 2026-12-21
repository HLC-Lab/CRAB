/**
 * The fat-tree map (`FabricSceneMap`) on the physical7k fixture: a tree fabric uses it, a dragonfly
 * and the Jobs mode keep the old map, a wheel zoom walks the levels from the whole machine down to
 * the nodes, a spine lights its path to the core, and a node is hovered, selected by click and by
 * rectangle, and cleared with Esc. The fabric answer is served through `page.route`.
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

async function open(page: Page, name = "physical7k.json"): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: { ...fixture(name), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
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
  await page.goto("/remotes/lab/fabric");
}

const stage = (page: Page) => page.getByTestId("scene-map");
const level = async (page: Page) => (await stage(page).getAttribute("data-level")) ?? "";
const tileWidth = async (page: Page) => Number(await stage(page).getAttribute("data-tile-width"));

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
}

/** Zoom to leaf 4.1 of GPU island 4: the leaf is centred, a node tile sits under the middle. */
async function zoomToLeaf(page: Page): Promise<{ cx: number; cy: number }> {
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const box = (await stage(page).boundingBox())!;
  return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
}

test("a tree fabric uses the scene map; Jobs mode and a dragonfly keep the old one", async ({
  page,
}) => {
  await open(page);
  await expect(stage(page)).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-level", "A");
  await expect(page.locator("canvas.fm-canvas")).toHaveCount(1);
  // The jobs overlay is step Q6: until then the old map draws it.
  await page.getByRole("group", { name: "Map mode" }).getByRole("button", { name: "Jobs" }).click();
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator("canvas.fm-canvas")).toHaveCount(1);
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "State" })
    .click();
  await expect(stage(page)).toBeVisible();
});

test("a dragonfly keeps the old map", async ({ page }) => {
  await open(page, "dfly.json");
  await expect(page.locator("canvas.fm-canvas")).toBeVisible();
  await expect(stage(page)).toHaveCount(0);
});

test("a wheel zoom from the machine to a leaf walks the levels A to D and shows tiles", async ({
  page,
}) => {
  await open(page);
  await expect(stage(page)).toHaveAttribute("data-level", "A");
  const box = (await stage(page).boundingBox())!;
  // Over the GPU islands, which sit right of the three wide CPU islands.
  await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.6);
  const seen: string[] = [];
  for (let i = 0; i < 60 && (await level(page)) !== "D"; i++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(300);
    const now = await level(page);
    if (seen[seen.length - 1] !== now) seen.push(now);
  }
  expect(await level(page)).toBe("D");
  expect(await tileWidth(page)).toBeGreaterThanOrEqual(34);
  expect(seen.join("")).toMatch(/^A?B?C?D$/);
  expect(seen).toContain("B");
  expect(seen).toContain("C");
});

test("a click on a spine pins its path to the core, and Esc clears it", async ({ page }) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  const box = (await stage(page).boundingBox())!;
  // The spine bars run along the top of the island: probe across them until the card names one.
  let found = false;
  for (let y = box.y + 63; y < box.y + 83 && !found; y += 4) {
    for (let x = box.x + 160; x < box.x + box.width - 60 && !found; x += 10) {
      await page.mouse.move(x, y);
      await page.waitForTimeout(40);
      const card = page.getByTestId("fabric-card");
      found = (await card.count()) > 0 && /spine switch/.test((await card.textContent()) ?? "");
      if (found) await page.mouse.click(x, y);
    }
  }
  expect(found).toBe(true);
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "pinned");
  expect(Number(await stage(page).getAttribute("data-lit"))).toBeGreaterThan(0);
  // The spine's island is selected too.
  await expect(page.getByLabel("Hostlist")).not.toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(stage(page)).not.toHaveAttribute("data-lit-kind", "pinned");
  await expect(page.getByText("Nothing selected")).toBeVisible();
});

test("a node under the pointer shows its card, a click selects it, a rectangle selects many", async ({
  page,
}) => {
  await open(page);
  const { cx, cy } = await zoomToLeaf(page);
  expect(await level(page)).toBe("D");
  await page.mouse.move(cx, cy);
  const card = page.getByTestId("fabric-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText(/node\d+/);
  // The hover lights the node's path up to the core.
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "hover");
  // A click selects the node and the hostlist box says which.
  await page.mouse.click(cx, cy);
  const hostlist = page.getByLabel("Hostlist");
  await expect(hostlist).toHaveValue(/^node\d+$/);
  const one = await hostlist.inputValue();
  // Shift and drag draws a rectangle that adds the nodes inside it.
  await page.keyboard.down("Shift");
  await page.mouse.move(cx - 60, cy - 120);
  await page.mouse.down();
  await page.mouse.move(cx + 140, cy + 120, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(hostlist).not.toHaveValue(one);
  const many = await hostlist.inputValue();
  expect(many).toMatch(/node\[?\d/);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Nothing selected")).toBeVisible();
  await expect(hostlist).toHaveValue("");
});

test("the machine fit shows no card and no lit path until the pointer is on something", async ({
  page,
}) => {
  await open(page);
  await expect(page.getByTestId("fabric-card")).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute("data-lit", "0");
});
