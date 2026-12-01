// Campaign editor flow on the sbatchman branch, against a real
// `crab web` on throwaway data dirs and a throwaway umbrella clone (playwright.config.ts). No
// cluster needed: validation, the YAML preview, save, the write into the umbrella and the delete
// warning are all local.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import yaml from "js-yaml";

test("validate, fix, save, replace and open a jobs file", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sbatchman/);

  const preview = page.locator("aside.yamlpane");
  const writeBar = page.getByRole("region", { name: "Write to umbrella" });
  const write = writeBar.getByRole("button", { name: "Save jobs file" });

  // A fresh campaign is not writable, and says why: the count sits next to the
  // button and opens the list; the preview does not repeat it.
  await expect(write).toBeDisabled();
  await expect(writeBar.getByRole("button", { name: /\d+ problems?/ })).toBeVisible();
  await expect(preview.getByText(/to fix before writing/)).toHaveCount(0);
  await writeBar.getByRole("button", { name: /\d+ problems?/ }).click();
  await expect(writeBar.getByText(/to fix before writing/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Fill the group: tag, SbatchMan config, nodes, one app with a wrapper path.
  await expect(page.locator(".samples")).toHaveCount(0); // no {var} in the tag yet
  await page.getByPlaceholder("e.g. run_{nodes}").fill("e2e_{nodes}");
  await page.getByLabel("SbatchMan config").fill("cpu");
  await page.getByPlaceholder("e.g. {nodes}", { exact: true }).fill("{nodes}");
  await page.getByRole("button", { name: "+ Add variable" }).first().click();
  const varRow = page.locator(".var-row").last();
  await varRow.getByPlaceholder("name").fill("nodes");
  await varRow.getByPlaceholder("values, comma separated").fill("2, 4");
  await varRow.getByPlaceholder("values, comma separated").blur();
  await expect(page.locator(".samples")).toContainText("e2e_2 · e2e_4");
  await page.getByRole("button", { name: "+ Add app" }).click();
  await page.getByTitle("Choose or change the wrapper").click();
  await page.getByPlaceholder(/Search wrappers/).fill("fixture/path_app.py");
  await page.getByRole("button", { name: /\+ Add "fixture\/path_app.py"/ }).click();

  await expect(writeBar.getByRole("button", { name: /problems?/ })).toHaveCount(0);
  // The header names the file the campaign gets on the cluster: the backend's slug of the
  // campaign name (lower-case, runs of non-alphanumerics become "-"), plus ".yaml".
  const campaignName = await page.getByPlaceholder("Jobs file name").inputValue();
  const slug = campaignName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  await expect(preview.getByText(`${slug || "jobs"}.yaml · 2 jobs`)).toBeVisible();

  // A blank variable name is flagged, and the preview is still valid YAML.
  await page.getByRole("button", { name: "+ Add variable" }).first().click();
  await writeBar.getByRole("button", { name: /\d+ problems?/ }).click();
  await expect(writeBar.getByText(/a variable has no name/)).toBeVisible();
  await page.keyboard.press("Escape");
  const doc = yaml.load(await preview.locator("pre").innerText()) as {
    jobs: Array<{ tag: string; config: string }>;
  };
  expect(doc.jobs[0]).toMatchObject({ tag: "e2e_{nodes}", config: "cpu" });

  // Write: the file lands in the umbrella's benchmarks folder (the first one by default) and the
  // notice names the next steps: sync, then launch on the cluster. Nothing is launched.
  await page.getByPlaceholder("Jobs file name").fill("e2e campaign");
  await page.locator(".var-row").last().getByTitle("Remove variable").click();
  await expect(write).toBeEnabled();
  await write.click();
  const saved = writeBar.locator(".written-path");
  await expect(saved).toHaveText("benchmarks/blink/e2e-campaign.yaml");
  await expect(writeBar.getByText("Not launched yet.")).toHaveCount(0);
  await expect(writeBar.getByText("sbatchman sync")).toBeVisible();
  await expect(
    writeBar.getByText("cd benchmarks/blink && sbatchman launch -f e2e-campaign.yaml --dry-run"),
  ).toBeVisible();
  await expect(
    writeBar.getByText("sbatchman launch -f e2e-campaign.yaml", { exact: true }),
  ).toBeVisible();
  const onDisk = yaml.load(readFileSync((await saved.getAttribute("title"))!, "utf8")) as {
    jobs: Array<{ tag: string; config: string }>;
  };
  expect(onDisk.jobs[0]).toMatchObject({ tag: "e2e_{nodes}", config: "cpu" });

  // Saving again replaces the file this page just saved, with no question.
  const pathOf = async () => (await saved.getAttribute("title"))!;
  await page.getByLabel("SbatchMan config").fill("cpu2");
  await write.click();
  await expect(writeBar.getByText("This file already exists in the umbrella.")).toHaveCount(0);
  await expect(saved).toHaveText("benchmarks/blink/e2e-campaign.yaml");
  const again = yaml.load(readFileSync(await pathOf(), "utf8")) as {
    jobs: Array<{ config: string }>;
  };
  expect(again.jobs[0].config).toBe("cpu2");

  // A name another file already has asks before replacing it.
  await page.getByPlaceholder("Jobs file name").fill("taken");
  await write.click();
  await expect(writeBar.getByText("This file already exists in the umbrella.")).toBeVisible();
  await writeBar.getByRole("button", { name: "Replace" }).click();
  await expect(saved).toHaveText("benchmarks/blink/taken.yaml");

  // An unsaved edit is guarded before Open; discarding opens the list. A hand-written file is
  // listed but disabled, with the reason; a file the editor wrote opens into the editor.
  await page.getByLabel("SbatchMan config").fill("gpu");
  await page.getByRole("button", { name: "Open…" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  const dialog = page.getByRole("dialog", { name: "Open a jobs file" });
  await expect(dialog.getByRole("button", { name: "hand-written.yaml" })).toBeDisabled();
  await expect(dialog.getByText(/Cannot open: .*has no preprocess script/)).toBeVisible();
  await dialog.getByRole("button", { name: "smoke.yaml" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByPlaceholder("Jobs file name")).toHaveValue("smoke");
  await expect(page.getByPlaceholder("e.g. run_{nodes}")).toHaveValue("a2a-smoke-{nodes}");
  await expect(page.locator("p.banner.info")).toContainText("Opened benchmarks/blink/smoke.yaml");

  // Nothing changed since the open, so New asks nothing; an edit makes it ask.
  await page.getByLabel("SbatchMan config").fill("changed");
  await page.getByRole("button", { name: "+ New" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByPlaceholder("Jobs file name")).toHaveValue("jobs");
});

test("shared variables are edited in Jobs file settings and read only in the group", async ({
  page,
}) => {
  await page.goto("/sbatchman");
  const preview = page.locator("aside.yamlpane");
  const rail = page.locator("aside.rail");
  const campaignEntry = rail.locator("li", { hasText: "Jobs file settings" });
  const groupEntry = rail.locator("li", { hasText: "untitled group" });

  // Three plain sections for the selected group, in order; the first has no heading.
  const cards = page.locator("section.sec");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toHaveAttribute("aria-label", "Group");
  await expect(cards.nth(1)).toContainText("Variables");
  await expect(cards.nth(1)).toContainText(/\d+ jobs?/);
  await expect(cards.nth(2)).toContainText("Experiment");
  await expect(groupEntry).toHaveClass(/on/);
  await expect(campaignEntry).not.toHaveClass(/on/);

  // The experiment name and description sit inside "Advanced", closed by default.
  const expCard = cards.nth(2);
  await expect(expCard.getByLabel("Experiment name")).toBeHidden();
  await expCard.locator("summary", { hasText: "Advanced" }).click();
  await expect(expCard.getByLabel("Experiment name")).toBeVisible();
  await expect(expCard.getByLabel("Description")).toBeVisible();
  await expCard.locator("summary", { hasText: "Advanced" }).click();

  // The group's own list is edited in its card and reaches jobs[].variables.
  type Doc = {
    variables?: Record<string, unknown[]>;
    jobs: Array<{ variables?: Record<string, unknown[]> }>;
  };
  const readDoc = async () => yaml.load(await preview.locator("pre").innerText()) as Doc;
  // One list: shared rows (dashed, read only) first, then the group's own editable rows.
  const ownVars = page.getByRole("group", { name: "Variables in this group", exact: true });
  const sharedRows = ownVars.locator(".shared-row");
  await expect(sharedRows).toHaveCount(0); // nothing shared yet
  await ownVars.getByRole("button", { name: "+ Add variable" }).click();
  await ownVars.getByPlaceholder("name").fill("size");
  await ownVars.getByPlaceholder("values, comma separated").fill("1, 2");
  await ownVars.getByPlaceholder("values, comma separated").blur();
  // Nothing references {size}: the row says so in its tooltip, not in a word on the row.
  await expect(ownVars.locator(".var-row")).toHaveAttribute("title", "not used here");
  let doc = await readDoc();
  expect(doc.variables).toBeUndefined();
  expect(doc.jobs[0]!.variables).toEqual({ size: [1, 2] });

  // Jobs file settings: selected from the rail, highlighted, and the cards give way to it.
  await campaignEntry.getByRole("button").click();
  await expect(campaignEntry).toHaveClass(/on/);
  await expect(groupEntry).not.toHaveClass(/on/);
  await expect(page.getByLabel("Configs file")).toBeVisible();
  await expect(page.getByPlaceholder("e.g. /home/user/CRAB")).toHaveCount(0);

  // The shared variables are edited here, once, and reach the top-level `variables`.
  const sharedEdit = page.getByRole("group", { name: "Shared variables", exact: true });
  await sharedEdit.getByRole("button", { name: "+ Add variable" }).click();
  await sharedEdit.getByPlaceholder("name").fill("iters");
  await sharedEdit.getByPlaceholder("values, comma separated").fill("10, 20, 30");
  await sharedEdit.getByPlaceholder("values, comma separated").blur();
  doc = await readDoc();
  expect(doc.variables).toEqual({ iters: [10, 20, 30] });
  expect(doc.jobs[0]!.variables).toEqual({ size: [1, 2] });

  // In the group the shared variable is a read only row of the same list, marked shared; it is
  // not used here (tooltip).
  await groupEntry.click();
  const iters = sharedRows.filter({ hasText: "iters" });
  await expect(iters).toContainText("10, 20, 30");
  await expect(iters).toContainText("shared");
  await expect(iters).toHaveAttribute("title", "not used here");
  await expect(sharedRows.locator("input")).toHaveCount(0);

  // Replace for this group (shown on hover): the shared row is marked replaced, the group list
  // gets a copy, the top-level list does not change.
  await iters.hover();
  await iters.getByRole("button", { name: "Replace for this group" }).click();
  await expect(iters).toContainText("replaced here");
  await expect(iters.getByRole("button")).toHaveCount(0);
  const copy = ownVars.locator(".var-row", { has: page.locator('input[value="iters"]') });
  await expect(copy).toContainText("replaces the shared one");
  doc = await readDoc();
  expect(doc.variables).toEqual({ iters: [10, 20, 30] });
  expect(doc.jobs[0]!.variables).toEqual({ size: [1, 2], iters: [10, 20, 30] });

  // Removing the group's copy brings the shared row back.
  await copy.getByTitle("Remove variable").click();
  await expect(iters).toHaveAttribute("title", "not used here");
  await expect(iters.getByRole("button", { name: "Replace for this group" })).toBeVisible();
  doc = await readDoc();
  expect(doc.jobs[0]!.variables).toEqual({ size: [1, 2] });

  // Removing the shared variable takes it out of the top level.
  await campaignEntry.getByRole("button").click();
  await sharedEdit.getByTitle("Remove variable").click();
  doc = await readDoc();
  expect(doc.variables).toBeUndefined();
  await groupEntry.click();
  await expect(groupEntry).toHaveClass(/on/);
  await expect(sharedRows).toHaveCount(0);
  await expect(cards).toHaveCount(3);
});

// ---- Umbrella-ready files ------------------------------------------------------------------
// The page works on the throwaway umbrella clone of playwright.config.ts (two benchmark folders
// and a configs template with one cluster block); the files it writes are read back from disk.

/** A QE-like group: a config, one app, and the wrapper attributes that need $CRAB_ROOT. */
async function fillQeGroup(page: Page): Promise<void> {
  await page.getByPlaceholder("e.g. run_{nodes}").fill("qe-alone");
  await page.getByLabel("SbatchMan config").fill("crab_qe_2");
  await page.getByPlaceholder("e.g. {nodes}", { exact: true }).fill("2");
  await page.getByRole("button", { name: "+ Add app" }).click();
  await page.getByTitle("Choose or change the wrapper").click();
  await page.getByPlaceholder(/Search wrappers/).fill("fixture/path_app.py");
  await page.getByRole("button", { name: /\+ Add "fixture\/path_app.py"/ }).click();
  for (const [key, value] of [
    ["input_file", "$CRAB_ROOT/examples/sbatchman/qe/si-scf.in"],
    ["pseudo_dir", "$CRAB_ROOT/examples/sbatchman/qe"],
  ]) {
    await page.getByRole("button", { name: "+ Add attribute" }).click();
    await page.getByPlaceholder("name").last().fill(key);
    await page.getByPlaceholder("value").last().fill(value);
  }
}

test("a QE-like campaign is written with the configs key and an unquoted heredoc", async ({
  page,
}) => {
  await page.goto("/sbatchman");
  await fillQeGroup(page);
  await page.getByPlaceholder("Jobs file name").fill("qe alone");
  await page.locator("aside.rail li", { hasText: "Jobs file settings" }).click();
  await page.getByLabel("Configs file").fill("../../.local/configs.x.yaml");

  const preview = page.locator("aside.yamlpane pre");
  await expect(preview).toContainText("configs: ../../.local/configs.x.yaml");
  await expect(preview).toContainText("<<JSON");
  await expect(preview).not.toContainText("<<'JSON'");
  await expect(preview).toContainText('"input_file": "$CRAB_ROOT/examples/sbatchman/qe/si-scf.in"');

  const writeBar = page.getByRole("region", { name: "Write to umbrella" });
  await writeBar.getByLabel("Benchmark folder").fill("qe");
  await writeBar.getByRole("button", { name: "Save jobs file" }).click();
  const saved = writeBar.locator(".written-path");
  await expect(saved).toHaveText("benchmarks/qe/qe-alone.yaml");
  const doc = yaml.load(readFileSync((await saved.getAttribute("title"))!, "utf8")) as {
    configs: string;
    jobs: Array<{ config: string; preprocess: string }>;
  };
  expect(Object.keys(doc)[0]).toBe("configs");
  expect(doc.configs).toBe("../../.local/configs.x.yaml");
  expect(doc.jobs[0].config).toBe("crab_qe_2");
  expect(doc.jobs[0].preprocess).toContain('config.json" <<JSON\n');
});

test("the page suggests the umbrella's folders and configs and derives configs:", async ({
  page,
}) => {
  await page.goto("/sbatchman");

  // The folder defaults to the first existing one and offers the others.
  const folder = page.getByLabel("Benchmark folder");
  await expect(folder).toHaveAttribute("placeholder", "blink");
  await expect(page.locator("#benchmark-folders option")).toHaveCount(2);
  await expect(page.locator("#sbatchman-config-names option")).toHaveCount(2);

  // Where the file will land follows the folder and the name: the full path is the tooltip of the
  // "benchmarks/" before the field (no line of its own).
  const writeBar = page.getByRole("region", { name: "Write to umbrella" });
  const where = writeBar.locator(".affix").first();
  await expect(where).toHaveAttribute("title", /\/benchmarks\/blink\/jobs\.yaml$/);
  await folder.fill("fresh");
  await expect(where).toHaveAttribute("title", /\/benchmarks\/fresh\/jobs\.yaml$/);

  // configs: is derived from the umbrella's filled configs file, and the field says so.
  await page.locator("aside.rail li", { hasText: "Jobs file settings" }).click();
  await expect(page.getByLabel("Configs file")).toHaveAttribute(
    "placeholder",
    "../../.local/configs.yaml",
  );
  await expect(page.locator("aside.yamlpane pre")).toContainText(
    "configs: ../../.local/configs.yaml",
  );

  // A folder name that is not one safe name blocks Save jobs file and says why.
  await folder.fill("a/b");
  await expect(page.getByRole("alert").filter({ hasText: "benchmark folder" })).toBeVisible();
  await expect(writeBar.getByRole("button", { name: "Save jobs file" })).toBeDisabled();
});
