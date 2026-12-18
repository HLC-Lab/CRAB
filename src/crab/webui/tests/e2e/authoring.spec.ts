/**
 * The critical authoring flow, end to end against a real `crab web`:
 * author a use case (basics, layout groups, experiment with two apps attached
 * to groups via `on`), save it, reload the app, reopen it from Browse, and
 * verify everything survived — including that a per-experiment layout
 * override forks from the global layout instead of starting blank.
 */
import { expect, test } from "@playwright/test";

test("author, save, reopen, override", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Author" }).click();

  // --- Basics ---------------------------------------------------------------
  await page.locator(".job-grid label.wide input").fill("e2e_use_case");
  await page.locator('label:has-text("Total nodes to allocate") input').fill("8");

  // --- Layout: two named groups, 50% each ------------------------------------
  await page.locator(".rail li", { hasText: "Layout" }).click();
  await page.locator(".layout-editor .add-group").click();
  await page.locator(".layout-editor .add-group").click();
  const groupNames = page.locator(".layout-editor .group-name");
  await expect(groupNames).toHaveCount(2);
  await groupNames.nth(0).fill("victim");
  await groupNames.nth(1).fill("aggressor");
  const measures = page.locator(".layout-editor .group-measure");
  await measures.nth(0).selectOption("share");
  await measures.nth(1).selectOption("share");
  const amounts = page.locator(".layout-editor .group-amount");
  await amounts.nth(0).fill("50");
  await amounts.nth(1).fill("50");

  // --- Experiment with two apps attached to the groups -----------------------
  await page.locator(".zone .add").click(); // + experiment
  await page.locator('.exp-edit label:has-text("Experiment name") input').fill("exp1");

  for (const [i, path] of ["blink/a2a.py", "others/g500.py"].entries()) {
    await page.getByRole("button", { name: "+ Add app" }).click();
    // Wrapper chip opens the picker; with no cluster connected the free-text
    // "+ Add" path is how a path gets in.
    await page.getByRole("button", { name: "Choose wrapper…" }).click();
    await page.getByPlaceholder("Search wrappers by name, path, or group…").fill(path);
    await page.locator(".wm-add").click();
    await expect(page.locator(".chip-text", { hasText: path })).toBeVisible();
    // None checked = every group.
    await expect(page.locator(".app").nth(i).locator(".on-all")).toHaveText("every group");
    // Attach to a group.
    await page
      .locator(".app")
      .nth(i)
      .getByRole("checkbox", { name: i === 0 ? "victim" : "aggressor" })
      .check();
  }

  // --- Save (name already set, so no prompt) and reload the whole app --------
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.reload();
  await page.getByRole("link", { name: "Author" }).click();

  // --- Reopen from Browse and verify everything survived ---------------------
  await page.getByRole("button", { name: "Browse…" }).click();
  await page.locator(".open-list li", { hasText: "e2e_use_case" }).click();

  await page.locator(".rail li", { hasText: "Basics" }).click();
  await expect(page.locator(".job-grid label.wide input")).toHaveValue("e2e_use_case");
  await expect(page.locator('label:has-text("Total nodes to allocate") input')).toHaveValue("8");

  await page.locator(".rail li", { hasText: "Layout" }).click();
  await expect(page.locator(".layout-editor .group-name")).toHaveCount(2);
  await expect(page.locator(".layout-editor .group-name").nth(0)).toHaveValue("victim");
  await expect(page.locator(".layout-editor .group-name").nth(1)).toHaveValue("aggressor");
  await expect(page.locator(".layout-editor .group-measure").nth(0)).toHaveValue("share");
  await expect(page.locator(".layout-editor .group-amount").nth(0)).toHaveValue("50");
  await expect(page.locator(".layout-editor .group-amount").nth(1)).toHaveValue("50");

  await page.locator(".rail .zone li", { hasText: "exp1" }).click();
  await expect(page.locator(".chip-text", { hasText: "blink/a2a.py" })).toBeVisible();
  await expect(page.locator(".chip-text", { hasText: "others/g500.py" })).toBeVisible();
  await expect(page.locator(".app").nth(0).getByRole("checkbox", { name: "victim" })).toBeChecked();
  await expect(
    page.locator(".app").nth(0).getByRole("checkbox", { name: "aggressor" }),
  ).not.toBeChecked();
  await expect(
    page.locator(".app").nth(1).getByRole("checkbox", { name: "aggressor" }),
  ).toBeChecked();

  // --- Layout override forks from the global layout --------------------------
  // Advanced is closed while the experiment has no layout or run overrides of its own.
  await expect(page.locator(".adv")).not.toHaveAttribute("open", "");
  await page.locator(".adv-head").click();
  await expect(page.locator(".place .inh")).toHaveText("inherited");
  await page.getByRole("button", { name: "Customize layout" }).click();
  await expect(page.locator(".place .inh")).toHaveText("override");
  // The inline editor opens pre-filled with the global groups, not blank.
  const ovNames = page.locator(".place-section .layout-editor .group-name");
  await expect(ovNames).toHaveCount(2);
  await expect(ovNames.nth(0)).toHaveValue("victim");
  await expect(ovNames.nth(1)).toHaveValue("aggressor");
  // Job-only fields are not offered for an experiment's layout.
  await expect(page.locator(".place-section .group-switch")).toHaveCount(0);
  await expect(page.locator(".place-section .group-hosts")).toHaveCount(0);
});

test("run settings: keep run files and save app output checkboxes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Author" }).click();
  await page.getByRole("button", { name: "{ } JSON" }).click();
  const json = page.locator(".jsonpane pre");

  await page.locator(".rail li", { hasText: "Run settings" }).click();
  const keep = page.getByLabel("Keep run files");
  const save = page.getByLabel("Save app output");
  await expect(keep).toBeChecked();
  await expect(save).toBeChecked();
  await expect(page.getByText("Check one run's size before a large job.")).toBeVisible();
  await expect(json).not.toContainText("save_app_output");
  await expect(json).not.toContainText("retain_files");

  await save.uncheck();
  await expect(json).toContainText('"save_app_output": false');
  await expect(json).not.toContainText("retain_files");

  await save.check();
  await expect(json).not.toContainText("save_app_output");
});
