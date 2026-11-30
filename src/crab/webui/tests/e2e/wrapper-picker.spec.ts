// The wrapper picker and the app row on the SbatchMan page read the Wrappers list of this laptop
// (ADR-048), against the fixture wrappers (playwright.config.ts): fixture/path_app.py is
// registered (its program is on PATH), fixture/receipt_app.py has no receipt here.
//
// Saving a receipt writes into the CRAB checkout (`local/receipts`), which an e2e run must not
// touch, so the receipt call is answered by the test and its body is what is asserted.
import { expect, test, type Page } from "@playwright/test";

async function openPicker(page: Page) {
  await page.goto("/sbatchman");
  await page.getByRole("button", { name: "+ Add app" }).click();
  await page.getByTitle("Choose or change the wrapper").click();
  await expect(page.getByRole("dialog", { name: "Choose a wrapper" })).toBeVisible();
}

test("the picker lists registered wrappers first and registers a binary in place", async ({
  page,
}) => {
  await openPicker(page);
  const picker = page.getByRole("dialog", { name: "Choose a wrapper" });
  const registeredRow = picker.getByRole("button", { name: /path_app\.py/ });
  const unregisteredRow = picker.getByRole("button", { name: /receipt_app\.py/ });

  // Registered only is on: the wrapper with no program is hidden, and the picker says so.
  // The first listing starts the engine, which takes a few seconds.
  await expect(registeredRow).toBeVisible({ timeout: 20_000 });
  await expect(registeredRow.getByText("registered", { exact: true })).toBeVisible();
  await expect(unregisteredRow).toHaveCount(0);
  await expect(
    picker.getByText(/1 wrapper not registered on this machine is hidden/),
  ).toBeVisible();

  // Show all: the row is back, marked, with the inline Register binary.
  await picker.getByRole("button", { name: "Show all" }).click();
  await expect(unregisteredRow).toBeVisible();
  await expect(unregisteredRow.getByText("not registered")).toBeVisible();
  await expect(picker.getByRole("checkbox", { name: "Registered only" })).not.toBeChecked();

  let body: unknown = null;
  await page.route("**/api/wrappers/local/receipts", async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await picker.getByRole("button", { name: "Register binary" }).click();
  await picker.getByLabel(/Binary path on This laptop/).fill("/opt/fixture/receipt_app");
  await picker.getByRole("button", { name: "Save binary path" }).click();
  await expect
    .poll(() => body)
    .toEqual({
      id: "fixture-receipt-app",
      binary: "/opt/fixture/receipt_app",
      pre_run: [],
      launcher: "",
    });
});

test("a wrapper the jobs file uses stays listed and its app row says it is not registered", async ({
  page,
}) => {
  await openPicker(page);
  const picker = page.getByRole("dialog", { name: "Choose a wrapper" });
  await picker.getByRole("button", { name: "Show all" }).click();
  await picker.getByRole("button", { name: /receipt_app\.py/ }).click();

  // The app row warns about the wrapper it uses, and only about that one.
  const row = page.locator(".app-row");
  await expect(row.getByText("Not registered on this machine")).toBeVisible();
  await expect(row.getByRole("button", { name: "Register binary" })).toBeVisible();

  // Registered only is back on (a new visit to the picker keeps the box where it was left, so
  // turn it on again): the file's own wrapper is still listed, the others follow the filter.
  await page.getByTitle("Choose or change the wrapper").click();
  const picker2 = page.getByRole("dialog", { name: "Choose a wrapper" });
  await picker2.getByRole("checkbox", { name: "Registered only" }).check();
  await expect(picker2.getByRole("button", { name: /receipt_app\.py/ })).toBeVisible();
  await expect(picker2.getByRole("button", { name: /path_app\.py/ })).toBeVisible();
});
