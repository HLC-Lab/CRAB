/**
 * The fat-tree map (`FabricSceneMap`) on the physical7k fixture: a tree fabric uses it, a dragonfly
 * and the Jobs mode keep the old map, a wheel zoom walks the levels from the whole machine down to
 * the nodes, a spine lights its path to the core, and a node is hovered, selected by click and by
 * rectangle, and cleared with Esc. The fabric answer is served through `page.route`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { keepPixels } from "./pixels";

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

async function open(
  page: Page,
  name = "physical7k.json",
  opts: {
    query?: string;
    queue?: Record<string, unknown>;
    /** The answer to serve instead of the fixture. */
    answer?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { status: "ok", crab_version: "1.8.0", api_schema: 2 } }),
  );
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        ...(opts.answer ?? fixture(name)),
        cached_at: "2026-01-01T00:00:00Z",
        from_cache: false,
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No live state in this test.", nodes: {} },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({
      json: opts.queue ?? {
        schema: 2,
        available: false,
        note: "No queue in this test.",
        jobs: [],
      },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({
      json: { schema: 2, available: false, note: "No measurement.", hosts: {}, links: [] },
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/pulse(\?.*)?$/, (route) =>
    route.fulfill({ json: { schema: 2, pulse: null, partitions: null, reasons: {} } }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-documented.json"), host } });
  });
  await keepPixels(page);
  await page.goto(`/remotes/lab/fabric${opts.query ?? ""}`);
}

const stage = (page: Page) => page.getByTestId("scene-map");
const level = async (page: Page) => (await stage(page).getAttribute("data-level")) ?? "";
const tileWidth = async (page: Page) => Number(await stage(page).getAttribute("data-tile-width"));

async function zoomToGroup(page: Page, label: RegExp): Promise<void> {
  const row = page.getByRole("tree", { name: "Groups" }).getByRole("treeitem", { name: label });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
}

/** Zoom to leaf 4.1 of GPU island 4 and find a node of it near the middle of the stage. */
async function zoomToLeaf(page: Page): Promise<{ cx: number; cy: number }> {
  await zoomToGroup(page, /^GPU island 4 /);
  await page.keyboard.press("ArrowRight");
  await zoomToGroup(page, /^leaf 4\.1 /);
  const box = (await stage(page).boundingBox())!;
  const card = page.getByTestId("fabric-card");
  for (let dy = 0; dy <= 160; dy += 20) {
    for (const dx of [0, -50, 50, -100, 100]) {
      const at = { cx: box.x + box.width / 2 + dx, cy: box.y + box.height / 2 + dy };
      await page.mouse.move(at.cx, at.cy);
      await page.waitForTimeout(30);
      if (/^node\d+/.test((await card.allTextContents())[0]?.trim() ?? "")) return at;
    }
  }
  throw new Error("no node near the middle of the leaf");
}

test("a tree fabric uses the scene map in every mode; a dragonfly keeps the old one", async ({
  page,
}) => {
  await open(page);
  await expect(stage(page)).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-level", "machine");
  await expect(page.locator("canvas.fm-canvas")).toHaveCount(1);
  // Jobs and Traffic keep the same scene map (their overlays are drawn on its canvas).
  await page.getByRole("group", { name: "Map mode" }).getByRole("button", { name: "Jobs" }).click();
  await expect(stage(page)).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-mode", "jobs");
  await expect(page.locator("canvas.fm-canvas")).toHaveCount(1);
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "Traffic" })
    .click();
  await expect(stage(page)).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-mode", "traffic");
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "State" })
    .click();
  await expect(stage(page)).toBeVisible();
  await expect(stage(page)).toHaveAttribute("data-mode", "state");

  await open(page, "dfly.json");
  await expect(page.locator("canvas.fm-canvas")).toBeVisible();
  await expect(stage(page)).toHaveCount(0);
});

test("a dragonfly keeps the old map", async ({ page }) => {
  await open(page, "dfly.json");
  await expect(page.locator("canvas.fm-canvas")).toBeVisible();
  await expect(stage(page)).toHaveCount(0);
});

