/**
 * The node sheet on a phone. The diagram keeps its text at 10 px or more, so it is wider than the
 * sheet and scrolls sideways; a fade on the right edge says there is more, and goes away at the
 * end. On a window wide enough the diagram fits and nothing fades. The fabric and the node
 * answers are the real cells23, node-live and node-nvswitch fixtures served through `page.route`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { onOldMap } from "./oldMap";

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

async function open(page: Page, node: string, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...onOldMap("dfly", fixture("dfly.json")),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("dfly.state.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("dfly.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture(node), host } });
  });
  await page.goto("/remotes/lab/fabric?node=node0001");
  await expect(page.locator(".nv-svg")).toBeVisible();
}

for (const node of ["node-live.json", "node-nvswitch.json"]) {
  test(`${node} on a phone: text stays at 10 px, the sheet scrolls and fades at the edge`, async ({
    page,
  }) => {
    await open(page, node, 390, 844);
    const body = page.locator(".nv-body");
    // The diagram is drawn 1000 units wide: it must be wide enough that its 12-unit text is 10 px.
    const svg = (await page.locator(".nv-svg").boundingBox())!;
    expect(svg.width * (12 / 1000)).toBeGreaterThanOrEqual(10);
    await expect(body).toHaveClass(/\bmore\b/);
    await body.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await expect(body).not.toHaveClass(/\bmore\b/);
    await body.evaluate((el) => (el.scrollLeft = 0));
    await expect(body).toHaveClass(/\bmore\b/);
  });
}

test("on a wide window the diagram fits the drawer and nothing fades", async ({ page }) => {
  await open(page, "node-nvswitch.json", 1440, 900);
  await expect(page.locator(".nv-body")).not.toHaveClass(/\bmore\b/);
  const scrolls = await page
    .locator(".nv-body")
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(scrolls).toBe(false);
});
