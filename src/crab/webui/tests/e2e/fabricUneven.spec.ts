/**
 * An uneven tree on the real canvas: the hidden7k fabric has ten cells of leaves, and its 12-host
 * login leaf hangs straight under the top switch with no cell of its own. The map draws that leaf
 * as a small tile beside the cells, the group list names it "leaf 0.1" after the cells, and the
 * node picker never calls it a cell's leaf. The fabric, its states and the preview answer are the
 * committed fixtures served through `page.route`: no cluster is needed.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify), named `M13d-<view>-<theme>`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.CRAB_SHOTS_DIR;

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

const PICK_ANSWER = {
  ok: true,
  errors: [],
  warnings: [],
  layout_pick: {
    met: true,
    unavailable: null,
    reasons: [],
    facts: "preset",
    all_idle: false,
    busy: {},
    expected_start: null,
    groups: [
      { name: "victim", hosts: "node[7601-7612]", count: 12, leaves: ["sw0161"], above: ["top"] },
    ],
  },
  checked_at: "2026-12-20T10:00:00Z",
};

async function serve(page: Page): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/experiments$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...fixture("hidden7k.json"),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("hidden7k.state.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/layout-preview$/, (route) =>
    route.fulfill({ json: PICK_ANSWER }),
  );
}

type Theme = "dark" | "light";

async function shot(page: Page, view: string, theme: Theme = "dark"): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(
    (t) => document.documentElement.classList.toggle("light", t === "light"),
    theme,
  );
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(SHOTS, `M13d-${view}-${theme}.png`) });
}

const LEAF_ROW = { name: /leaf 0\.1/ };

test("the summary counts ten cells, and the group list names the login leaf after them", async ({
  page,
}) => {
  await serve(page);
  await page.goto("/remotes/lab/fabric");
  await expect(page.getByTestId("fabric-summary")).toHaveText(
    "7,612 nodes · 10 cells · 161 leaves",
  );
  await expect(page.getByRole("img", { name: /10 cells, 161 leaves, 7612 nodes/ })).toBeVisible();
  const rows = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem");
  // The top switch, then its ten cells and the bare leaf, all one level under it.
  await expect(rows).toHaveCount(12);
  await expect(rows.nth(1)).toContainText("cell 1");
  await expect(rows.nth(10)).toContainText("cell 10");
  await expect(rows.nth(11)).toContainText("leaf 0.1");
  await expect(rows.nth(11)).toHaveAttribute("aria-level", "2");
  await expect(rows.nth(11)).toHaveAttribute("title", /^sw0161 · 12 nodes$/);
  await shot(page, "fit", "dark");
  await shot(page, "fit", "light");
});

test("Enter on the login leaf's row zooms to it, and the leaf is drawn with its nodes", async ({
  page,
}) => {
  await serve(page);
  await page.goto("/remotes/lab/fabric");
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", LEAF_ROW);
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await shot(page, "zoom-leaf", "dark");
  await shot(page, "zoom-leaf", "light");
  // Space selects it: the result bar counts its twelve nodes.
  await row.focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("fabric-result")).toHaveText(
    /^12 nodes\s*·\s*1 leaf\s*·\s*GPUs unknown/,
  );
  await expect(page.getByTestId("fabric-result")).not.toContainText("0 cells");
  await shot(page, "selected", "dark");
});

test("the picker offers 'On one leaf switch' for the login leaf and never 'Within one cell'", async ({
  page,
}) => {
  await serve(page);
  await page.goto("/author");
  await page.locator(".rail li", { hasText: "Layout" }).click();
  await page.locator(".layout-editor .add-group").click();
  await page.locator(".layout-editor .group-name").fill("victim");
  await page.getByRole("button", { name: "Choose on cluster" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose nodes for victim on lab" });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel("Hostlist").fill("node[7601-7612]");
  await expect(dialog.getByLabel("On one leaf switch")).toBeChecked();
  await expect(dialog.getByLabel("Within one cell")).toHaveCount(0);
  await expect(dialog.getByTestId("picker-preview")).toHaveText(
    "Would run on 12 nodes, 1 leaf, all idle",
  );
  await shot(page, "picker", "dark");
  await shot(page, "picker", "light");

  // A leaf of a cell with the login leaf is in one cell no more: pin and count only.
  await dialog.getByLabel("Hostlist").fill("node[0001-0004,7601-7612]");
  await expect(dialog.getByLabel("Within one cell")).toHaveCount(0);
  await expect(dialog.getByLabel("On one leaf switch")).toHaveCount(0);
  await expect(dialog.getByLabel("These exact hosts")).toBeVisible();

  // Two leaves of one cell still offer it.
  await dialog.getByLabel("Hostlist").fill("node[0001-0004,0073-0076]");
  await expect(dialog.getByLabel("Within one cell")).toBeChecked();
});
