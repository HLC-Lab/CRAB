/**
 * The scene map's WebGL picture: it draws, follows the camera, hover, selection and theme, takes a
 * drag box, comes back after a lost context, and says so when there is no WebGL 2 at all.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.CRAB_SHOTS;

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

async function open(page: Page, name: string, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const optional = (file: string) => {
    try {
      return fixture(file);
    } catch {
      return null;
    }
  };
  const state = optional(`${name}.state.json`);
  const queue = optional(`${name}.queue.json`);
  const traffic = optional(`${name}.traffic.json`);
  const api = async (pattern: RegExp, json: unknown) =>
    page.route(pattern, (route) => route.fulfill({ json }));
  await api(/\/api\/health$/, { status: "ok", crab_version: "1.8.0", api_schema: 2 });
  await api(/\/api\/remotes$/, [REMOTE]);
  await api(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, {
    ...fixture(`${name}.json`),
    cached_at: "2026-01-01T00:00:00Z",
    from_cache: false,
  });
  await api(
    /\/api\/remotes\/[^/]+\/fabric\/state$/,
    state ?? { schema: 2, available: false, note: "No live state.", nodes: {} },
  );
  await api(
    /\/api\/remotes\/[^/]+\/queue(\?.*)?$/,
    queue ?? { schema: 2, available: false, note: "No queue.", jobs: [] },
  );
  await api(
    /\/api\/remotes\/[^/]+\/traffic(\?.*)?$/,
    traffic ?? { schema: 2, available: false, note: "No data.", hosts: {}, links: [] },
  );
  await api(/\/api\/remotes\/[^/]+\/pulse(\?.*)?$/, {
    schema: 2,
    pulse: null,
    partitions: null,
    reasons: {},
  });
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-documented.json"), host } });
  });
  await page.goto(`/remotes/lab/fabric${query}`);
  await expect(stage(page)).toBeVisible();
  await page.waitForTimeout(1200);
  return errors;
}

const stage = (page: Page) => page.getByTestId("scene-map");

/** The stage as pixels, to see that something changed. */
const picture = (page: Page) => stage(page).screenshot();

async function shot(page: Page, name: string) {
  await page.waitForTimeout(700);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `R1-${name}.png`) });
}

async function zoomTo(page: Page, level: string, x = 0.3, y = 0.7) {
  const box = (await stage(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
  for (let i = 0; i < 80; i++) {
    if ((await stage(page).getAttribute("data-level")) === level) break;
    await page.mouse.wheel(0, -130);
    await page.waitForTimeout(120);
  }
  await expect(stage(page)).toHaveAttribute("data-level", level);
}

test.describe.configure({ timeout: 180_000 });

test("WebGL draws the map and follows zoom, hover, selection and theme", async ({ page }) => {
  const errors = await open(page, "cells23");
  const fit = await picture(page);
  await shot(page, "chromium-machine-dark");

  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(600);
  expect(await picture(page)).not.toEqual(fit);
  await shot(page, "chromium-island-dark");

  await zoomTo(page, "island");
  await shot(page, "chromium-island-near-dark");
  await zoomTo(page, "node");
  await shot(page, "chromium-tiles-dark");

  // The zoom left the pointer on the map: take it off, so the next picture has no hover.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(600);
  const before = await picture(page);
  const box = (await stage(page).boundingBox())!;
  // Rest at each point: a hover lights only once the pointer has settled on something.
  for (let i = 0; i < 40 && (await stage(page).getAttribute("data-lit-kind")) !== "hover"; i++) {
    const [fx, fy] = [0.1 + (i % 8) * 0.1, 0.8 - Math.floor(i / 8) * 0.1];
    await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
    await page.waitForTimeout(250);
  }
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "hover");
  await page.waitForTimeout(400);
  expect(await picture(page)).not.toEqual(before);
  await shot(page, "chromium-hover-dark");

  await page.getByLabel("Hostlist").fill("node[0001-0030]");
  await page.getByLabel("Hostlist").press("Enter");
  await page.getByRole("button", { name: "Fit" }).click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(600);
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "selection");
  await shot(page, "chromium-selection-dark");

  const dark = await picture(page);
  await page.evaluate(() => document.documentElement.classList.add("light"));
  await page.waitForTimeout(600);
  expect(await picture(page)).not.toEqual(dark);
  await shot(page, "chromium-selection-light");
  expect(errors).toEqual([]);
});

test("a node zoomed to its parts draws, and a Shift drag selects the nodes it covers", async ({
  page,
}) => {
  const errors = await open(page, "physical7k");
  await zoomTo(page, "part", 0.3, 0.75);
  await shot(page, "chromium-node-dark");
  await page.getByRole("button", { name: "Fit" }).click();
  await page.waitForTimeout(800);
  const box = (await stage(page).boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + 100, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + 500, box.y + box.height * 0.8, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByLabel("Hostlist")).toHaveValue(/node/);
  expect(errors).toEqual([]);
});

test("a lost context is drawn again when it is restored", async ({ page }) => {
  const errors = await open(page, "cells23");
  await page.mouse.move(5, 5);
  const drawn = await picture(page);
  await page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas")!.getContext("webgl2")!;
    const lose = gl.getExtension("WEBGL_lose_context")!;
    (window as unknown as { __lose: typeof lose }).__lose = lose;
    lose.loseContext();
  });
  await expect.poll(async () => (await picture(page)).equals(drawn)).toBe(false);
  await page.evaluate(() =>
    (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext(),
  );
  await expect
    .poll(async () => (await picture(page)).equals(drawn), { timeout: 20_000 })
    .toBe(true);
  expect(errors).toEqual([]);
});

test("jobs, traffic and small clusters draw", async ({ page }) => {
  const errors = await open(page, "cells23", "?mode=jobs");
  const jobs = await picture(page);
  await shot(page, "chromium-jobs-dark");
  await page.getByRole("button", { name: "Traffic", exact: true }).click();
  await page.waitForTimeout(800);
  expect(await picture(page)).not.toEqual(jobs);
  for (const name of ["dept31", "lab4"]) {
    await open(page, name);
    await expect(page.locator("canvas.fm-canvas")).toHaveCount(1);
    await shot(page, `chromium-${name}-dark`);
  }
  expect(errors).toEqual([]);
});

test("without WebGL 2 the page says so and the group list still selects", async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext as (...a: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: unknown[]) {
      return a[0] === "webgl2" ? null : get.apply(this, a);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  const errors = await open(page, "cells23");
  await expect(page.getByTestId("no-webgl")).toBeVisible();
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: /^cell 7 / });
  await row.focus();
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Hostlist")).toHaveValue(/node/);
  expect(errors).toEqual([]);
});

test("the Internals switch and its key show the inside of smaller nodes", async ({ page }) => {
  const errors = await open(page, "physical7k");
  const button = page.getByRole("button", { name: "Internals" });
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await stage(page).locator("canvas.fm-canvas").focus();
  await page.keyboard.press("i");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(700, 450);
  for (let i = 0; i < 40; i++) {
    if (Number(await stage(page).getAttribute("data-tile-width")) >= 230) break;
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(80);
  }
  await page.mouse.move(5, 5);
  await page.waitForTimeout(1200);
  const inside = await picture(page);
  await shot(page, "chromium-internals-dark");
  await button.click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(800);
  expect(await picture(page)).not.toEqual(inside);
  expect(errors).toEqual([]);
});
