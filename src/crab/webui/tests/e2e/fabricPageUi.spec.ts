/**
 * The page around the fabric map (polish pass B): the node sheet over the app's top bar on a
 * phone, the node diagram's text size, the Jobs rail on a phone, the app's own nav at 390 px, the
 * display names in the group list, a double click on a row, a facet that does not move the map,
 * the Filters disclosure and the closed side panel on a phone, and the panel button named for the
 * mode. The fabrics, states, queue and node answers are the committed fixtures served through
 * `page.route`: no cluster is needed.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify), named
 * `P-ui-<fixture>-<w1440|w390>-<dark|light>-<view>`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { onOldMap } from "./oldMap";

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

type Name = "cells23" | "lab4" | "hidden7k" | "torus" | "dfly";

async function serve(page: Page, name: Name, node = "node-live.json"): Promise<void> {
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...onOldMap(name, fixture(`${name}.json`)),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture(`${name}.state.json`) }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture(node), host } });
  });
}

type Theme = "dark" | "light";

async function shot(page: Page, fixtureName: string, view: string, theme: Theme = "dark") {
  if (!SHOTS) return;
  await page.evaluate(
    (t) => document.documentElement.classList.toggle("light", t === "light"),
    theme,
  );
  const width = page.viewportSize()?.width === 390 ? "w390" : "w1440";
  await page.screenshot({
    path: join(SHOTS, `P-ui-${fixtureName}-${width}-${theme}-${view}.png`),
  });
}

const PHONE = { width: 390, height: 844 };

test("on a phone the node sheet's Close button is above the app's top bar", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await serve(page, "dfly");
  await page.goto("/remotes/lab/fabric?node=node0001");
  const sheet = page.getByTestId("fabric-node");
  await expect(sheet.getByRole("heading", { name: "node0001" })).toBeVisible();
  const close = sheet.getByRole("button", { name: "Close node view" });
  await expect(close).toBeVisible();
  // `toBeVisible` ignores a cover: ask the browser what is on top at the button's centre.
  const covered = await close.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !(top !== null && (top === el || el.contains(top)));
  });
  expect(covered).toBe(false);
  await shot(page, "cells23", "node", "dark");
  await shot(page, "cells23", "node", "light");
  await close.click();
  await expect(sheet).toHaveCount(0);
});

test("the node diagram is drawn at its own size in the drawer, for every node kind", async ({
  page,
}) => {
  for (const node of [
    "node-live.json",
    "node-nvswitch.json",
    "node-cpu.json",
    "node-hidden.json",
  ]) {
    await page.unrouteAll();
    await serve(page, "dfly", node);
    await page.goto("/remotes/lab/fabric?node=node0001");
    const drawer = page.getByTestId("fabric-node");
    await expect(drawer.getByRole("heading", { name: "node0001" })).toBeVisible();
    const svg = drawer.locator("svg.nv-svg");
    await expect(svg).toBeVisible();
    // The view box is as wide as the drawer: a 12 px label is drawn at close to 12 px.
    const scale = await svg.evaluate((el) => {
      const vb = (el as SVGSVGElement).viewBox.baseVal;
      return el.getBoundingClientRect().width / vb.width;
    });
    expect(scale, node).toBeGreaterThan(0.9);
    expect(scale, node).toBeLessThan(1.3);
    if (node === "node-live.json") {
      await shot(page, "cells23", "node", "dark");
      await shot(page, "cells23", "node", "light");
    }
  }
});

test("on a phone the node diagram scrolls instead of shrinking past reading", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await serve(page, "dfly");
  await page.goto("/remotes/lab/fabric?node=node0001");
  const sheet = page.getByTestId("fabric-node");
  await expect(sheet.locator("svg.nv-svg")).toBeVisible();
  const scale = await sheet.locator("svg.nv-svg").evaluate((el) => {
    const vb = (el as SVGSVGElement).viewBox.baseVal;
    return el.getBoundingClientRect().width / vb.width;
  });
  // A 12 px label is not drawn below about 8 px, and the sheet itself never scrolls sideways.
  expect(scale).toBeGreaterThan(0.7);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  // The key strip wraps: every item of it is inside the sheet.
  const key = sheet.locator(".nv-key");
  const keyBox = await key.boundingBox();
  const sheetBox = await sheet.boundingBox();
  expect(keyBox!.x + keyBox!.width).toBeLessThanOrEqual(sheetBox!.x + sheetBox!.width + 1);
});

test("on a phone the Jobs rail fits the window and opens only from the button", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await expect(page.getByTestId("fabric-summary")).toBeVisible();
  // The side panel starts closed below 900 px, in every mode: the map is not covered.
  await expect(page.getByTestId("jobs-rail")).toHaveCount(0);
  await shot(page, "cells23", "jobs-closed", "dark");
  await page.getByRole("button", { name: "Show panel" }).click();
  const rail = page.getByTestId("jobs-rail");
  await expect(rail).toBeVisible();
  const panel = page.locator("#fabric-panel");
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await shot(page, "cells23", "jobs", "dark");
  await shot(page, "cells23", "jobs", "light");
});

test("on a wide window the side panel starts open in Jobs mode too", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await expect(page.getByTestId("jobs-rail")).toBeVisible();
  await shot(page, "cells23", "jobs", "dark");
});

test("the app's nav fits a phone: every link can be reached and no scrollbar shows", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await serve(page, "cells23");
  await page.goto("/remotes");
  const nav = page.locator("nav.nav");
  const info = await nav.evaluate((el) => ({
    scrollbar: getComputedStyle(el).scrollbarWidth,
    // The strip's own height does not grow by a scrollbar.
    extra: (el as HTMLElement).offsetHeight - (el as HTMLElement).clientHeight,
  }));
  expect(info.scrollbar).toBe("none");
  expect(info.extra).toBe(0);
  const results = nav.getByRole("link", { name: "Results" });
  await results.scrollIntoViewIfNeeded();
  const box = await results.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(box!.width).toBeGreaterThan(40);
});

test("groups are named cell 7 and leaf 7.4, with the raw switch id in the row's title", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const tree = page.getByRole("tree", { name: "Groups" });
  const cell7 = tree.getByRole("treeitem").filter({ hasText: /^\W*cell 7/ });
  await expect(cell7).toHaveAttribute("title", "cell007 · 180 nodes");
  await expect(tree).not.toContainText("level1");
  // One figure per row, right-aligned, with thousands separators.
  await expect(tree.getByRole("treeitem").first()).toContainText("1,538 idle");
  await cell7.click();
  await page.keyboard.press("ArrowRight");
  const leaf = tree.getByRole("treeitem").filter({ hasText: /leaf 7\.4/ });
  await expect(leaf).toHaveAttribute("title", /^sw\d{4} · 10 nodes$/);
});

test("a double click on a group row is one toggle: no text selection, one Undo step", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem")
    .filter({ hasText: /^\W*cell 3/ })
    .first();
  await row.dblclick();
  await expect(page.getByTestId("fabric-result")).toContainText("180 nodes");
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
  expect(selected).toBe("");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("fabric-result")).toHaveText("Nothing selected");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("turning a facet on does not move the map", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const map = page.locator(".fv-map");
  await expect(map).toBeVisible();
  const before = (await map.boundingBox())!;
  await page.getByRole("button", { name: "Idle now" }).click();
  await expect(page.getByText("nodes match")).toBeVisible();
  const after = (await map.boundingBox())!;
  expect(after.y).toBe(before.y);
  expect(after.height).toBe(before.height);
  // The hostlist box shows a real example, marked as one.
  await expect(page.getByLabel("Hostlist")).toHaveAttribute("placeholder", /^e\.g\. node\[/);
  await shot(page, "cells23", "facet", "dark");
  await shot(page, "cells23", "facet", "light");
});

test("on a phone the filters fold into one disclosure, and the panel waits for its button", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const filters = page.locator("details.fx-fold");
  await expect(filters).toHaveCount(1);
  await expect(filters.locator("summary")).toHaveText("Filters");
  await expect(page.getByRole("button", { name: "Idle now" })).toBeHidden();
  await expect(page.locator("#fabric-panel")).toHaveCount(0);
  await shot(page, "cells23", "facet", "dark");
  await filters.locator("summary").click();
  await page.getByRole("button", { name: "Idle now" }).click();
  await expect(filters.locator("summary")).toContainText("match");
  await shot(page, "cells23", "facet-open", "dark");
  await shot(page, "cells23", "facet-open", "light");
  await page.getByRole("button", { name: "Show panel" }).click();
  await expect(page.locator("#fabric-panel")).toBeVisible();
});

test("the panel button says what it does in every mode, never the mode name", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const panelButton = page.locator("button[aria-controls=fabric-panel]");
  const modes = page.getByRole("group", { name: "Map mode" });
  for (const mode of ["State", "Jobs", "Traffic"]) {
    await modes.getByRole("button", { name: mode }).click();
    await expect(panelButton).toHaveText("Hide panel");
    await expect(panelButton).toHaveAttribute("aria-expanded", "true");
    await panelButton.click();
    await expect(panelButton).toHaveText("Show panel");
    await expect(panelButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#fabric-panel")).toHaveCount(0);
    await panelButton.click();
    await expect(page.locator("#fabric-panel")).toBeVisible();
  }
});

test("a fabric with one group starts with no side panel and no panel button", async ({ page }) => {
  for (const name of ["lab4", "torus"] as const) {
    await page.unrouteAll();
    await serve(page, name);
    await page.goto("/remotes/lab/fabric");
    await expect(page.getByTestId("fabric-summary")).toBeVisible();
    await expect(page.getByRole("button", { name: /panel$/ })).toHaveCount(0);
    await expect(page.locator("#fabric-panel")).toHaveCount(0);
    await expect(page.getByTestId("fabric-result")).toHaveText("Nothing selected");
    await expect(page.getByTestId("fabric-result")).toHaveAttribute("aria-describedby", "rb-how");
    await shot(page, name, "state", "dark");
  }
});

test("a local fabric has no Jobs and no Traffic mode", async ({ page }) => {
  await serve(page, "lab4");
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await expect(page.getByTestId("fabric-summary")).toBeVisible();
  await expect(page.getByRole("button", { name: "Jobs", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Traffic", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/fabric$/);
});

test("a site that hides node details shows one sentence", async ({ page }) => {
  await serve(page, "hidden7k");
  await page.goto("/remotes/lab/fabric");
  await expect(page.locator(".fv-notice")).toHaveText(
    "This cluster hides node details: the map shows the switch tree, and only your jobs' nodes have a state.",
  );
  await expect(
    page.getByRole("tree", { name: "Groups" }).getByRole("treeitem").nth(1),
  ).not.toContainText("unknown");
  await shot(page, "hidden7k", "state", "dark");
  await shot(page, "hidden7k", "state", "light");
});

test("the selection bar floats over the map: no canvas resize, and gone when nothing is", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  const canvas = page.locator(".fv-map .fm-canvas");
  await expect(canvas).toBeVisible();
  const before = (await canvas.boundingBox())!;
  const copy = page.getByRole("button", { name: "Copy hostlist" });
  await expect(copy).toHaveCount(0);
  const hostlist = page.getByLabel("Hostlist");
  await hostlist.fill("node[0001-0004]");
  await hostlist.press("Enter");
  await expect(copy).toBeVisible();
  expect(await canvas.boundingBox()).toEqual(before);
  // The list in the panel scrolls inside it: the page does not grow past the window.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(copy).toHaveCount(0);
});

test("the note about hidden node details opens from its mark by keyboard", async ({ page }) => {
  await serve(page, "hidden7k");
  await page.goto("/remotes/lab/fabric");
  const note = page.locator("#fv-note");
  await expect(note).toBeAttached();
  const width = async () => (await note.boundingBox())!.width;
  expect(await width()).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "About this map" }).focus();
  expect(await width()).toBeGreaterThan(100);
});