test("Traffic mode draws load on the scene map and names it in a hovered bundle's card", async ({
  page,
}) => {
  const queue = {
    schema: 2,
    queue_version: 1,
    generated_at: "2026-12-21T08:00:00Z",
    user: "alice",
    visibility: "all",
    running: [
      {
        id: "5001",
        user: "alice",
        name: "crab_comm",
        state: "RUNNING",
        slurm_state: "RUNNING",
        nodes: "node[6481-6484,7001-7004,7201-7204]",
        node_count: 12,
        elapsed: "0:42:05",
        limit: "1:00:00",
        left: "0:17:55",
        reason: "None",
        start: "2026-12-21T09:00:00+01:00",
        expected_nodes: "",
        partition: "acc",
        mine: false,
        crab: true,
      },
    ],
    pending: [],
    counts: { running: 1, pending: 0 },
  };
  await open(page, "physical7k.json", { query: "?mode=traffic", queue });
  await expect(stage(page)).toHaveAttribute("data-mode", "traffic");
  await expect(page.getByTestId("traffic-source-tag")).toContainText("estimated");
  await zoomToGroup(page, /^GPU island 4 /);
  const box = (await stage(page).boundingBox())!;
  const card = page.getByTestId("fabric-card");
  let found = false;
  for (let row = 0; row < 12 && !found; row++) {
    for (let col = 0; col < 24 && !found; col++) {
      await page.mouse.move(
        box.x + box.width * (0.06 + col * 0.035),
        box.y + box.height * (0.14 + row * 0.03),
      );
      await page.waitForTimeout(130);
      const text = (await card.count()) > 0 ? ((await card.textContent()) ?? "") : "";
      found = /traffic/.test(text) && /% · estimated/.test(text);
    }
  }
  expect(found).toBe(true);
});

test("a wheel zoom from the machine to a leaf walks machine, island and node and shows tiles", async ({
  page,
}) => {
  await open(page);
  await expect(stage(page)).toHaveAttribute("data-level", "machine");
  const box = (await stage(page).boundingBox())!;
  // Over the GPU islands, which sit right of the three wide CPU islands.
  await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.6);
  const seen: string[] = [];
  for (let i = 0; i < 60 && (await level(page)) !== "node"; i++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(300);
    const now = await level(page);
    if (seen[seen.length - 1] !== now) seen.push(now);
  }
  expect(await level(page)).toBe("node");
  expect(await tileWidth(page)).toBeGreaterThanOrEqual(34);
  expect(seen.join("")).toMatch(/^machine(island)?node$/);
  expect(seen).toContain("island");
});

test("a click on a spine pins its path to the core, and Esc clears it", async ({ page }) => {
  await open(page);
  await zoomToGroup(page, /^CPU island 2 /);
  const box = (await stage(page).boundingBox())!;
  // Spines are things to point at from the island level on: wheel in about the island's head, where
  // they are, until the card names one.
  const x = box.x + box.width / 2;
  const y = box.y + 54;
  await page.mouse.move(x, y);
  const card = page.getByTestId("fabric-card");
  let found = false;
  for (let i = 0; i < 12 && !found; i++) {
    for (let dx = -40; dx <= 40 && !found; dx += 8) {
      await page.mouse.move(x + dx, y);
      await page.waitForTimeout(30);
      found = /spine switch/.test((await card.allTextContents()).join(""));
      if (found) await page.mouse.click(x + dx, y);
    }
    if (!found) await page.mouse.wheel(0, -100);
    await page.waitForTimeout(300);
  }
  expect(found).toBe(true);
  // With the pointer gone the pinned path stays lit. A plain click selects nothing: Shift does.
  await page.mouse.move(0, 0);
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "pinned");
  expect(Number(await stage(page).getAttribute("data-lit"))).toBeGreaterThan(0);
  await expect(page.getByText("Nothing selected")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stage(page)).not.toHaveAttribute("data-lit-kind", "pinned");
  await expect(page.getByText("Nothing selected")).toBeVisible();
});

