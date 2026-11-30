// The Wrappers tab counts one kind of unregistered wrapper: the ones the open jobs file uses.
// Fixture wrappers (playwright.config.ts): fixture/receipt_app.py has no receipt here, so it is
// unregistered; fixture/path_app.py is registered. The jobs file lives in the page's store, so the
// trip to the Wrappers page goes through the nav link, not a reload.
import { expect, test } from "@playwright/test";

test("an unregistered wrapper counts only once the open jobs file uses it", async ({ page }) => {
  await page.goto("/sbatchman");
  const nav = page.getByRole("navigation");

  // No wrapper in the file: the Wrappers page shows no count (every wrapper loads).
  await nav.getByRole("link", { name: "Wrappers" }).click();
  const status = page.getByRole("tab", { name: /^Status/ });
  await expect(
    page.getByRole("heading", { name: /Every wrapper loads on This laptop/ }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(status.locator(".count")).toHaveCount(0);
  await expect(page.getByTestId("used-unregistered")).toHaveCount(0);

  // A registered wrapper in the file changes nothing.
  await nav.getByRole("link", { name: "SbatchMan" }).click();
  await page.getByRole("button", { name: "+ Add app" }).click();
  await page.getByTitle("Choose or change the wrapper").click();
  await page.getByPlaceholder(/Search wrappers/).fill("fixture/path_app.py");
  await page
    .getByRole("button", { name: /path_app\.py/ })
    .first()
    .click();
  await nav.getByRole("link", { name: "Wrappers" }).click();
  await expect(page.getByRole("heading", { name: /Every wrapper loads/ })).toBeVisible();
  await expect(status.locator(".count")).toHaveCount(0);

  // The unregistered one in the file: the tab says 1 and the Status page names it.
  await nav.getByRole("link", { name: "SbatchMan" }).click();
  await page.getByTitle("Choose or change the wrapper").click();
  await page.getByPlaceholder(/Search wrappers/).fill("fixture/receipt_app.py");
  // Registered only hides it (nothing uses it yet): the picker says so, and Show all lists it.
  await page.getByRole("button", { name: "Show all" }).click();
  await page
    .getByRole("button", { name: /receipt_app\.py/ })
    .first()
    .click();
  await nav.getByRole("link", { name: "Wrappers" }).click();
  await expect(status.locator(".count")).toHaveText("1");
  const used = page.getByTestId("used-unregistered");
  await expect(used.getByText("fixture/receipt_app.py")).toBeVisible();
  await expect(used.getByRole("button", { name: "Import binary" })).toBeVisible();
  // The row of the laptop in the table says it too.
  await expect(page.getByText(/1 used by your jobs file, not registered/)).toBeVisible();
});
