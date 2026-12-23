/**
 * The calm pointer and the light jobs rail on the big fabric: moving across a dense area of links
 * changes the lit path and the card only a few times, the card stays put beside its target, and
 * the Jobs mode stays small in the page with 1,900 jobs in the queue.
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

const pad = (n: number) => String(n).padStart(4, "0");

/** 1,000 running jobs of five nodes each and 900 pending ones, on node0001 to node7612. */
function bigQueue(): Record<string, unknown> {
  const job = (i: number, running: boolean) => ({
    id: String(100000 + i),
    user: i % 50 === 0 ? "me" : "alice",
    name: `bench_${i}`,
    state: running ? "RUNNING" : "PENDING",
    slurm_state: running ? "RUNNING" : "PENDING",
    nodes: running ? `node[${pad(i * 5 + 1)}-${pad(i * 5 + 5)}]` : "",
    node_count: 5,
    elapsed: running ? "0:10:00" : "0:00:00",
    limit: "1:00:00",
    left: "0:50:00",
    reason: running ? "None" : "Priority",
    start: "2026-12-21T09:00:00+00:00",
    expected_nodes: "",
    partition: "acc",
    mine: i % 50 === 0,
    crab: false,
  });
  return {
    schema: 2,
    queue_version: 1,
    generated_at: "2026-12-21T08:00:00Z",
    user: "me",
    visibility: "all",
    running: Array.from({ length: 1000 }, (_, i) => job(i, true)),
    pending: Array.from({ length: 900 }, (_, i) => job(1000 + i, false)),
    counts: { running: 1000, pending: 900 },
  };
}

async function open(page: Page, query = "", queue?: Record<string, unknown>): Promise<void> {
  const off = { schema: 2, available: false, note: "Not in this test." };
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...fixture("physical7k.json"),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: { ...off, nodes: {} } }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: queue ?? { ...off, jobs: [] } }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({ json: { ...off, hosts: {}, links: [] } }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/pulse(\?.*)?$/, (route) =>
    route.fulfill({ json: { schema: 2, pulse: null, partitions: null, reasons: {} } }),
  );
  await page.goto(`/remotes/lab/fabric${query}`);
}

const stage = (page: Page) => page.getByTestId("scene-map");
const card = (page: Page) => page.getByTestId("fabric-card");

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
}

test("moving a pixel at a time over dense links changes the picture only a few times", async ({
  page,
}) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  const box = (await stage(page).boundingBox())!;
  // Count what the eye would see change: whether something is lit, and what the card is about.
  await page.evaluate(() => {
    const w = window as unknown as { __changes: string[] };
    w.__changes = [];
    const map = document.querySelector<HTMLElement>('[data-testid="scene-map"]')!;
    const read = () => {
      const shown = map.querySelector('[data-testid="fabric-card"]:not(.fc-leave-active)');
      return `${map.dataset.litKind}|${shown?.textContent ?? ""}`;
    };
    let last = read();
    new MutationObserver(() => {
      const now = read();
      if (now !== last) w.__changes.push(now);
      last = now;
    }).observe(map, { attributes: true, childList: true, subtree: true, characterData: true });
  });
  const y = box.y + box.height * 0.2;
  const start = box.x + box.width * 0.3;
  const began = Date.now();
  let steps = 0;
  // At least two seconds and 90 steps: a busy machine sends fewer moves a second.
  while (Date.now() - began < 2000 || steps < 90) {
    await page.mouse.move(start + steps, y + (steps % 2));
    await page.waitForTimeout(8);
    steps += 1;
  }
  await page.waitForTimeout(400);
  const changes = await page.evaluate(
    () => (window as unknown as { __changes: string[] }).__changes,
  );
  expect(changes.length, changes.join("\n")).toBeLessThanOrEqual(4);
});

test("the card stays where it is while the pointer stays on its target, beside it", async ({
  page,
}) => {
  await open(page);
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const box = (await stage(page).boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await expect(card(page)).toContainText(/node\d+/);
  await page.waitForTimeout(200);
  const first = (await card(page).boundingBox())!;
  await page.mouse.move(cx + 2, cy + 1);
  await page.waitForTimeout(250);
  expect(await card(page).boundingBox()).toEqual(first);
  const over = cx >= first.x && cx <= first.x + first.width;
  expect(over && cy >= first.y && cy <= first.y + first.height).toBe(false);
});

test("Jobs mode with 1,900 jobs keeps only the rows near the view in the page", async ({
  page,
}) => {
  await open(page, "?mode=jobs", bigQueue());
  const rail = page.getByTestId("jobs-rail");
  await expect(rail.getByTestId("jobs-tab-running")).toContainText("1,000");
  await expect(rail.getByTestId("jobs-tab-pending")).toContainText("900");
  expect(await page.evaluate(() => document.querySelectorAll("*").length)).toBeLessThan(2000);
  // Scrolling the panel brings the later rows in, each knowing its place in the list.
  await rail.locator('[aria-posinset="1"]').first().hover();
  await page.mouse.wheel(0, 6000);
  await expect(rail.locator('[aria-posinset="250"][aria-setsize="1000"]')).toBeAttached();
  expect(await page.evaluate(() => document.querySelectorAll("*").length)).toBeLessThan(2000);
  // Tab walks on from row to row past what was first in the page.
  await rail.locator('[aria-posinset="250"] button').focus();
  for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
  await expect(rail.locator('[aria-posinset="290"] button')).toBeFocused();
});

test("shots: the card on each kind of target and near each edge", async ({ page }) => {
  const dir = process.env.CRAB_SHOTS;
  test.skip(!dir, "set CRAB_SHOTS to a folder to take them");
  test.setTimeout(180_000);
  await open(page);
  await expect(stage(page)).toBeVisible();

  /** Sweep the stage until the settled card matches, then take it dark and light. */
  async function shoot(name: string, want: RegExp, xs: number[], ys: number[]): Promise<void> {
    const box = (await stage(page).boundingBox())!;
    for (const fy of ys) {
      for (const fx of xs) {
        await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
        await page.waitForTimeout(150);
        const text = (await card(page).count()) ? await card(page).first().textContent() : "";
        if (!want.test(text ?? "")) continue;
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${dir}/R3-${name}-dark.png` });
        await page.evaluate(() => document.documentElement.classList.add("light"));
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${dir}/R3-${name}-light.png` });
        await page.evaluate(() => document.documentElement.classList.remove("light"));
        await page.mouse.move(box.x - 5, box.y - 5);
        await page.waitForTimeout(400);
        return;
      }
    }
    throw new Error(`no card for ${name}`);
  }
  const span = (from: number, to: number, n: number) =>
    Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

  await shoot("island", /leaves\s*\d+\s*nodes/, span(0.05, 0.95, 12), span(0.2, 0.9, 30));
  await zoomToGroup(page, /^GPU island 4 /);
  await shoot("link", /cable/, span(0.3, 0.7, 40), [0.2, 0.25, 0.3]);
  await shoot("leaf", /leaf switch/, span(0.3, 0.7, 12), span(0.3, 0.6, 14));
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const node = /node\d+/;
  await shoot("node", node, [0.5, 0.52, 0.54], [0.5, 0.52, 0.54]);
  await shoot("edge-left", node, span(0.01, 0.4, 30), [0.5, 0.55]);
  await shoot("edge-right", node, span(0.99, 0.6, 30), [0.5, 0.55]);
  await shoot("edge-top", node, [0.45, 0.5, 0.55], span(0.02, 0.5, 40));
  await shoot("edge-bottom", node, [0.45, 0.5, 0.55], span(0.98, 0.5, 40));
});
