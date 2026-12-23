/**
 * The fabric page, smoke only: open it from a remote's row, read the summary, type a hostlist and
 * see the selection, dim with a facet, switch the mode and reload, and see an unavailable fabric
 * say why, then Jobs mode (the rail, its filters, a click that selects a job), Traffic mode (its
 * source tag, the picker, the fallback to an estimate) and the node view (`?node=`, Esc, Close, a
 * sheet on a narrow window). The fabric, its node states, its queue, its traffic and the node
 * detail are the real cells23, lab4 and node fixtures, served through
 * `page.route`: no cluster is needed. M12 extends this with keyboard and accessibility flows.
 *
 * With CRAB_SHOTS_DIR set, it saves screenshots there (render-verify).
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

/** The node answer of a site that hides node details: a probe in your job, else the reason. */
function hiddenNode(host: string): Record<string, unknown> {
  if (host === "node0001") return { ...fixture("node-hidden.json"), host };
  return {
    schema: 2,
    node_detail_version: 1,
    host,
    available: false,
    node_facts: "hidden",
    notes: [
      `This cluster hides node details from users, and you have no running job on ${host} to probe it.`,
    ],
  };
}

/** Your own running job on node0001-0002, as a site that hides the other users' jobs shows it. */
function ownQueue(): Record<string, unknown> {
  const base = fixture("cells23.queue.json") as { running: Record<string, unknown>[] };
  const job = {
    ...base.running[0],
    id: "2000001",
    user: "me",
    name: "my_bench",
    nodes: "node[0001-0002]",
    node_count: 2,
    mine: true,
  };
  return {
    ...base,
    user: "me",
    visibility: "own",
    running: [job],
    pending: [],
    counts: { running: 1, pending: 0, nodes_busy: 2 },
  };
}

/** Serve the remotes list and the fabric of every remote from fixtures. */
async function serve(
  page: Page,
  name: "cells23" | "lab4" | "hidden7k" | "unavailable",
  queue: Record<string, unknown> = fixture("cells23.queue.json"),
  traffic: Record<string, unknown> = fixture("cells23.traffic.json"),
): Promise<void> {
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
    route.fulfill({
      json: fixture(`${name === "lab4" || name === "hidden7k" ? name : "cells23"}.state.json`),
    }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: queue }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({ json: traffic }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    if (name === "hidden7k") return route.fulfill({ json: hiddenNode(host) });
    return route.fulfill({ json: { ...fixture("node-live.json"), host } });
  });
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
  await expect(page.getByTestId("jobs-rail")).toBeVisible();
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
  // One banner says there is no node state; the key does not repeat it.
  await expect(page.locator(".fv-notice")).toBeVisible();
  await expect(page.getByText("No live node state")).toHaveCount(0);
  // One group, a local scheduler: no panel button and no side panel, and no Jobs or Traffic.
  await expect(page.getByRole("button", { name: /panel$/ })).toHaveCount(0);
  await expect(page.locator("#fabric-panel")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Map mode" })).toHaveCount(0);
  // The empty result bar is short; the how-to is in its tooltip.
  await expect(page.getByTestId("fabric-result")).toHaveText("Nothing selected");
  await shot(page, "fabric-lab4");
});

test("an unavailable fabric says why and offers a retry", async ({ page }) => {
  await serve(page, "unavailable");
  await page.goto("/remotes/lab/fabric");
  await expect(page.locator(".fv-message")).toContainText("crab is not installed on this cluster");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Jobs mode lists the queue in a rail, and its filters and search narrow it", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?mode=jobs");
  const rail = page.getByTestId("jobs-rail");
  await expect(page.getByTestId("jobs-summary")).toHaveText("2,541 of 4,248 nodes busy");
  await expect(rail.getByTestId("jobs-tab-running")).toContainText("264");
  await expect(rail.getByTestId("jobs-tab-pending")).toContainText("44");
  // The biggest running job comes first.
  await expect(rail.getByRole("button").filter({ hasText: "1000001" }).first()).toBeVisible();
  await shot(page, "fabric-jobs");
  await rail.getByTestId("jobs-tab-pending").click();
  // Why they wait, summed in plain words before the list.
  await expect(rail).toContainText("wait for free nodes");
  await shot(page, "fabric-jobs-pending");
  await rail.getByTestId("jobs-tab-running").click();
  await rail.getByLabel("Search jobs").fill("1000001");
  await expect(rail.locator("[data-testid^=job-row-]")).toHaveCount(1);
  await rail.getByLabel("Search jobs").fill("no such job anywhere");
  await expect(rail).toContainText("No job matches.");
});

