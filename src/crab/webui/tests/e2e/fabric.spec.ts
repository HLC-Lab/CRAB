/**
 * The fabric page, smoke only: open it from a remote's row, read the summary, type a hostlist and
 * see the selection, dim with a facet, switch the mode and reload, and see an unavailable fabric
 * say why. The fabric and its node states are the real cells23 and lab4 fixtures, served through
 * `page.route`: no cluster is needed. M12 extends this with keyboard and accessibility flows.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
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

/** Serve the remotes list and the fabric of every remote from fixtures. */
async function serve(page: Page, name: "cells23" | "lab4" | "unavailable"): Promise<void> {
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) => {
    if (name === "unavailable") {
      return route.fulfill({
        json: {
          schema: 2,
          fabric: null,
          available: false,
          note: "crab is not installed on this cluster",
          cached_at: "",
          from_cache: false,
        },
      });
    }
    return route.fulfill({
      json: { ...fixture(`${name}.json`), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    });
  });
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture(`${name === "lab4" ? "lab4" : "cells23"}.state.json`) }),
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test("a remote's row opens its fabric, and the summary counts the cluster", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes");
  await page.getByRole("link", { name: "Fabric of lab" }).click();
  await expect(page).toHaveURL(/\/remotes\/lab\/fabric$/);
  await expect(page.getByTestId("fabric-summary")).toHaveText(
    "4,248 nodes · 23 cells · 396 leaves",
  );
  await expect(
    page.getByRole("img", { name: /23 cells, 396 leaves, 4248 nodes, 1538 idle/ }),
  ).toBeVisible();
  await expect(page.getByTestId("fabric-result")).toContainText("Nothing selected");
  await shot(page, "fabric-overview");
});

test("typing a hostlist selects those nodes and the result bar counts them", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const box = page.getByLabel("Hostlist");
  await box.fill("node[0001-0010]");
  const result = page.getByTestId("fabric-result");
  await expect(result).toContainText("10 nodes");
  await expect(result).toContainText("1 cell");
  await expect(result).toContainText("1 leaf");
  await expect(result).toContainText("4 GPUs/node");
  // Leaving the box shows the selection's own compact hostlist.
  await page.getByRole("button", { name: "Clear", exact: true }).focus();
  await expect(box).toHaveValue("node[0001-0010]");
  await shot(page, "fabric-selected");
  // A malformed list says why and keeps the selection.
  await box.fill("node[0001-");
  await box.press("Enter");
  await expect(page.locator("#fabric-hostlist-note")).not.toBeEmpty();
  await expect(result).toContainText("10 nodes");
});

test("a facet dims and recounts, and Select matching picks those nodes", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  await page.getByRole("button", { name: "Idle now" }).click();
  await expect(page.getByText("1,538 of 4,248 nodes match")).toBeVisible();
  await page.getByRole("group", { name: "Partition" }).getByRole("button", { name: /cpu/ }).click();
  await expect(page.getByText("278 of 4,248 nodes match")).toBeVisible();
  await page.getByRole("button", { name: "Select matching" }).click();
  await expect(page.getByTestId("fabric-result")).toContainText("278 nodes");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText("nodes match")).toHaveCount(0);
});

test("the mode lives in the URL and survives a reload", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  await page.getByRole("group", { name: "Map mode" }).getByRole("button", { name: "Jobs" }).click();
  await expect(page).toHaveURL(/\?mode=jobs$/);
  await expect(page.getByTestId("fabric-mode-note")).toHaveText(
    "Jobs on the map come in the next step.",
  );
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Map mode" }).getByRole("button", { name: "Jobs" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "State" })
    .click();
  await expect(page).toHaveURL(/\/fabric$/);
});

test("a flat cluster without node state still opens", async ({ page }) => {
  await serve(page, "lab4");
  await page.goto("/remotes/lab/fabric");
  await expect(page.getByTestId("fabric-summary")).toHaveText("4 nodes");
  await expect(page.getByText("No live node state").first()).toBeVisible();
  await shot(page, "fabric-lab4");
});

test("an unavailable fabric says why and offers a retry", async ({ page }) => {
  await serve(page, "unavailable");
  await page.goto("/remotes/lab/fabric");
  await expect(page.locator(".fv-message")).toContainText("crab is not installed on this cluster");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});
