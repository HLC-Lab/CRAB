/**
 * The Wrappers page offline: one status line on top (this laptop's crab-wrappers clone), the
 * library below it, and picking a wrapper shows its summary.
 *
 * Determinism: playwright.config.ts points CRAB_PATH_WRAPPERS at
 * tests/fixtures/wrappers, so the list holds the fixture wrappers and the status line
 * reports "not a git clone" without asking GitHub. The assertions name only
 * fixture wrappers, so a developer's own local/wrappers cannot change them.
 */
import { expect, test, type Page } from "@playwright/test";

// Mounting the page runs `crab wrappers status` and `crab wrappers list` on the backend, each
// starting the engine: a few seconds on an idle laptop and longer when the e2e suite has the CPU
// busy, so wait for the page's own ready state instead of the default assertion timeout.
const READY = { timeout: 20_000 };

/** The page has settled: the tree is listed and the status line shows when it last checked. */
async function waitForLoaded(page: Page) {
  await expect(page.getByTestId("tree-column")).toBeVisible(READY);
  // "Check again" replaces "Checking GitHub…" once both calls of the mount have answered.
  await expect(
    page.getByTestId("wrappers-status").getByRole("button", { name: "Check again" }),
  ).toBeVisible(READY);
}

test("browse This laptop's wrappers offline", async ({ page }) => {
  // --- One page: a status line on top, the library below it ------------------
  await page.goto("/wrappers");
  await expect(page.getByRole("heading", { name: "Wrappers", level: 1 })).toBeVisible();
  await waitForLoaded(page);
  // No Status/Library tabs and no target picker: the page is the library of this laptop.
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Target" })).toHaveCount(0);

  const line = page.getByTestId("wrappers-status");
  await expect(line).toBeVisible();
  await expect(line).toContainText("not a git clone");
  await expect(line.getByRole("button", { name: "New wrapper" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect a cluster" })).toHaveCount(0);
  // A wrapper without a registered binary is normal: no text about it, no warning row, nothing red.
  await expect(page.getByText("That is normal")).toHaveCount(0);
  await expect(page.getByText(/Every wrapper loads/)).toHaveCount(0);
  await expect(page.getByTestId("used-unregistered")).toHaveCount(0);

  // --- The tree lists the fixture wrappers -----------------------------------
  const leaf = page.getByRole("button", { name: "path_app.py" });
  await expect(leaf).toBeVisible();
  // Registered only is on: receipt_app has no receipt here, so it is hidden until the box is off.
  const unregistered = page.getByRole("button", { name: "receipt_app.py" });
  await expect(unregistered).toHaveCount(0);
  // The box sits in the tree's column, not in a page header.
  const registeredOnly = page.getByTestId("tree-column").getByRole("checkbox", {
    name: "Registered only",
  });
  await expect(registeredOnly).toBeChecked();
  await registeredOnly.uncheck();
  await expect(unregistered).toBeVisible();
  await registeredOnly.check();
  await expect(unregistered).toHaveCount(0);

  // --- Pick one: its summary shows what it measures --------------------------
  await leaf.click();
  // vue-router leaves the slash of a query value unencoded.
  await expect(page).toHaveURL(/\?wrapper=fixture(%2F|\/)path_app\.py$/);
  await expect(leaf).toHaveAttribute("aria-current", "true");
  // The summary comes from `crab wrappers show`, its own engine start.
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible(READY);
  // A plain list of labelled rows, no section headings.
  await expect(page.getByRole("term").filter({ hasText: "Metrics" })).toBeVisible();
  await expect(page.getByRole("term").filter({ hasText: "Binary" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What it measures" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "How it runs" })).toHaveCount(0);
  const metric = page.locator("table.metrics tbody tr");
  await expect(metric).toHaveCount(1);
  await expect(metric).toContainText("t");
  await expect(metric).toContainText("convergence target");
});

test("the tree works from the keyboard", async ({ page }) => {
  await page.goto("/wrappers");
  await waitForLoaded(page);
  // From the filter box, Tab walks the tree buttons until it reaches the leaf.
  await page.getByRole("searchbox", { name: "Filter wrappers" }).focus();
  const leaf = page.getByRole("button", { name: "path_app.py" });
  for (let i = 0; i < 12 && !(await leaf.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(leaf).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(leaf).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible(READY);
});

test("a wrapper's detail shows its samples, a test result and its source", async ({ page }) => {
  await page.goto("/wrappers?wrapper=fixture%2Fpath_app.py");
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible(READY);

  // Samples: the two cases of the fixture that name this wrapper.
  const samples = page.locator("section.samples");
  await expect(samples.getByText("two-values")).toBeVisible();
  await expect(samples.getByText("not-a-number")).toBeVisible();
  await expect(samples.getByText("expects a parse error")).toBeVisible();

  // Test: runs the app's cases through the engine and says how many passed.
  await samples.getByRole("button", { name: "Test", exact: true }).click();
  await expect(samples.getByRole("status")).toContainText("2 ok", READY);

  // Source: read-only, loaded on demand.
  const source = page.locator("section.source");
  await expect(source.locator("pre")).toHaveCount(0);
  await source.getByRole("button", { name: "Show source" }).click();
  await expect(source.locator("pre")).toContainText("class app(base)", READY);
  await source.getByRole("button", { name: "Hide source" }).click();
  await expect(source.locator("pre")).toHaveCount(0);
});
