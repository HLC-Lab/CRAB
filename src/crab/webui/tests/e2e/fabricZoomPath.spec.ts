/**
 * The zoom path in the fabric page's header: "Fabric / lab" in the fit view, "Fabric / lab / cell 7"
 * zoomed into a cell and "... / leaf 7.4" zoomed into one of its leaves. Every crumb but the last is
 * a button that zooms back out to it; on a phone only the last crumb shows, with an arrow back out
 * one level. The fabric is the real cells23 answer served through `page.route`: no cluster is needed.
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

async function open(page: Page, width = 1440, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: { ...fixture("cells23.json"), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("cells23.state.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.queue.json") }),
  );
  await page.goto("/remotes/lab/fabric");
  await expect(page.getByRole("img", { name: /nodes/ }).first()).toBeVisible();
}

const title = (page: Page) => page.locator(".fv-title");

/** Zoom the map to the cell's row in the group list with the keyboard, as a user without a mouse would. */
async function zoomToCell(page: Page, label: string): Promise<void> {
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: new RegExp(`^${label} `) });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

/**
 * Double click along the middle of the canvas until the title names a leaf. The leaves of a cell
 * stand side by side with gaps between their columns, so the probe sweeps across the width.
 */
async function zoomToLeaf(page: Page): Promise<void> {
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  const fxs = [0.5, 0.475, 0.525, 0.45, 0.55, 0.425, 0.575, 0.4, 0.6, 0.375, 0.625, 0.35, 0.65];
  for (const fx of fxs) {
    await page.mouse.dblclick(box.x + box.width * fx, box.y + box.height * 0.5);
    await page.waitForTimeout(500);
    if (/leaf \d+\.\d+/.test((await title(page).textContent()) ?? "")) return;
  }
}

test("the fit view names only the remote, and the remote is not a button", async ({ page }) => {
  await open(page);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab$/);
  await expect(title(page).getByRole("button")).toHaveCount(0);
});

test("zoomed into a cell the path says so, and the remote zooms back out to the whole map", async ({
  page,
}) => {
  await open(page);
  await zoomToCell(page, "cell 7");
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab\s*\/\s*cell 7(\s*←)?\s*$/);
  await expect(title(page).locator("[aria-current=location]")).toHaveText("cell 7");
  await title(page).getByRole("button", { name: "lab" }).click();
  await page.waitForTimeout(500);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab$/);
});

test("zoomed into a leaf the cell is a crumb too, and it zooms back out to the cell", async ({
  page,
}) => {
  await open(page);
  await zoomToCell(page, "cell 7");
  await zoomToLeaf(page);
  await expect(title(page)).toHaveText(
    /^Fabric\s*\/\s*lab\s*\/\s*cell 7\s*\/\s*leaf 7\.\d+(\s*←)?\s*$/,
  );
  // The crumbs are buttons in tab order.
  const crumbs = title(page).getByRole("button");
  await crumbs.first().focus();
  await page.keyboard.press("Tab");
  await expect(title(page).getByRole("button", { name: "cell 7" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab\s*\/\s*cell 7(\s*←)?\s*$/);
});

test("on a phone only the last crumb shows, and the arrow zooms out one level", async ({
  page,
}) => {
  await open(page, 390, 844);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab$/);
  await page.getByRole("button", { name: "Show panel" }).click();
  await zoomToCell(page, "cell 7");
  await page.getByRole("button", { name: "Hide panel" }).click();
  await expect(title(page).locator(".fv-here")).toBeVisible();
  await expect(title(page).locator(".fv-here")).toHaveText("cell 7");
  await expect(title(page).getByRole("button", { name: "lab" })).toBeHidden();
  await expect(title(page).getByText("Fabric")).toBeHidden();
  const box = (await title(page).boundingBox())!;
  expect(box.height).toBeLessThan(30);
  await title(page).getByRole("button", { name: "Zoom out one level" }).click();
  await page.waitForTimeout(500);
  await expect(title(page).locator(".fv-here")).toHaveCount(0);
  await expect(title(page)).toHaveText(/^Fabric\s*\/\s*lab$/);
});