test("a node under the pointer shows its card, a click selects it, a rectangle selects many", async ({
  page,
}) => {
  await open(page);
  const { cx, cy } = await zoomToLeaf(page);
  // The whole leaf is in view; its nodes are things to point at.
  expect(await tileWidth(page)).toBeGreaterThan(40);
  await page.mouse.move(cx, cy);
  const card = page.getByTestId("fabric-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText(/node\d+/);
  // The hover lights the node's path up to the core.
  await expect(stage(page)).toHaveAttribute("data-lit-kind", "hover");
  // A click selects the node and the hostlist box says which.
  await page.mouse.click(cx, cy);
  const hostlist = page.getByLabel("Hostlist");
  await expect(hostlist).toHaveValue(/^node\d+$/);
  const one = await hostlist.inputValue();
  // Shift and drag draws a rectangle that adds the nodes inside it.
  await page.keyboard.down("Shift");
  await page.mouse.move(cx - 60, cy - 120);
  await page.mouse.down();
  await page.mouse.move(cx + 140, cy + 120, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(hostlist).not.toHaveValue(one);
  const many = await hostlist.inputValue();
  expect(many).toMatch(/node\[?\d/);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Nothing selected")).toBeVisible();
  await expect(hostlist).toHaveValue("");
});

test("the machine fit shows no card and no lit path until the pointer is on something", async ({
  page,
}) => {
  await open(page);
  await expect(page.getByTestId("fabric-card")).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute("data-lit", "0");
});

/** Average colour of a 48 x 30 downsample of the map canvas, for frame continuity. */
async function canvasSnap(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas");
    if (c === null) return [];
    const off = document.createElement("canvas");
    off.width = 48;
    off.height = 30;
    const g = off.getContext("2d")!;
    g.drawImage(c, 0, 0, 48, 30);
    const d = g.getImageData(0, 0, 48, 30).data;
    const out: number[] = [];
    for (let i = 0; i < d.length; i += 4) out.push((d[i] + d[i + 1] + d[i + 2]) / 3);
    return out;
  });
}

function meanDiff(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function spread(a: number[]): number {
  if (a.length === 0) return 0;
  const mean = a.reduce((s, v) => s + v, 0) / a.length;
  const variance = a.reduce((s, v) => s + (v - mean) ** 2, 0) / a.length;
  return Math.sqrt(variance);
}

test("wheel from fit to a leaf and into a node shows the interior with no navigation, swap or spinner", async ({
  page,
}) => {
  await open(page);
  await expect(stage(page)).toBeVisible();
  const url = page.url();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("canvas.fm-canvas")!.dataset.mark = "same";
  });
  const box = (await stage(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.6);
  for (let i = 0; i < 90 && (await level(page)) !== "node"; i++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(90);
    expect(page.url()).toBe(url);
  }
  expect(await level(page)).toBe("node");
  // Find a node tile under the pointer, then keep wheeling on it until the interior is there.
  let found: { x: number; y: number } | null = null;
  for (let r = 0; r < 14 && found === null; r++) {
    for (let c = 0; c < 18 && found === null; c++) {
      const x = box.x + box.width * (0.16 + c * 0.04);
      const y = box.y + box.height * (0.2 + r * 0.05);
      await page.mouse.move(x, y);
      await page.waitForTimeout(220);
      const card = page.getByTestId("fabric-card");
      if ((await card.count()) > 0 && /node\d+/.test((await card.textContent()) ?? "")) {
        found = { x, y };
      }
    }
  }
  expect(found).not.toBeNull();
  await page.mouse.move(found!.x, found!.y);
  for (let i = 0; i < 30 && (await level(page)) !== "part"; i++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(100);
    expect(page.url()).toBe(url);
  }
  expect(await level(page)).toBe("part");
  expect(await tileWidth(page)).toBeGreaterThanOrEqual(110);
  // No view swap, no navigation, no spinner or loading line.
  expect(await page.locator("canvas.fm-canvas").getAttribute("data-mark")).toBe("same");
  expect(page.url()).toBe(url);
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"], [role="progressbar"], .spinner')).toHaveCount(0);
  expect(await page.getByText(/Loading /).count()).toBe(0);
});

test("opening a node flies the camera, docks the panel, and Esc flies back; hovering a GPU shows its card", async ({
  page,
}) => {
  await open(page);
  const url = page.url();
  const { cx, cy } = await zoomToLeaf(page);
  const leafTile = await tileWidth(page);
  const before = await canvasSnap(page);
  expect(spread(before)).toBeGreaterThan(2);

  // Record a frame every 100 ms while the camera flies to the node.
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[][]; __timer: number };
    w.__frames = [];
    const c = document.querySelector<HTMLCanvasElement>("canvas.fm-canvas")!;
    const off = document.createElement("canvas");
    off.width = 48;
    off.height = 30;
    const g = off.getContext("2d")!;
    const snap = () => {
      g.drawImage(c, 0, 0, 48, 30);
      const d = g.getImageData(0, 0, 48, 30).data;
      const out: number[] = [];
      for (let i = 0; i < d.length; i += 4) out.push((d[i] + d[i + 1] + d[i + 2]) / 3);
      return out;
    };
    w.__timer = window.setInterval(() => w.__frames.push(snap()), 100);
  });
  // Double-click the node tile: open node flies the camera and opens the docked panel.
  await page.mouse.move(cx, cy);
  await page.mouse.dblclick(cx, cy);
  await page.waitForTimeout(1000);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[][]; __timer: number };
    window.clearInterval(w.__timer);
    return w.__frames;
  });
  expect(frames.length).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < frames.length; i++) {
    expect(spread(frames[i]), `frame ${i} is not blank`).toBeGreaterThan(2);
    if (i > 0) {
      expect(meanDiff(frames[i - 1], frames[i]), `frames ${i - 1} to ${i}`).toBeLessThan(70);
    }
  }

  const dock = page.getByTestId("fabric-node");
  await expect(dock).toBeVisible();
  await expect(dock).toContainText(/node\d+/);
  expect(page.url()).not.toBe(url);
  expect(page.url()).toMatch(/node=/);
  await expect(stage(page)).toHaveAttribute("data-level", "part");
  expect(await tileWidth(page)).toBeGreaterThan(300);
  // Docked beside the map, not laid over it.
  const mapBox = (await page.locator(".fv-map").boundingBox())!;
  const dockBox = (await dock.boundingBox())!;
  expect(dockBox.x).toBeGreaterThanOrEqual(mapBox.x + mapBox.width - 1);
  expect(dockBox.y).toBeLessThan(mapBox.y + mapBox.height);

  // Hover a GPU inside the interior: its card names the GPU, its PCI address and its source.
  const canvasBox = (await page.locator("canvas.fm-canvas").boundingBox())!;
  let foundGpu = false;
  for (let r = 0; r < 16 && !foundGpu; r++) {
    for (let c = 0; c < 20 && !foundGpu; c++) {
      const x = canvasBox.x + canvasBox.width * (0.12 + c * 0.04);
      const y = canvasBox.y + canvasBox.height * (0.12 + r * 0.05);
      await page.mouse.move(x, y);
      await page.waitForTimeout(130);
      const card = page.getByTestId("fabric-card");
      const text = (await card.count()) > 0 ? ((await card.textContent()) ?? "") : "";
      // The card of a GPU itself: a NIC card names the GPU behind its switch too.
      if (/^GPU\d/.test(text)) {
        foundGpu = true;
        expect(text).toMatch(/PCI/);
        expect(text).toMatch(/documented|probe/);
      }
    }
  }
  expect(foundGpu).toBe(true);

  // Esc flies back to the camera before the node opened and closes the panel.
  await page.keyboard.press("Escape");
  await expect(dock).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(page.url()).toBe(url);
  const backTile = await tileWidth(page);
  expect(Math.abs(backTile - leafTile)).toBeLessThan(leafTile * 0.35 + 4);
});

