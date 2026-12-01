/**
 * The partner path on the local umbrella clone (ADR-048), in the order the umbrella docs walk it:
 * open the dashboard, look at the Wrappers, write a jobs file on SbatchMan, open it again, edit a
 * config on the Configs tab, and see the next step (`sbatchman sync`, then `sbatchman launch`).
 * The labels below are the ones the docs name, so renaming a button or a field breaks this test
 * on purpose.
 *
 * The server runs on the throwaway umbrella of playwright.config.ts (CRAB_UMBRELLA_ROOT), so no
 * real clone is touched. The spec puts the template back and removes its jobs file afterwards, so
 * the specs that run after it see the umbrella they expect.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import yaml from "js-yaml";

const TAG = "partner_{nodes}";
const CONFIG = "crab_run_{nodes}";
const FILE = "partner-scaling.yaml";

test("open the dashboard, write a jobs file, open it, edit a config, see the next step", async ({
  page,
  request,
}) => {
  // The umbrella root and its configs template, from the same API the page reads.
  await page.goto("/");
  await expect(page).toHaveURL(/\/sbatchman/);
  const token = (await page.locator('meta[name="crab-token"]').getAttribute("content")) ?? "";
  const info = (await (
    await request.get("/api/umbrella", { headers: { "x-crab-token": token } })
  ).json()) as { ok: boolean; root: string; template: string };
  expect(info.ok).toBe(true);
  const templatePath = join(info.root, info.template);
  const jobsFilePath = join(info.root, "benchmarks", "blink", FILE);
  const templateBefore = readFileSync(templatePath, "utf8");

  try {
    // --- The top bar: SbatchMan, Configs and Wrappers; no Remotes -------------------------
    const nav = page.getByRole("navigation");
    for (const name of ["SbatchMan", "Configs", "Wrappers"]) {
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(nav.getByRole("link", { name: "Remotes", exact: true })).toHaveCount(0);

    // --- Wrappers: the page lists the wrappers of this laptop ------------------------------
    await nav.getByRole("link", { name: "Wrappers", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Wrappers", level: 1 })).toBeVisible();
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(page.getByRole("button", { name: "path_app.py" })).toBeVisible({
      timeout: 20_000,
    });

    // --- SbatchMan: build a jobs file ------------------------------------------------------
    await nav.getByRole("link", { name: "SbatchMan", exact: true }).click();
    await expect(page).toHaveURL(/\/sbatchman/);
    await page.getByPlaceholder("Jobs file name").fill("Partner Scaling");
    const writeBar = page.getByRole("region", { name: "Write to umbrella" });
    await writeBar.getByLabel("Benchmark folder").fill("blink");

    const group = page.getByRole("region", { name: "Group", exact: true });
    await group.getByLabel(/^Tag/).fill(TAG);
    await group.getByLabel(/^SbatchMan config/).fill(CONFIG);
    await group.getByLabel(/^Nodes/).fill("{nodes}");
    await group.getByLabel(/^Processes per node/).fill("4");

    const groupVars = page.getByRole("group", { name: "Variables in this group", exact: true });
    await groupVars.getByRole("button", { name: "+ Add variable" }).click();
    await groupVars.getByPlaceholder("name").fill("nodes");
    await groupVars.getByPlaceholder("values, comma separated").fill("2, 4");
    await groupVars.getByPlaceholder("values, comma separated").blur();

    await page.getByRole("button", { name: "+ Add app" }).click();
    await page.getByTitle("Choose or change the wrapper").click();
    const picker = page.getByRole("dialog", { name: "Choose a wrapper" });
    await picker.getByRole("button", { name: /path_app\.py/ }).click();
    await page.getByLabel(/^Args/).fill("--size 8");

    // --- Save jobs file: the file lands in the clone, and the page names the next step -----
    await expect(writeBar.getByRole("button", { name: /\d+ problems?/ })).toHaveCount(0);
    await writeBar.getByRole("button", { name: "Save jobs file" }).click();
    const saved = writeBar.locator(".written-path");
    await expect(saved).toHaveText(`benchmarks/blink/${FILE}`);
    await expect(writeBar.getByText("Not launched yet.")).toHaveCount(0);
    await expect(writeBar.getByText("sbatchman sync")).toBeVisible();
    await expect(
      writeBar.getByText(`cd benchmarks/blink && sbatchman launch -f ${FILE} --dry-run`),
    ).toBeVisible();

    // The file on disk starts with `configs:`, the umbrella's filled copy of the template.
    const onDisk = yaml.load(readFileSync(jobsFilePath, "utf8")) as {
      configs: string;
      jobs: Array<Record<string, unknown>>;
    };
    expect(Object.keys(onDisk)[0]).toBe("configs");
    expect(onDisk.configs).toBe("../../.local/configs.yaml");
    expect(onDisk.jobs).toHaveLength(1);
    expect(onDisk.jobs[0]).toMatchObject({
      tag: TAG,
      config: CONFIG,
      variables: { nodes: [2, 4] },
    });
    const preprocess = String(onDisk.jobs[0]!.preprocess);
    const json = /<<'JSON'\n([\s\S]*?)\nJSON\n/.exec(preprocess)?.[1];
    expect(json).toBeTruthy();
    const config = JSON.parse(json!) as {
      global_options: Record<string, string>;
      experiments: Record<string, { apps: Record<string, Record<string, unknown>> }>;
    };
    expect(config.global_options).toMatchObject({ numnodes: "{nodes}", ppn: "4" });
    expect(Object.values(config.experiments)[0]!.apps["0"]).toMatchObject({
      path: "fixture/path_app.py",
      args: "--size 8",
    });

    // --- Open: a new file, then the saved one comes back into the editor -------------------
    await page.getByRole("button", { name: "+ New" }).click();
    await expect(page.getByPlaceholder("Jobs file name")).toHaveValue("jobs");
    await page.getByRole("button", { name: "Open…" }).click();
    const dialog = page.getByRole("dialog", { name: "Open a jobs file" });
    await dialog.getByRole("button", { name: FILE }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("Jobs file name")).toHaveValue("partner-scaling");
    await expect(page.getByPlaceholder("e.g. run_{nodes}")).toHaveValue(TAG);
    await expect(page.getByLabel("SbatchMan config")).toHaveValue(CONFIG);
    await expect(page.locator("p.banner.info")).toContainText(`Opened benchmarks/blink/${FILE}`);

    // --- Configs: the group links to its config; edit the time and save ---------------------
    await page.getByRole("link", { name: "Edit configs" }).click();
    await expect(page).toHaveURL(/\/configs\?cluster=leonardo&config=/);
    const card = page.getByRole("article", { name: `Config ${CONFIG}` });
    await expect(card).toBeVisible();
    await card.getByLabel("Time").fill("02:30:00");
    await page.getByRole("button", { name: "Save configs" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect(readFileSync(templatePath, "utf8")).toContain("02:30:00");

    // --- Back on SbatchMan the opened file is intact; saving it again shows the next step ---
    await page.getByRole("link", { name: "SbatchMan", exact: true }).click();
    await expect(page.getByPlaceholder("e.g. run_{nodes}")).toHaveValue(TAG);
    await page
      .getByRole("region", { name: "Group", exact: true })
      .getByLabel(/^Processes per node/)
      .fill("8");
    await writeBar.getByRole("button", { name: "Save jobs file" }).click();
    await expect(writeBar.getByText(`sbatchman launch -f ${FILE}`, { exact: true })).toBeVisible();
    await expect(writeBar.getByText("sbatchman sync")).toBeVisible();
    expect(readFileSync(jobsFilePath, "utf8")).toContain('"ppn": "8"');
  } finally {
    writeFileSync(templatePath, templateBefore);
    rmSync(jobsFilePath, { force: true });
  }
});