test("a click on a job in the rail selects its nodes, and Undo takes them back", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await page.getByTestId("job-row-1000001").click();
  await expect(page.getByTestId("fabric-result")).toContainText("240 nodes");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("fabric-result")).toContainText("Nothing selected");
});

test("a site that hides other users' jobs says so", async ({ page }) => {
  await serve(page, "cells23", { ...fixture("cells23.queue.json"), visibility: "own" });
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await expect(page.getByTestId("jobs-banner")).toHaveText("This cluster shows only your jobs");
});

test("Traffic mode names its source: measured with data, and the picker switches to the estimate", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric");
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "Traffic" })
    .click();
  await expect(page).toHaveURL(/\?mode=traffic$/);
  const tag = page.getByTestId("traffic-source-tag");
  await expect(tag).toContainText("measured");
  const panel = page.getByTestId("traffic-panel");
  await expect(panel).toContainText("Measured");
  await expect(panel).toContainText("12 nodes, busiest NIC 11.0 Gb/s");
  await expect(panel.getByTestId("traffic-tiers")).toContainText("cell → top");
  await expect(page.getByTestId("fabric-key-traffic")).toContainText("share of link rate");
  await shot(page, "fabric-traffic-measured");
  await panel.getByTestId("traffic-pick-estimated").click();
  await expect(tag).toContainText("estimated");
  await expect(panel.getByTestId("traffic-tiers")).toContainText("leaf → cell");
  await expect(page.getByTestId("fabric-key-traffic")).toContainText("share of the busiest cable");
  await shot(page, "fabric-traffic-estimated");
  await panel.getByTestId("traffic-pick-measured").click();
  await expect(tag).toContainText("measured");
});

test("Traffic mode with nothing measured falls back to the estimate and says why", async ({
  page,
}) => {
  await serve(page, "cells23", fixture("cells23.queue.json"), {
    schema: 2,
    measured: false,
    links_stale: false,
    skipped_jobs: 0,
    hosts: {},
    links: [],
    notes: ["No measurement: no running job of yours."],
  });
  await page.goto("/remotes/lab/fabric?mode=traffic");
  await expect(page.getByTestId("traffic-source-tag")).toContainText("estimated");
  await expect(page.getByTestId("traffic-reasons")).toContainText(
    "No measurement: no running job of yours.",
  );
  await expect(page.getByTestId("traffic-pick-measured")).toHaveCount(0);
});

test("Traffic mode with no jobs and no counters says there is no data", async ({ page }) => {
  await serve(
    page,
    "cells23",
    { ...fixture("cells23.queue.json"), running: [], pending: [] },
    { schema: 2, measured: false, links_stale: false, skipped_jobs: 0, hosts: {}, links: [] },
  );
  await page.goto("/remotes/lab/fabric?mode=traffic");
  await expect(page.getByTestId("traffic-source-tag")).toContainText("none");
  await expect(page.getByTestId("traffic-reasons")).toContainText("No running jobs to estimate");
});

test("Traffic mode asks for a measurement only while it is open", async ({ page }) => {
  let asked = 0;
  await serve(page, "cells23");
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) => {
    asked += 1;
    return route.fulfill({ json: fixture("cells23.traffic.json") });
  });
  await page.goto("/remotes/lab/fabric");
  await page.waitForTimeout(600);
  expect(asked).toBe(0);
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "Traffic" })
    .click();
  await expect(page.getByTestId("traffic-source-tag")).toContainText("measured");
  expect(asked).toBe(1);
  await page
    .getByRole("group", { name: "Map mode" })
    .getByRole("button", { name: "State" })
    .click();
  await page.waitForTimeout(300);
  expect(asked).toBe(1);
});

test("?node= opens the node view over the map, Esc and Close close it and clear the URL", async ({
  page,
}) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?mode=jobs&node=node0001");
  const drawer = page.getByTestId("fabric-node");
  await expect(drawer.getByRole("heading", { name: "node0001" })).toBeVisible();
  // The job on the node comes from the queue: id, name and the time left.
  await expect(drawer).toContainText("job 1000001");
  await expect(drawer).toContainText("19:41:25 left");
  await shot(page, "fabric-node-drawer");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\?mode=jobs$/);
  await page.goto("/remotes/lab/fabric?node=node0001");
  await drawer.getByRole("button", { name: "Close node view" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/fabric$/);
});

test("a host that is not on the map opens nothing", async ({ page }) => {
  await serve(page, "cells23");
  await page.goto("/remotes/lab/fabric?node=not-a-node");
  await expect(page.getByTestId("fabric-summary")).toBeVisible();
  await expect(page.getByTestId("fabric-node")).toHaveCount(0);
});