const DEPT_BLOCKS = [
  "2× Quadro RTX 6000 · 64 cores · 256 GB · 7 nodes",
  "1× Quadro RTX 6000 · 64 cores · 256 GB · 1 node",
  "64 cores · 1 TB · 4 nodes",
  "64 cores · 256 GB · 15 nodes",
  "32 cores · 256 GB · 4 nodes",
];

async function deptState(page: Page): Promise<void> {
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("dept31.state.json") }),
  );
}

for (const [width, height] of [
  [1440, 900],
  [1024, 700],
] as const) {
  test(`a flat department cluster at ${width}x${height}: its switch, hardware blocks and cards`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, "dept31.json");
    await deptState(page);
    await page.reload();
    await expect(stage(page)).toBeVisible();
    // A tile is a card at fit: wide enough to read, not so wide that the interior replaces it.
    await expect.poll(() => tileWidth(page)).toBeGreaterThan(55);
    const fitted = await tileWidth(page);
    expect(fitted).toBeLessThan(100);
    // The described switch and one block per hardware class, GPU nodes first.
    const line = page.getByTestId("scene-switch");
    await expect(line).toContainText("31 ports");
    await expect(line).toContainText("100 Gb/s");
    await expect(line).toContainText("not measured");
    await expect(page.getByTestId("scene-blocks").getByRole("listitem")).toHaveText(DEPT_BLOCKS);
    await page.waitForTimeout(700);
    if (process.env.CRAB_SHOTS) {
      await page.screenshot({ path: `${process.env.CRAB_SHOTS}/Q7-fit-${width}.png` });
      if (width === 1440) {
        await page.evaluate(() => document.documentElement.classList.add("light"));
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${process.env.CRAB_SHOTS}/Q7-fit-light.png` });
        await page.evaluate(() => document.documentElement.classList.remove("light"));
      }
    }
  });
}

test("hovering the switch of a department cluster says it is described, not measured", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "dept31.json");
  await deptState(page);
  await page.reload();
  await expect(stage(page)).toBeVisible();
  await page.waitForTimeout(700);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  let text = "";
  for (let r = 0; r < 40 && !/not measured/.test(text); r++) {
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * (0.15 + r * 0.01));
    await page.waitForTimeout(130);
    const card = page.getByTestId("fabric-card");
    text = (await card.count()) > 0 ? ((await card.textContent()) ?? "") : "";
  }
  expect(text).toMatch(/not measured/);
  expect(text).toMatch(/100 Gb\/s/);
});

test("a flat cluster without a described switch draws no switch, only its hardware blocks", async ({
  page,
}) => {
  const answer = fixture("dept31.json") as { fabric: Record<string, unknown> };
  delete answer.fabric.physical;
  for (const group of answer.fabric.groups as Array<Record<string, unknown>>) {
    delete group.physical;
  }
  await open(page, "dept31.json", { answer });
  await deptState(page);
  await page.reload();
  await expect(stage(page)).toBeVisible();
  await expect(page.getByTestId("scene-switch")).toHaveCount(0);
  await expect(page.getByTestId("scene-blocks").getByRole("listitem")).toHaveText(DEPT_BLOCKS);
});

test("a department cluster zooms from a group to the inside of a node", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "dept31.json");
  await deptState(page);
  await page.reload();
  await expect(stage(page)).toBeVisible();
  await page.waitForTimeout(700);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  const before = await tileWidth(page);
  // Wheel in over the big block: one group fills the stage.
  await page.mouse.move(box.x + box.width * 0.66, box.y + box.height * 0.55);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(500);
  await page.mouse.move(box.x + 6, box.y + box.height - 6);
  await page.waitForTimeout(300);
  if (process.env.CRAB_SHOTS) {
    await page.screenshot({ path: `${process.env.CRAB_SHOTS}/Q7-group.png` });
  }
  await page.mouse.move(box.x + box.width * 0.66, box.y + box.height * 0.55);
  for (let i = 0; i < 14 && (await level(page)) !== "part"; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(500);
  expect(await level(page)).toBe("part");
  expect(await tileWidth(page)).toBeGreaterThan(before * 1.2);
  if (process.env.CRAB_SHOTS) {
    await page.screenshot({ path: `${process.env.CRAB_SHOTS}/Q7-interior.png` });
  }
});

test("a department cluster keeps its cards under the Jobs view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const job = (id: string, nodes: string, count: number) => ({
    id,
    user: "alice",
    name: `crab_${id}`,
    state: "RUNNING",
    slurm_state: "RUNNING",
    nodes,
    node_count: count,
    elapsed: "0:10:00",
    limit: "1:00:00",
    left: "0:50:00",
    reason: "None",
    start: "2026-12-21T09:00:00+01:00",
    expected_nodes: "",
    partition: "batch",
    mine: true,
    crab: true,
  });
  const queue = {
    schema: 2,
    queue_version: 1,
    generated_at: "2026-12-21T08:00:00Z",
    user: "alice",
    visibility: "all",
    running: [job("5001", "node[004-006,011-014]", 7), job("5002", "node[001-003,008]", 4)],
    pending: [],
    counts: { running: 2, pending: 0 },
  };
  await open(page, "dept31.json", { query: "?mode=jobs", queue });
  await deptState(page);
  await page.reload();
  await expect(stage(page)).toHaveAttribute("data-mode", "jobs");
  await page.waitForTimeout(700);
  await expect(page.getByTestId("scene-blocks").getByRole("listitem")).toHaveText(DEPT_BLOCKS);
  if (process.env.CRAB_SHOTS) {
    await page.screenshot({ path: `${process.env.CRAB_SHOTS}/Q7-jobs.png` });
  }
});
