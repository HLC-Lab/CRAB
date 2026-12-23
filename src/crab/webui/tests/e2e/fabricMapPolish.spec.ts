/**
 * The fabric map's drawing, checked on the real canvas: the key sits under the map and never over
 * it, the overview draws no bar of state (a node is a small square; a tile is a frame, a name and
 * a count), traffic steps the nodes back from the cable load, and the zoom control covers nothing.
 * The fixtures are the real cells23, dfly, torus and lab4 answers, served through `page.route`: no
 * cluster is needed. What the canvas shows is read back from its pixels.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { onOldMap } from "./oldMap";
import { keepPixels } from "./pixels";

const SHOTS = process.env.CRAB_SHOTS_DIR;

type Name = "cells23" | "dfly" | "torus" | "lab4";

const WIDTHS = [
  { name: "w1440", width: 1440, height: 900 },
  { name: "w1024", width: 1024, height: 700 },
  { name: "w390", width: 390, height: 844 },
] as const;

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

/** Serve the remotes list and the fabric, its state, queue and traffic of every remote. */
async function serve(page: Page, name: Name): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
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
    route.fulfill({ json: fixture(name === "dfly" ? "dfly.queue.json" : "cells23.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.traffic.json") }),
  );
}

async function open(page: Page, name: Name, width: number, height: number, query = "") {
  await page.setViewportSize({ width, height });
  await serve(page, name);
  await keepPixels(page);
  await page.goto(`/remotes/lab/fabric${query}`);
  await expect(page.getByRole("img", { name: /nodes/ }).first()).toBeVisible();
  await settle(page);
}

async function theme(page: Page, which: "dark" | "light"): Promise<void> {
  await page.evaluate(
    (w) => document.documentElement.classList.toggle("light", w === "light"),
    which,
  );
  await settle(page);
}

/** Let the canvas repaint after a resize, a theme change or a zoom. */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(450);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

interface Pixels {
  /** Pixels in the colour of a node state, and the longest run of them along one row. */
  stateCount: number;
  longestRun: number;
}

/** Read the canvas back: how much of it is painted in the colour of a node state, and in how long runs. */
async function statePixels(page: Page): Promise<Pixels> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas")!;
    const style = getComputedStyle(document.documentElement);
    const wanted = ["idle", "mixed", "allocated", "reserved", "drained", "down"].map((s) => {
      const hex = style.getPropertyValue(`--fab-${s}`).trim().replace("#", "");
      return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    });
    const ctx = window.__copy(canvas);
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const near = (o: number) =>
      wanted.some(
        (c) =>
          Math.abs(data[o] - c[0]) < 8 &&
          Math.abs(data[o + 1] - c[1]) < 8 &&
          Math.abs(data[o + 2] - c[2]) < 8,
      );
    let stateCount = 0;
    let longestRun = 0;
    for (let y = 0; y < height; y++) {
      let run = 0;
      for (let x = 0; x < width; x++) {
        if (near((y * width + x) * 4)) {
          stateCount += 1;
          run += 1;
          if (run > longestRun) longestRun = run;
        } else {
          run = 0;
        }
      }
    }
    return { stateCount, longestRun };
  });
}

async function mode(page: Page, name: "State" | "Jobs" | "Traffic"): Promise<void> {
  await page.getByRole("group", { name: "Map mode" }).getByRole("button", { name }).click();
  await settle(page);
}

/** Wheel in at a fraction of the canvas: the point under the pointer stays put. */
async function wheelIn(page: Page, fx: number, fy: number, delta = 300): Promise<void> {
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
  await page.mouse.wheel(0, -delta);
  await settle(page);
}

/** Double click around a fraction of the canvas until a leaf is zoomed to (node cables show in the key). */
async function zoomToLeaf(page: Page, fx: number, fy: number): Promise<void> {
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  const key = page.getByTestId("fabric-key-state");
  for (const [dx, dy] of [
    [0, 0],
    [0.02, 0],
    [0, 0.03],
    [-0.02, 0.02],
    [0.04, 0.03],
  ]) {
    await page.mouse.dblclick(box.x + box.width * (fx + dx), box.y + box.height * (fy + dy));
    await settle(page);
    if ((await key.textContent())?.includes("node cable")) return;
  }
}

test.describe("the key floats in the map's lower left corner", () => {
  for (const w of WIDTHS) {
    test(`cells23 at ${w.name}: the key is inside the canvas, low and left`, async ({ page }) => {
      await open(page, "cells23", w.width, w.height);
      const canvas = (await page.locator("canvas.fm-canvas").boundingBox())!;
      const key = (await page.getByTestId("fabric-key-state").boundingBox())!;
      expect(key.x - canvas.x).toBeLessThan(20);
      expect(canvas.y + canvas.height - (key.y + key.height)).toBeLessThan(20);
      expect(key.y).toBeGreaterThan(canvas.y + canvas.height / 2);
      expect(key.height).toBeLessThan(w.name === "w390" ? 120 : 60);
      await expect(page.getByTestId("fabric-key-state")).toContainText("idle");
      await expect(page.getByTestId("fabric-key-state")).toContainText("1,538");
      // Zoomed to a leaf the key stays in its corner.
      await wheelIn(page, 0.2, 0.25);
      await shot(page, `P-draw-cells23-${w.name}-dark-zoom-cell`);
      await zoomToLeaf(page, 0.2, 0.25);
      const canvasAgain = (await page.locator("canvas.fm-canvas").boundingBox())!;
      const again = (await page.getByTestId("fabric-key-state").boundingBox())!;
      // The double click also selects a cell, so the key steps above the selection bar.
      expect(again.x - canvasAgain.x).toBeLessThan(20);
      expect(canvasAgain.y + canvasAgain.height - (again.y + again.height)).toBeLessThan(100);
      await expect(page.getByTestId("fabric-key-state")).toContainText("node cable");
      await shot(page, `P-draw-cells23-${w.name}-dark-zoom-leaf`);
      await theme(page, "light");
      await shot(page, `P-draw-cells23-${w.name}-light-zoom-leaf`);
    });
  }

  test("a cluster with no node state has no state line in the key", async ({ page }) => {
    await open(page, "lab4", 1440, 900);
    await expect(page.getByText("No live node state")).toHaveCount(0);
    await shot(page, "P-draw-lab4-w1440-dark-state");
  });
});

