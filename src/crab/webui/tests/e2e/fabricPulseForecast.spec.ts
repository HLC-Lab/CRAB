/**
 * Phase P3 on a documented machine (`physical7k`): the pulse line in the header, "where would it
 * land?" in the Jobs rail (a round trip against a mocked route), the usage of your own job, and the
 * camera move into a node (the map flies to the tile first, then the interior fades in). The API
 * answers are served through `page.route`.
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

const PULSE = {
  schema: 2,
  pulse_version: 1,
  taken_at: "2026-12-21T09:00:00Z",
  pulse: {
    running: 2852,
    pending: 4819,
    backfill: { last_cycle_us: 25_300_000, mean_cycle_us: 22_000_000 },
  },
  partitions: [
    { name: "acc", state: "UP", nodes: 1120, cpus: 71680, gpus: 4480, max_time: "2-00:00:00" },
  ],
  reasons: {},
};

/** One running job of yours on four nodes, with its usage when the poll asks for it. */
function queue(usage: boolean): Record<string, unknown> {
  const job: Record<string, unknown> = {
    id: "5001",
    user: "me",
    name: "crab_osu",
    state: "RUNNING",
    slurm_state: "RUNNING",
    nodes: "node[6481-6484]",
    node_count: 4,
    elapsed: "0:12:05",
    limit: "1:00:00",
    left: "0:47:55",
    reason: "None",
    start: "2026-12-21T09:00:00+01:00",
    expected_nodes: "",
    partition: "acc",
    mine: true,
    crab: true,
  };
  if (usage) {
    job.usage = {
      steps: [{ step: "batch", ave_cpu_s: 725, max_rss_bytes: 3.1 * 1024 ** 3 }],
    };
    job.energy_j = 4200;
  }
  return {
    schema: 2,
    queue_version: 1,
    generated_at: "2026-12-21T08:00:00Z",
    user: "me",
    visibility: "all",
    running: [job],
    pending: [],
    counts: { running: 1, pending: 0 },
  };
}

interface Calls {
  queue: string[];
  forecast: string[];
}

async function open(
  page: Page,
  opts: {
    query?: string;
    pulse?: Record<string, unknown>;
    forecast?: (url: URL) => Record<string, unknown>;
  } = {},
): Promise<Calls> {
  const calls: Calls = { queue: [], forecast: [] };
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
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    calls.queue.push(url.search);
    return route.fulfill({ json: queue(url.searchParams.get("usage") === "true") });
  });
  await page.route(/\/api\/remotes\/[^/]+\/pulse(\?.*)?$/, (route) =>
    route.fulfill({ json: opts.pulse ?? PULSE }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/forecast(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    calls.forecast.push(url.search);
    const answer = opts.forecast?.(url) ?? { schema: 2, refused: "no forecast mocked", nodes: [] };
    return route.fulfill({ json: answer });
  });
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-documented.json"), host } });
  });
  await page.goto(`/remotes/lab/fabric${opts.query ?? ""}`);
  return calls;
}

test("the header carries one line for the whole machine, with the partitions on hover", async ({
  page,
}) => {
  await open(page);
  const pulse = page.getByTestId("fabric-pulse");
  // The first test of a cold run waits for the 7,600-node layout: a generous timeout.
  await expect(pulse).toHaveText("2,852 running · 4,819 waiting · cycle 25 s", { timeout: 20_000 });
  await expect(pulse).toHaveAttribute("title", /acc: 1,120 nodes · 71,680 CPUs · 4,480 GPUs/);
});

test("a site that gives no counters shows no line, and says why on the note under the header", async ({
  page,
}) => {
  await open(page, {
    pulse: { schema: 2, pulse: null, partitions: null, reasons: { pulse: "sdiag is not allowed" } },
  });
  await expect(page.getByTestId("fabric-summary")).toBeVisible();
  await expect(page.getByTestId("fabric-pulse")).toHaveCount(0);
});

