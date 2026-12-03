// Configs tab on the sbatchman branch, against a real `crab web` on throwaway data dirs and the
// throwaway umbrella of playwright.config.ts: edit a config, add one, add a cluster block, and
// see the new name offered by the jobs editor. The template and `site/` are put back afterwards,
// so the specs that run after this one see the umbrella they expect.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("edit a config, add a config and a cluster, and the jobs editor offers the new name", async ({
  page,
  request,
}) => {
  await page.goto("/configs");
  await expect(page).toHaveTitle(/Configs - CRAB/);
  await expect(page.getByRole("heading", { name: "Configs" })).toBeVisible();

  // The page shows the template relative to the umbrella; the API says where the umbrella is.
  const token = (await page.locator('meta[name="crab-token"]').getAttribute("content")) ?? "";
  const info = (await (
    await request.get("/api/umbrella", { headers: { "x-crab-token": token } })
  ).json()) as {
    root: string;
    template: string;
  };
  const umbrella = info.root;
  const templatePath = join(umbrella, info.template);
  const original = readFileSync(templatePath, "utf8");
  const siteFile = join(umbrella, "site", "e2e-site.env");

  try {
    // The first block's configs are listed; nothing is edited yet.
    const save = page.getByRole("button", { name: "Save configs" });
    await expect(save).toBeDisabled();
    const card = page.getByRole("article", { name: "Config crab_run_{nodes}" });
    await expect(card).toBeVisible();

    // An edit: the time of one config. A bad value is flagged next to its field and blocks Save.
    await card.getByLabel("Time").fill("soon");
    await expect(card.getByText(/Like 01:30:00/)).toBeVisible();
    await expect(save).toBeDisabled();
    await card.getByLabel("Time").fill("02:00:00");
    await expect(save).toBeEnabled();

    // A new config next to it.
    await page.getByRole("button", { name: "+ Add config" }).click();
    const added = page.getByRole("article", { name: /^Config / }).last();
    await added.getByRole("textbox", { name: /^Name/ }).fill("crab_e2e_new");
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect(save).toBeDisabled();

    const saved = readFileSync(templatePath, "utf8");
    expect(saved).toContain("02:00:00");
    expect(saved).toContain("crab_e2e_new");
    expect(saved).toContain('account: "{account}"'); // a site placeholder the form never touches

    // A new cluster block: its name, partition and QoS, then the skeleton and the site file.
    await page.getByRole("button", { name: "+ Add cluster" }).click();
    const form = page.locator("form.addform");
    await form.getByLabel("Cluster name").fill("e2e-site");
    await form.getByLabel("Partition").fill("e2e_part");
    await form.getByLabel("QoS").fill("e2e_qos");
    await form.getByRole("button", { name: "Add cluster", exact: true }).click();
    await expect(page.getByRole("tab", { name: "e2e-site" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(existsSync(siteFile)).toBe(true);
    expect(readFileSync(siteFile, "utf8")).not.toContain("e2e_part");
    expect(readFileSync(templatePath, "utf8")).toContain("e2e_part");
    expect(readFileSync(templatePath, "utf8")).toContain("e2e-site:");

    // The jobs editor offers the new config name without a reload (the nav keeps the stores).
    await page.getByRole("link", { name: "SbatchMan" }).click();
    await expect(page).toHaveURL(/\/sbatchman/);
    await expect(page.locator('#sbatchman-config-names option[value="crab_e2e_new"]')).toHaveCount(
      1,
    );
  } finally {
    writeFileSync(templatePath, original);
    rmSync(siteFile, { force: true });
  }
});

test("a group links to its config and the jobs file is intact when you come back", async ({
  page,
  request,
}) => {
  await page.goto("/sbatchman");
  const token = (await page.locator('meta[name="crab-token"]').getAttribute("content")) ?? "";
  const info = (await (
    await request.get("/api/umbrella", { headers: { "x-crab-token": token } })
  ).json()) as { root: string; template: string };
  const templatePath = join(info.root, info.template);
  const original = readFileSync(templatePath, "utf8");

  try {
    // A group with a tag and a config name the template defines.
    await page.getByPlaceholder("e.g. run_{nodes}").fill("link_{nodes}");
    await page.getByLabel("SbatchMan config").fill("crab_qe_{nodes}");

    // The link opens the config's cluster tab at that config.
    await page.getByRole("link", { name: "Edit configs" }).click();
    await expect(page).toHaveURL(/\/configs\?cluster=leonardo&config=/);
    await expect(page.getByRole("tab", { name: "leonardo" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const card = page.getByRole("article", { name: "Config crab_qe_{nodes}" });
    await expect(card).toBeVisible();

    // An unsaved edit survives a trip to the jobs file and back, and so does the jobs file.
    await card.getByLabel("Time").fill("03:00:00");
    await page.getByRole("link", { name: "SbatchMan" }).click();
    await expect(page.getByPlaceholder("e.g. run_{nodes}")).toHaveValue("link_{nodes}");
    await expect(page.getByLabel("SbatchMan config")).toHaveValue("crab_qe_{nodes}");
    await page.getByRole("link", { name: "Configs", exact: true }).click();
    await expect(
      page.getByRole("article", { name: "Config crab_qe_{nodes}" }).getByLabel("Time"),
    ).toHaveValue("03:00:00");

    // Saved there, the jobs file is still as it was.
    await page.getByRole("button", { name: "Save configs" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect(readFileSync(templatePath, "utf8")).toContain("03:00:00");
    await page.getByRole("link", { name: "SbatchMan" }).click();
    await expect(page.getByPlaceholder("e.g. run_{nodes}")).toHaveValue("link_{nodes}");
  } finally {
    writeFileSync(templatePath, original);
  }
});