test("on a narrow window the node view is a full-screen sheet", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await serve(page, "dfly");
  // The full-screen sheet with the diagram is the old map's: the scene map draws the node itself.
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) =>
    route.fulfill({ json: onOldMap("dfly", fixture("dfly.json")) }),
  );
  await page.goto("/remotes/lab/fabric?node=node0001");
  const sheet = page.getByTestId("fabric-node");
  await expect(sheet.getByRole("heading", { name: "node0001" })).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(790);
  expect(box?.height).toBeGreaterThanOrEqual(890);
  await shot(page, "fabric-node-sheet");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

// A site that hides node details (Slurm PrivateData=nodes): the switch tree, and a state only for
// the nodes of your own jobs (hidden7k: node0001-0002).

test("a site that hides node details opens its map with one note, and unknown is not idle", async ({
  page,
}) => {
  await serve(page, "hidden7k", ownQueue());
  await page.goto("/remotes/lab/fabric");
  await expect(page.getByTestId("fabric-summary")).toHaveText(
    "7,612 nodes · 10 cells · 161 leaves",
  );
  // One notice line, one sentence; the parser's own notes never reach the page.
  const notice = page.locator(".fv-notice");
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText(
    "This cluster hides node details: the map shows the switch tree, and only your jobs' nodes have a state.",
  );
  await expect(page.getByText("Partitions, GPUs and node states are unknown")).toHaveCount(0);
  await expect(page.getByText("hides node details")).toHaveCount(1);
  // Your own jobs' nodes are allocated, all the others unknown; nothing is idle.
  await expect(
    page.getByRole("img", { name: /10 cells, 161 leaves, 7612 nodes, 7610 unknown/ }),
  ).toBeVisible();
  const key = page.getByTestId("fabric-key-state");
  await expect(key).toContainText("allocated");
  await expect(key).toContainText("unknown");
  await expect(key).toContainText("7,610");
  await expect(key.locator(".fk-state:visible", { hasText: "idle" })).toHaveCount(0);
  // The facets have nothing to filter: not offered, not disabled.
  await expect(page.getByRole("group", { name: "Filter the map" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Idle now" })).toHaveCount(0);
  await shot(page, "M13b-hidden-state");
  await page.evaluate(() => document.documentElement.classList.add("light"));
  await shot(page, "M13b-hidden-state-light");
});

test("on a site that hides node details a hostlist selection still works and is counted", async ({
  page,
}) => {
  await serve(page, "hidden7k", ownQueue());
  await page.goto("/remotes/lab/fabric");
  await page.getByLabel("Hostlist").fill("node[0001-0010]");
  const result = page.getByTestId("fabric-result");
  await expect(result).toContainText("10 nodes");
  await expect(result).toContainText("1 leaf");
  await expect(result).toContainText("GPUs unknown");
  await expect(result).not.toContainText("no GPUs");
  const mix = page.getByRole("list", { name: "State of the selected nodes" });
  await expect(mix).toContainText("allocated 2");
  await expect(mix).toContainText("unknown 8");
  await expect(mix).not.toContainText("idle");
});

test("Jobs mode on a site that hides node details lists your own jobs", async ({ page }) => {
  await serve(page, "hidden7k", ownQueue());
  await page.goto("/remotes/lab/fabric?mode=jobs");
  await expect(page.getByTestId("jobs-banner")).toHaveText("This cluster shows only your jobs");
  await expect(page.getByTestId("jobs-rail")).toContainText("my_bench");
  await shot(page, "M13b-hidden-jobs");
});

test("the node of your job on a site that hides node details is drawn from its probe", async ({
  page,
}) => {
  await serve(page, "hidden7k", ownQueue());
  await page.goto("/remotes/lab/fabric?node=node0001");
  const drawer = page.getByTestId("fabric-node");
  await expect(drawer.getByRole("heading", { name: "node0001" })).toBeVisible();
  await expect(drawer).toContainText("these facts come from the probe in your job");
  const specs = drawer.getByTestId("node-specs");
  await expect(specs).toBeVisible();
  await expect(specs.locator("p", { hasText: /^4 × / })).toHaveCount(1);
  await shot(page, "M13b-hidden-node-probe");
});

test("a node without a job of yours on a site that hides node details says why and draws nothing", async ({
  page,
}) => {
  await serve(page, "hidden7k", ownQueue());
  await page.goto("/remotes/lab/fabric?node=node0100");
  const drawer = page.getByTestId("fabric-node");
  await expect(drawer.getByRole("heading", { name: "node0100" })).toBeVisible();
  await expect(drawer).toContainText("you have no running job on node0100 to probe it");
  await expect(drawer.locator("svg")).toHaveCount(0);
  await expect(drawer).not.toContainText("No probe yet");
  await shot(page, "M13b-hidden-node-no-job");
});
