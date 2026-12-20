/**
 * Choosing a layout group's nodes on the cluster, end to end: the Layout pane's "Choose on
 * cluster" opens the fabric map as a dialog, a selection and a form make the group's fields, the
 * preview line says what `crab validate` found, and Use writes the group. The remotes, the fabric
 * (the real cells23 fixture) and the preview answer are served through `page.route`: no cluster
 * is needed. With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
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
    busy: { node0001: "allocated" },
    expected_start: "2026-12-20T14:30:00+01:00",
    groups: [
      {
        name: "victim",
        hosts: "node[0001-0004]",
        count: 4,
        leaves: ["sw0001"],
        above: ["cell001"],
      },
    ],
  },
  checked_at: "2026-12-20T10:00:00Z",
};

/** Serve the remotes list, the fabric of lab, an empty library and the preview answer. */
async function serve(page: Page, remotes: unknown[] = [REMOTE]): Promise<{ previews: unknown[] }> {
  const seen: { previews: unknown[] } = { previews: [] };
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: remotes }));
  await page.route(/\/api\/experiments$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: { ...fixture("cells23.json"), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("cells23.state.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/layout-preview$/, (route) => {
    seen.previews.push(route.request().postDataJSON());
    return route.fulfill({ json: PICK_ANSWER });
  });
  return seen;
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** Author page, Layout pane, one group named `victim`. */
async function openLayoutPane(page: Page): Promise<void> {
  await page.goto("/author");
  await page.locator(".rail li", { hasText: "Layout" }).click();
  await page.locator(".layout-editor .add-group").click();
  await page.locator(".layout-editor .group-name").fill("victim");
}

test("pick a leaf on the cluster: the preview line, then the group gets switch1 and the count", async ({
  page,
}) => {
  const seen = await serve(page);
  await openLayoutPane(page);
  await page.getByRole("button", { name: "Choose on cluster" }).click();

  const dialog = page.getByRole("dialog", { name: "Choose nodes for victim on lab" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("fabric-summary")).toHaveText(
    "4,248 nodes · 23 cells · 396 leaves",
  );
  // The page's own links are not in the dialog.
  await expect(dialog.getByRole("link", { name: "Remotes" })).toHaveCount(0);

  // Nothing selected yet: no form to choose, Apply is off.
  await expect(dialog.getByRole("button", { name: "Use nodes" })).toBeDisabled();

  // One leaf of the map, through the hostlist box (the same selection the map draws).
  await dialog.getByLabel("Hostlist").fill("node[0001-0004]");
  await expect(dialog.getByLabel("On one leaf switch")).toBeChecked();
  await expect(dialog.getByTestId("picker-preview")).toContainText(
    "Would run on 4 nodes, 1 leaf in 1 cell, 1 busy, expected start 14:30",
  );
  expect(seen.previews.length).toBeGreaterThan(0);
  // The dialog is for choosing nodes: no Traffic mode and no Copy hostlist. Its form is set in
  // the workspace's own type (the hostlist box's), not in a second one.
  await expect(dialog.getByRole("button", { name: "Traffic", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Copy hostlist" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Jobs", exact: true })).toBeVisible();
  const fontOf = (locator: ReturnType<typeof dialog.locator>) =>
    locator.evaluate((el) => {
      const style = getComputedStyle(el);
      return `${style.fontFamily} ${style.fontSize}`;
    });
  const hostlistFont = await fontOf(dialog.getByLabel("Hostlist"));
  expect(await fontOf(dialog.getByTestId("picker-preview"))).toBe(hostlistFont);
  expect(await fontOf(dialog.locator(".npd-form").first())).toBe(hostlistFont);
  await shot(page, "S16-picker-1600x1000");
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, "S16-picker-1280x800");

  await dialog.getByRole("button", { name: "Use 4 nodes" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".layout-editor .group-switch")).toHaveValue("switch1");
  await expect(page.locator(".layout-editor .group-amount")).toHaveValue("4");
  await expect(page.locator(".layout-editor .group-hosts")).toHaveValue("");
  await shot(page, "S16-layout-after-use");
});

test("two leaves of one cell offer within, and pin ties the file to the cluster", async ({
  page,
}) => {
  await serve(page);
  await openLayoutPane(page);
  await page.getByRole("button", { name: "Choose on cluster" }).click();
  const dialog = page.getByRole("dialog", { name: /Choose nodes for victim/ });
  await dialog.getByLabel("Hostlist").fill("node[0001-0004,0011-0014]");
  await expect(dialog.getByLabel("Within one cell")).toBeChecked();
  await expect(dialog.getByLabel("On one leaf switch")).toHaveCount(0);
  await shot(page, "P-ui-cells23-w1440-dark-picker-within");

  await dialog.getByLabel("These exact hosts").check();
  await expect(dialog).toContainText("This config then only runs on lab.");
  await dialog.getByRole("button", { name: "Use 8 nodes" }).click();
  await expect(page.locator(".layout-editor .group-hosts")).toHaveValue(
    "node0001, node0002, node0003, node0004, node0011, node0012, node0013, node0014",
  );
  await expect(page.locator(".layout-editor .g-note")).toContainText("only works on this cluster");
});

test("the dialog opens and closes from the keyboard alone, and focus comes back", async ({
  page,
}) => {
  await serve(page);
  await openLayoutPane(page);
  const choose = page.getByRole("button", { name: "Choose on cluster" });
  await choose.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: /Choose nodes for victim/ });
  await expect(dialog).toBeVisible();
  // Focus moved into the dialog.
  await expect(page.locator("[role=dialog] :focus")).toHaveCount(1);
  // Tab stays in the dialog.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  await expect(page.locator("[role=dialog] :focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(choose).toBeFocused();
});

test("without a connected cluster the action is disabled and says why", async ({ page }) => {
  await serve(page, []);
  await openLayoutPane(page);
  const choose = page.getByRole("button", { name: "Choose on cluster" });
  await expect(choose).toBeDisabled();
  await expect(choose).toHaveAttribute("title", "Connect a cluster to choose nodes on it");
});
