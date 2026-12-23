/**
 * Group names on the 2D canvas of the torus and dragonfly map: no two overlap or run off the map.
 * The text is read back by watching `fillText` (the canvas has no DOM). The scene map's names are
 * drawn in WebGL: stageMapLabels.spec.ts checks them.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { onOldMap } from "./oldMap";

const SHOTS = process.env.CRAB_SHOTS_DIR;

type Name = "dfly" | "torus";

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

interface Drawn {
  text: string;
  x: number;
  y: number;
  width: number;
  align: string;
}

/** Record the text of the last frame: a full-canvas fillRect on the text's own canvas starts a frame. */
async function watchText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const w = window as unknown as { __frame: unknown[]; __frameCanvas: HTMLCanvasElement | null };
    w.__frame = [];
    w.__frameCanvas = null;
    const fillRect = proto.fillRect;
    proto.fillRect = function (x: number, y: number, width: number, height: number) {
      // The scene map draws its labels into an offscreen canvas and copies them onto the stage;
      // the stage's own background fillRect must not wipe the frame just drawn.
      if (
        x === 0 &&
        y === 0 &&
        width >= this.canvas.clientWidth - 1 &&
        (w.__frameCanvas === null || w.__frameCanvas === this.canvas)
      ) {
        w.__frame = [];
      }
      return fillRect.call(this, x, y, width, height);
    };
    const fillText = proto.fillText;
    proto.fillText = function (text: string, x: number, y: number) {
      w.__frameCanvas = this.canvas;
      w.__frame.push({
        text,
        x,
        y,
        width: this.measureText(text).width,
        align: this.textAlign,
      });
      return fillText.call(this, text, x, y);
    };
  });
}

async function names(page: Page): Promise<Drawn[]> {
  const all = (await page.evaluate(
    () => (window as unknown as { __frame: Drawn[] }).__frame,
  )) as Drawn[];
  return all.filter((t) => /^(cell|leaf|group|switch|sw|pod|row|plane)\b|^z = /i.test(t.text));
}

async function canvasBox(page: Page): Promise<{ w: number; h: number }> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas")!;
    return { w: c.clientWidth, h: c.clientHeight };
  });
}

async function open(page: Page, name: Name, width: number, height: number) {
  await watchText(page);
  await page.setViewportSize({ width, height });
  await serve(page, name);
  await page.goto("/remotes/lab/fabric");
  await expect(page.getByRole("img", { name: /nodes/ }).first()).toBeVisible();
  await page.waitForTimeout(500);
}

async function theme(page: Page, which: "dark" | "light"): Promise<void> {
  await page.evaluate(
    (w) => document.documentElement.classList.toggle("light", w === "light"),
    which,
  );
  await page.waitForTimeout(450);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

function left(t: Drawn): number {
  return t.align === "center" ? t.x - t.width / 2 : t.x;
}

async function expectClean(page: Page, label: string): Promise<Drawn[]> {
  const found = await names(page);
  const { w, h } = await canvasBox(page);
  for (const t of found) {
    expect(left(t), `${label}: ${t.text} left`).toBeGreaterThanOrEqual(0);
    expect(left(t) + t.width, `${label}: ${t.text} right`).toBeLessThanOrEqual(w);
    expect(t.y, `${label}: ${t.text} top`).toBeGreaterThanOrEqual(0);
    expect(t.y, `${label}: ${t.text} bottom`).toBeLessThanOrEqual(h);
  }
  for (let a = 0; a < found.length; a++) {
    for (let b = a + 1; b < found.length; b++) {
      const p = found[a];
      const q = found[b];
      const apart =
        left(p) + p.width <= left(q) || left(q) + q.width <= left(p) || Math.abs(p.y - q.y) >= 9;
      expect(apart, `${label}: "${p.text}" and "${q.text}" overlap`).toBe(true);
    }
  }
  return found;
}

test.describe("group names at the fit view", () => {
  for (const name of ["dfly", "torus"] as const) {
    test(`${name} at w1440: names are clean`, async ({ page }) => {
      await open(page, name, 1440, 900);
      const found = await expectClean(page, `${name} w1440`);
      expect(found.length, `${name} has names`).toBeGreaterThan(0);
      await shot(page, `M13f-${name}-w1440-dark`);
    });
  }
});
