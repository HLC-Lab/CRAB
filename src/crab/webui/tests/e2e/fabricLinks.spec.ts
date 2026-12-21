/**
 * The links of a documented machine (`physical7k`) and the move into a node: the key says what the
 * links are, a selection lights the links up to the core and Esc puts them out, and opening a node is
 * one eased move of the sheet out of the node's tile that Esc plays back (cut when the visitor asks for
 * reduced motion). The fabric and node answers are fixtures served through `page.route`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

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

async function open(page: Page, query = ""): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: { ...fixture("physical7k.json"), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No live state in this test.", nodes: {} },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No queue in this test.", jobs: [] },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-documented.json"), host } });
  });
  await page.goto(`/remotes/lab/fabric${query}`);
}

const title = (page: Page) => page.locator(".fv-title");
const key = (page: Page) => page.getByTestId("fabric-key-state");

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

/** Zoom into a leaf and open the first node found by hovering and pressing Enter. */
async function openANode(page: Page): Promise<void> {
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.locator("canvas.fm-canvas").focus();
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 7; col++) {
      await page.mouse.move(
        box.x + box.width * (0.25 + col * 0.08),
        box.y + box.height * (0.3 + row * 0.07),
      );
      await page.waitForTimeout(60);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      if ((await page.getByTestId("fabric-node").count()) > 0) return;
    }
  }
  throw new Error("no node opened");
}

/** Record the phase of the node sheet as it changes: opening, open, closing, gone. */
async function watchPhases(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __phases: string[] }).__phases = seen;
    const note = () => {
      const el = document.querySelector<HTMLElement>("[data-testid=fabric-node]");
      const phase = el?.dataset.phase ?? "?";
      // "closed" is the one frame between the move ending and the sheet leaving the page.
      const now = el === null || phase === "closed" ? "gone" : phase;
      if (seen[seen.length - 1] !== now) seen.push(now);
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-phase"],
    });
    note();
  });
}

const phases = (page: Page) =>
  page.evaluate(() => (window as unknown as { __phases: string[] }).__phases);

test("the key names the link to each core group", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("network-tag")).toBeVisible();
  await expect(key(page)).toContainText("link to each core group");
});

test("a selected island lights its links up to the core, and Esc puts them out", async ({
  page,
}) => {
  await open(page);
  await expect(key(page)).not.toContainText("lit: the selection up to the core");
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: /^GPU island 4 / });
  await row.focus();
  await page.keyboard.press("Space");
  await expect(key(page)).toContainText("lit: the selection up to the core");
  await page.locator("canvas.fm-canvas").focus();
  await page.keyboard.press("Escape");
  await expect(key(page)).not.toContainText("lit: the selection up to the core");
});

test("opening a node is one eased move out of its tile, and Esc plays it back", async ({
  page,
}) => {
  await open(page);
  await openANode(page);
  await expect(page.getByTestId("fabric-node")).toHaveAttribute("data-phase", "open");
  await watchPhases(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
  await expect(page).not.toHaveURL(/node=/);
  // The sheet went from open through closing to gone: it did not just vanish.
  expect(await phases(page)).toEqual(["open", "closing", "gone"]);
});

test("the sheet opens through an opening phase before it is open", async ({ page }) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  await watchPhases(page);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.locator("canvas.fm-canvas").focus();
  let opened = false;
  for (let row = 0; row < 7 && !opened; row++) {
    for (let col = 0; col < 7 && !opened; col++) {
      await page.mouse.move(
        box.x + box.width * (0.25 + col * 0.08),
        box.y + box.height * (0.3 + row * 0.07),
      );
      await page.waitForTimeout(60);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      opened = (await page.getByTestId("fabric-node").count()) > 0;
    }
  }
  expect(opened).toBe(true);
  await expect(page.getByTestId("fabric-node")).toHaveAttribute("data-phase", "open");
  expect((await phases(page)).slice(0, 3)).toEqual(["gone", "opening", "open"]);
});

test("with reduced motion the sheet is cut in and out, with no move between", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await openANode(page);
  await expect(page.getByTestId("fabric-node")).toHaveAttribute("data-phase", "open");
  await watchPhases(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
  expect(await phases(page)).toEqual(["open", "gone"]);
});

test("a deep link to a node has the sheet in place, with no move", async ({ page }) => {
  await open(page, "?node=node6481");
  await expect(page.locator(".nv-svg")).toBeVisible();
  await expect(page.getByTestId("fabric-node")).toHaveAttribute("data-phase", "closed");
  await expect(title(page)).toContainText("node6481");
});