test("asking where a shape would land sends the shape and shows when and where", async ({
  page,
}) => {
  const calls = await open(page, {
    query: "?mode=jobs",
    forecast: () => ({
      schema: 2,
      forecast_version: 1,
      taken_at: "2026-12-21T07:16:00Z",
      start: "2026-12-23T16:16:00+02:00",
      nodes: ["node6481", "node6482"],
      hostlist: "node[6481-6482]",
      partition: "acc",
      processors: 160,
    }),
  });
  await page.getByText("Where would it land?").click();
  await page.getByTestId("forecast-nodes").fill("2");
  await page.getByTestId("forecast-gpus").fill("4");
  await page.getByTestId("forecast-time").fill("30");
  await page.getByTestId("forecast-ask").click();
  await expect(page.getByTestId("forecast-text")).toHaveText("in 2 d 7 h · Wed 16:16");
  await expect(page.getByTestId("forecast-result")).toContainText("acc · 2 nodes");
  expect(calls.forecast).toHaveLength(1);
  const query = new URLSearchParams(calls.forecast[0]);
  expect(query.get("nodes")).toBe("2");
  expect(query.get("gpus_per_node")).toBe("4");
  expect(query.get("time")).toBe("30");
  // Clear takes the answer away.
  await page.getByTestId("forecast-clear").click();
  await expect(page.getByTestId("forecast-result")).toHaveCount(0);
});

test("Slurm's refusal is shown as it came", async ({ page }) => {
  const refused = "Requested node configuration is not available";
  await open(page, { query: "?mode=jobs", forecast: () => ({ schema: 2, refused, nodes: [] }) });
  await page.getByText("Where would it land?").click();
  await page.getByTestId("forecast-nodes").fill("9999");
  await page.getByTestId("forecast-ask").click();
  await expect(page.getByTestId("forecast-text")).toHaveText(refused);
});

test("a shape the form cannot send is refused in the form, and no request is made", async ({
  page,
}) => {
  const calls = await open(page, { query: "?mode=jobs" });
  await page.getByText("Where would it land?").click();
  await page.getByTestId("forecast-nodes").fill("zero");
  await page.getByTestId("forecast-ask").click();
  await expect(page.getByRole("alert")).toContainText("Nodes: a whole number, 1 or more.");
  expect(calls.forecast).toHaveLength(0);
});

test("Jobs mode asks the queue for usage and shows it under your running job", async ({ page }) => {
  const calls = await open(page, { query: "?mode=jobs" });
  const usage = page.getByTestId("job-usage-5001");
  await expect(usage).toHaveText("batch 00:12:05 · peak 3.1 GiB · 4.2 kJ");
  expect(calls.queue.some((q) => q.includes("usage=true"))).toBe(true);
});

test("the state mode does not ask for usage", async ({ page }) => {
  // The queue is not polled in State mode at all.
  const calls = await open(page);
  await expect(page.getByTestId("fabric-pulse")).toBeVisible();
  expect(calls.queue).toHaveLength(0);
});

test("the node view of your own job shows its usage and the memory bar", async ({ page }) => {
  await open(page, { query: "?mode=jobs&node=node6481" });
  await expect(page.getByTestId("node-usage")).toContainText("batch 00:12:05 · peak 3.1 GiB", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("node-mem")).toBeVisible();
});

test("opening a node flies the map there first, then the interior comes in over the tile", async ({
  page,
}) => {
  await open(page);
  const row = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: /^GPU island 4 / });
  await row.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await page.keyboard.press("ArrowRight");
  const leaf = page
    .getByRole("tree", { name: "Groups" })
    .getByRole("treeitem", { name: /^leaf 4\.1 / });
  await leaf.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  const box = (await page.locator("canvas.fm-canvas").boundingBox())!;
  await page.locator("canvas.fm-canvas").focus();
  let opened = false;
  // When the sheet's phase changed to opening and to open, in the page's own clock.
  await page.evaluate(() => {
    const times: Record<string, number> = {};
    (window as unknown as { __times: Record<string, number> }).__times = times;
    const note = () => {
      const phase = document.querySelector<HTMLElement>("[data-testid=fabric-node]")?.dataset.phase;
      if ((phase === "opening" || phase === "open") && times[phase] === undefined) {
        times[phase] = performance.now();
      }
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-phase"],
    });
  });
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
  // The camera flew for about 380 ms before the interior came in, and that took 300 ms more. The
  // scene map has no flight yet (step Q5): there the interior comes in over the tile at once, and
  // the 300 ms of its arrival is what is left to assert.
  const times = await page.evaluate(
    () => (window as unknown as { __times: Record<string, number> }).__times,
  );
  const flies = (await page.getByTestId("scene-map").count()) === 0;
  expect(times.open - times.opening).toBeGreaterThan(flies ? 500 : 250);
});