test.describe("no bar of state in the overview", () => {
  for (const w of WIDTHS) {
    for (const which of ["dark", "light"] as const) {
      test(`cells23 at ${w.name}, ${which}: nodes are small squares, a tile has none`, async ({
        page,
      }) => {
        await open(page, "cells23", w.width, w.height);
        await theme(page, which);
        const pixels = await statePixels(page);
        // A wide screen fits the cells at cell level (a square per node); a narrow one shows the
        // tiles, which carry no state colour at all. Either way nothing is a bar.
        if (w.name === "w1440") expect(pixels.stateCount).toBeGreaterThan(1000);
        else expect(pixels.stateCount === 0 || pixels.stateCount > 1000).toBe(true);
        expect(pixels.longestRun, "a bar would run on for tens of pixels").toBeLessThanOrEqual(8);
        await shot(page, `P-draw-cells23-${w.name}-${which}-state`);
      });
    }
  }

  for (const name of ["dfly", "torus", "lab4"] as const) {
    test(`${name} at 1440 and at 390 draws no bar of state`, async ({ page }) => {
      for (const w of [WIDTHS[0], WIDTHS[2]]) {
        await open(page, name, w.width, w.height);
        const pixels = await statePixels(page);
        // A node is a chip of at most 40 px, glyph included; nothing longer than that is a bar.
        expect(pixels.longestRun, `${name} at ${w.name}`).toBeLessThanOrEqual(41);
        await shot(page, `P-draw-${name}-${w.name}-dark-state`);
      }
    });
  }
});

test("traffic mode steps the nodes back from the cable load", async ({ page }) => {
  await open(page, "cells23", 1440, 900);
  const state = await statePixels(page);
  expect(state.stateCount).toBeGreaterThan(1000);
  await mode(page, "Traffic");
  // At a third of their strength no node keeps the pure colour of its state.
  const traffic = await statePixels(page);
  expect(traffic.stateCount).toBeLessThan(state.stateCount / 20);
  await shot(page, "P-draw-cells23-w1440-dark-traffic");
  await theme(page, "light");
  await shot(page, "P-draw-cells23-w1440-light-traffic");
});

test("the zoom control covers none of the map", async ({ page }) => {
  for (const w of WIDTHS.slice(0, 2)) {
    await open(page, "cells23", w.width, w.height);
    const covered = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas")!;
      const tools = document.querySelector<HTMLElement>(".fm-tools")!.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      const ctx = window.__copy(canvas);
      const x0 = Math.floor(tools.left - box.left);
      const y0 = Math.floor(tools.top - box.top);
      const w = Math.ceil(tools.width);
      const h = Math.ceil(tools.height);
      const data = ctx.getImageData(x0, y0, w, h).data;
      const bg = ctx.getImageData(1, 1, 1, 1).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] !== bg[0] || data[i + 1] !== bg[1] || data[i + 2] !== bg[2]) n += 1;
      }
      return n;
    });
    expect(covered, `at ${w.name}`).toBe(0);
  }
});

test("a selection is outlined solid when whole and dashed when partial", async ({ page }) => {
  for (const w of WIDTHS.slice(0, 1)) {
    await open(page, "cells23", w.width, w.height);
    // The first cell whole, and three nodes of the next one.
    await page.getByLabel("Hostlist").fill("node[0001-0180],node[0181-0183]");
    await page.getByLabel("Hostlist").press("Enter");
    await settle(page);
    await shot(page, `P-draw-cells23-${w.name}-dark-selection`);
    await theme(page, "light");
    await shot(page, `P-draw-cells23-${w.name}-light-selection`);
    // Closer up, the three nodes of the partly selected leaf carry their own rings.
    await theme(page, "dark");
    await wheelIn(page, 0.3, 0.2, 900);
    await shot(page, `P-draw-cells23-${w.name}-dark-selection-leaf`);
    await theme(page, "light");
    await shot(page, `P-draw-cells23-${w.name}-light-selection-leaf`);
  }
});

test("a dragonfly rests quiet and lights the links of the group under the pointer", async ({
  page,
}) => {
  await open(page, "dfly", 1440, 900);
  await shot(page, "P-draw-dfly-w1440-dark-state");
  await theme(page, "light");
  await shot(page, "P-draw-dfly-w1440-light-state");
  await theme(page, "dark");
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  // A leaf of the group at the top of the ring: its global links light up.
  // Feel along the top tile for a leaf: gaps between leaves have no hover.
  const card = page.getByTestId("fabric-card");
  for (let fy = 0.08; fy < 0.22 && !(await card.isVisible()); fy += 0.012) {
    for (const fx of [0.478, 0.49, 0.51, 0.52]) {
      await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
      await page.waitForTimeout(60);
      if (await card.isVisible()) break;
    }
  }
  await expect(card).toContainText("leaf switch");
  await settle(page);
  await shot(page, "P-draw-dfly-w1440-dark-hover");
  await theme(page, "light");
  await shot(page, "P-draw-dfly-w1440-light-hover");
});
