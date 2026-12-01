/**
 * The Wrappers section offline: no cluster is connected, so only the built-in
 * This laptop target exists. Status lists it, the Library lists its wrappers,
 * and picking one shows its summary.
 *
 * Determinism: playwright.config.ts points CRAB_PATH_WRAPPERS at
 * tests/fixtures/wrappers, so the list holds the fixture wrappers and Status
 * reports "not a git clone" without asking GitHub. The assertions name only
 * fixture wrappers, so a developer's own local/wrappers cannot change them.
 */
import { expect, test } from "@playwright/test";

test("browse This laptop's wrappers offline", async ({ page }) => {
  // --- Status: This laptop is the only target -------------------------------
  await page.goto("/wrappers");
  await expect(page.getByRole("heading", { name: "Wrappers", level: 1 })).toBeVisible();
  // The tab's name carries the attention count after its label.
  await expect(page.getByRole("tab", { name: /^Status/ })).toHaveAttribute("aria-selected", "true");

  const laptop = page.getByRole("row", { name: /This laptop/ });
  await expect(laptop).toBeVisible();
  await expect(laptop).toContainText("not a git clone");
  await expect(page.getByRole("link", { name: "Connect a cluster" })).toHaveCount(0);
  // A wrapper without a registered binary is normal: a quiet line, no count, nothing red.
  await expect(page.getByText(/not registered on this machine\. That is normal\./)).toBeVisible();
  await expect(page.getByText("needs attention")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Status", exact: true })).toBeVisible();

  // --- Library: the tree lists the fixture wrappers --------------------------
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  await expect(page).toHaveURL(/tab=library/);
  const leaf = page.getByRole("button", { name: "path_app.py" });
  await expect(leaf).toBeVisible();
  // Registered only is on: receipt_app has no receipt here, so it is hidden until the box is off.
  const unregistered = page.getByRole("button", { name: "receipt_app.py" });
  await expect(unregistered).toHaveCount(0);
  const registeredOnly = page.getByRole("checkbox", { name: "Registered only" });
  await expect(registeredOnly).toBeChecked();
  await registeredOnly.uncheck();
  await expect(unregistered).toBeVisible();
  await registeredOnly.check();
  await expect(unregistered).toHaveCount(0);

  // --- Pick one: its summary shows what it measures --------------------------
  await leaf.click();
  // vue-router leaves the slash of a query value unencoded.
  await expect(page).toHaveURL(/tab=library&target=local&wrapper=fixture(%2F|\/)path_app\.py/);
  await expect(leaf).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible();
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

test("the Library tab and the tree work from the keyboard", async ({ page }) => {
  await page.goto("/wrappers");
  const library = page.getByRole("tab", { name: "Library", exact: true });
  await library.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tab=library/);

  // From the filter box, Tab walks the tree buttons until it reaches the leaf.
  await page.getByRole("searchbox", { name: "Filter wrappers" }).focus();
  const leaf = page.getByRole("button", { name: "path_app.py" });
  for (let i = 0; i < 12 && !(await leaf.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(leaf).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(leaf).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible();
});

test("a wrapper's detail shows its samples, a test result and its source", async ({ page }) => {
  await page.goto("/wrappers?tab=library&target=local&wrapper=fixture%2Fpath_app.py");
  await expect(page.getByRole("heading", { name: "path_app", level: 2 })).toBeVisible();

  // Samples: the two cases of the fixture that name this wrapper.
  const samples = page.locator("section.samples");
  await expect(samples.getByText("two-values")).toBeVisible();
  await expect(samples.getByText("not-a-number")).toBeVisible();
  await expect(samples.getByText("expects a parse error")).toBeVisible();

  // Test: runs the app's cases through the engine and says how many passed.
  await samples.getByRole("button", { name: "Test", exact: true }).click();
  await expect(samples.getByRole("status")).toContainText("2 ok");

  // Source: read-only, loaded on demand.
  const source = page.locator("section.source");
  await expect(source.locator("pre")).toHaveCount(0);
  await source.getByRole("button", { name: "Show source" }).click();
  await expect(source.locator("pre")).toContainText("class app(base)");
  await source.getByRole("button", { name: "Hide source" }).click();
  await expect(source.locator("pre")).toHaveCount(0);
});
