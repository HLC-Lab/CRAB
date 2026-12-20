/**
 * The fabric page from the keyboard, and what it tells assistive technology. The map is a canvas,
 * opaque to a screen reader, so its group list (a tree) is the accessible twin: everything the map
 * does must be possible with keys through the list and the hostlist box. No test here calls a
 * mouse method; focus moves with Tab.
 *
 * Real bindings these tests rely on:
 *  - group list (tree): Up/Down/Home/End move, Right opens a group then steps into it, Left closes
 *    it or steps out, Space toggles the group's selection (a fully selected group is taken out),
 *    Enter zooms the map to it, Ctrl-Z / Ctrl-Y / Ctrl-Shift-Z undo and redo
 *  - map (canvas, focusable): Ctrl-Z / Ctrl-Y undo and redo, Enter opens the hovered node or the
 *    only selected one, + - 0 zoom and fit, arrows pan
 *  - page: "/" jumps to the hostlist box, Esc closes the node view and puts focus back
 *
 * The fabric, its node states, its queue and the node detail are the fixtures of `fabric.spec.ts`,
 * served through `page.route`: no cluster is needed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";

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

/** Serve the remotes list and the cells23 fabric of every remote from fixtures. */
async function serve(page: Page, unavailable = false): Promise<void> {
  await page.route(/\/api\/remotes$/, (route) => route.fulfill({ json: [REMOTE] }));
  await page.route(/\/api\/remotes\/[^/]+\/fabric(\?.*)?$/, (route) => {
    if (unavailable) {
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
      json: { ...fixture("cells23.json"), cached_at: "2026-01-01T00:00:00Z", from_cache: false },
    });
  });
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/state$/, (route) =>
    route.fulfill({ json: fixture("cells23.state.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/queue(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.queue.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/traffic(\?.*)?$/, (route) =>
    route.fulfill({ json: fixture("cells23.traffic.json") }),
  );
  await page.route(/\/api\/remotes\/[^/]+\/fabric\/node\/[^/]+$/, (route) => {
    const host = decodeURIComponent(route.request().url().split("/fabric/node/")[1]);
    return route.fulfill({ json: { ...fixture("node-live.json"), host } });
  });
}

/** Open the fabric page and wait for the map; focus starts on the page body. */
async function openFabric(page: Page, query = ""): Promise<void> {
  await serve(page);
  await page.goto(`/remotes/lab/fabric${query}`);
  await expect(page.getByTestId("fabric-summary")).toBeVisible();
}

/** Move focus with the keyboard until it lands on `target`; fails if it never does. */
async function tabTo(page: Page, target: Locator, key = "Tab", max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`focus never reached ${target} in ${max} ${key} presses`);
}

/** The node count the result bar states: "170 nodes · …" gives 170; null when nothing is selected. */
async function selectedNodes(page: Page): Promise<number | null> {
  const text = (await page.getByTestId("fabric-result").textContent()) ?? "";
  const match = /^\s*([\d,]+) nodes?\b/.exec(text);
  return match ? Number(match[1].replace(/,/g, "")) : null;
}

const MODES = ["State", "Jobs", "Traffic"] as const;

function modeButton(page: Page, name: string): Locator {
  return page.getByRole("group", { name: "Map mode" }).getByRole("button", { name, exact: true });
}

/** The visible controls that have no accessible name, as short descriptions. */
async function unnamedInputs(page: Page): Promise<string[]> {
  return page.locator("input:not([type=hidden]), select, textarea").evaluateAll((els) =>
    (els as HTMLInputElement[])
      .filter((e) => e.getClientRects().length > 0)
      .filter(
        (e) =>
          !(
            (e.labels?.length ?? 0) > 0 ||
            e.getAttribute("aria-label") ||
            e.getAttribute("aria-labelledby")
          ),
      )
      .map((e) => `<${e.tagName.toLowerCase()} type=${e.type} placeholder="${e.placeholder}">`),
  );
}

/** The visible buttons, tree items and the map canvas that have no accessible name. */
async function unnamedWidgets(page: Page): Promise<string[]> {
  return page
    .locator("button, [role=treeitem], [role=img], [role=tree], [role=dialog]")
    .evaluateAll((els) =>
      els
        .filter((e) => e.getClientRects().length > 0)
        .filter(
          (e) =>
            !(
              (e.textContent ?? "").trim() ||
              e.getAttribute("aria-label") ||
              e.getAttribute("aria-labelledby")
            ),
        )
        .map(
          (e) =>
            `<${e.tagName.toLowerCase()} role=${e.getAttribute("role")} class="${e.className}" title="${e.getAttribute("title") ?? ""}">`,
        ),
    );
}

test.describe("fabric page, keyboard only", () => {
  test("the group list selects a cell, subtracts a leaf, undoes it; / edits the hostlist", async ({
    page,
  }) => {
    await openFabric(page);
    const result = page.getByTestId("fabric-result");
    await expect(result).toContainText("Nothing selected");

    // Tab to the group list: its one tab stop is the first row, the top of the tree.
    const tree = page.getByRole("tree", { name: "Groups" });
    const rows = tree.getByRole("treeitem");
    await tabTo(page, rows.first());
    await expect(rows.first()).toBeFocused();

    // Down to the first cell, Space selects it, and the result bar counts its 180 nodes.
    await page.keyboard.press("ArrowDown");
    const focused = tree.locator("[role=treeitem]:focus");
    await expect(focused).toContainText("cell 1");
    await expect(focused).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("Space");
    await expect(focused).toHaveAttribute("aria-selected", "true");
    await expect(result).toContainText("180 nodes");
    expect(await selectedNodes(page)).toBe(180);
    // The map announces the change in its live region.
    await expect(page.locator(".fm-sr")).toHaveText("180 nodes selected");

    // Open the cell, step into its first leaf (10 nodes) and Space takes it out of the selection.
    await expect(focused).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowRight");
    await expect(focused).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowRight");
    await expect(focused).toContainText("leaf 1.1");
    await expect(focused).toHaveAttribute("title", "sw0001 · 10 nodes");
    await expect(focused).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Space");
    await expect(focused).toHaveAttribute("aria-selected", "false");
    await expect(result).toContainText("170 nodes");
    expect(await selectedNodes(page)).toBe(170);

    // Ctrl-Z, with focus still in the list, gives the leaf back; Ctrl-Shift-Z takes it out again.
    await page.keyboard.press("Control+z");
    await expect(result).toContainText("180 nodes");
    expect(await selectedNodes(page)).toBe(180);
    await page.keyboard.press("Control+Shift+z");
    expect(await selectedNodes(page)).toBe(170);
    await page.keyboard.press("Control+z");
    expect(await selectedNodes(page)).toBe(180);

    // "/" jumps to the hostlist box, which shows the selection as a hostlist.
    const box = page.getByLabel("Hostlist");
    await page.keyboard.press("/");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("node[0001-0180]");

    // A new hostlist and Enter change the selection.
    await page.keyboard.press("Control+a");
    await page.keyboard.type("node[0001-0010]");
    await page.keyboard.press("Enter");
    await expect(result).toContainText("10 nodes");
    expect(await selectedNodes(page)).toBe(10);
    await expect(result).toContainText("1 leaf");
  });

  test("the result bar's Undo and Redo buttons work from the keyboard", async ({ page }) => {
    await openFabric(page);
    await page.keyboard.press("/");
    await page.keyboard.type("node[0001-0010]");
    await page.keyboard.press("Enter");
    expect(await selectedNodes(page)).toBe(10);

    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const redo = page.getByRole("button", { name: "Redo", exact: true });
    await tabTo(page, undo);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("fabric-result")).toContainText("Nothing selected");
    await tabTo(page, redo);
    await page.keyboard.press("Space");
    expect(await selectedNodes(page)).toBe(10);
  });

  test("Home, End and Left move through the tree; Enter on a row zooms and keeps the selection", async ({
    page,
  }) => {
    await openFabric(page);
    const tree = page.getByRole("tree", { name: "Groups" });
    const rows = tree.getByRole("treeitem");
    await tabTo(page, rows.first());
    const focused = tree.locator("[role=treeitem]:focus");
    await page.keyboard.press("End");
    await expect(focused).toContainText("cell 23");
    await page.keyboard.press("Home");
    await expect(focused).toContainText("top");
    // Enter zooms the map to the group; it must not change what is selected.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("fabric-result")).toContainText("Nothing selected");
    // Left on a leaf steps out to its parent.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(focused).toContainText("leaf 1.1");
    await page.keyboard.press("ArrowLeft");
    await expect(focused).toContainText("cell 1");
  });

  test("the mode switch works from the keyboard and exposes its state", async ({ page }) => {
    await openFabric(page);
    const group = page.getByRole("group", { name: "Map mode" });
    // One group, three toggle buttons, exactly one pressed.
    await expect(group.getByRole("button")).toHaveCount(3);
    const pressed = async () =>
      Promise.all(MODES.map((m) => modeButton(page, m).getAttribute("aria-pressed")));
    expect(await pressed()).toEqual(["true", "false", "false"]);

    await tabTo(page, modeButton(page, "Jobs"));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\?mode=jobs$/);
    expect(await pressed()).toEqual(["false", "true", "false"]);
    await expect(page.getByTestId("jobs-rail")).toBeVisible();

    await tabTo(page, modeButton(page, "Traffic"));
    await page.keyboard.press("Space");
    await expect(page).toHaveURL(/\?mode=traffic$/);
    expect(await pressed()).toEqual(["false", "false", "true"]);
    await expect(page.getByTestId("traffic-source-tag")).toBeVisible();

    await tabTo(page, modeButton(page, "State"), "Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/fabric$/);
    expect(await pressed()).toEqual(["true", "false", "false"]);
  });

  test("the node view opens with Enter from the map, and Esc closes it with focus back", async ({
    page,
  }) => {
    await openFabric(page);
    // One selected node: Enter on the map opens it.
    await page.keyboard.press("/");
    await page.keyboard.type("node0001");
    await page.keyboard.press("Enter");
    expect(await selectedNodes(page)).toBe(1);

    const map = page.getByRole("img", { name: /23 cells/ });
    await tabTo(page, map);
    await page.keyboard.press("Enter");
    const drawer = page.getByTestId("fabric-node");
    await expect(drawer.getByRole("heading", { name: "node0001" })).toBeVisible();
    await expect(page).toHaveURL(/\?node=node0001$/);

    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(/\/fabric$/);
    await expect(map).toBeFocused();
  });
});

test.describe("fabric page, accessible names and live regions", () => {
  test("every input, select, button, tree item and the map canvas has a name", async ({ page }) => {
    await openFabric(page);
    await expect(page.getByRole("tree", { name: "Groups" })).toBeVisible();
    await page.getByRole("button", { name: "Idle now" }).focus();
    await page.keyboard.press("Space"); // the facet strip's extra controls
    await expect(page.getByText("nodes match")).toBeVisible();
    expect(await unnamedInputs(page), "state mode, inputs").toEqual([]);
    expect(await unnamedWidgets(page), "state mode, widgets").toEqual([]);

    // The same page in the other modes, and with the node view open over it.
    await page.goto("/remotes/lab/fabric?mode=jobs");
    await expect(page.getByTestId("jobs-rail")).toBeVisible();
    await expect(page.getByTestId("jobs-summary")).toBeVisible();
    expect(await unnamedInputs(page), "jobs mode, inputs").toEqual([]);
    expect(await unnamedWidgets(page), "jobs mode, widgets").toEqual([]);

    await page.goto("/remotes/lab/fabric?mode=traffic");
    await expect(page.getByTestId("traffic-panel")).toBeVisible();
    expect(await unnamedInputs(page), "traffic mode, inputs").toEqual([]);
    expect(await unnamedWidgets(page), "traffic mode, widgets").toEqual([]);

    await page.goto("/remotes/lab/fabric?node=node0001");
    await expect(page.getByTestId("fabric-node").getByRole("heading")).toBeVisible();
    await expect(page.getByTestId("fabric-node")).toContainText("node0001");
    expect(await unnamedInputs(page), "node view, inputs").toEqual([]);
    expect(await unnamedWidgets(page), "node view, widgets").toEqual([]);
  });

  test("text that changes sits in a live region", async ({ page }) => {
    await openFabric(page);
    // The result bar is a status; so is the map's own announcement.
    await expect(page.getByTestId("fabric-result")).toHaveAttribute("role", "status");
    await expect(page.locator(".fm-sr")).toHaveAttribute("aria-live", "polite");

    // A bad hostlist: the note is a status, wired to the input, which is marked invalid.
    const box = page.getByLabel("Hostlist");
    const note = page.locator("#fabric-hostlist-note");
    await expect(note).toHaveAttribute("role", "status");
    await expect(box).toHaveAttribute("aria-describedby", "fabric-hostlist-note");
    await page.keyboard.press("/");
    await page.keyboard.type("node[0001-");
    await page.keyboard.press("Enter");
    await expect(note).not.toBeEmpty();
    await expect(box).toHaveAttribute("aria-invalid", "true");

    // The facet strip's "N of M nodes match" is a status.
    await page.getByRole("button", { name: "Idle now" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByText("nodes match")).toHaveAttribute("role", "status");

    // The outcome of Copy is a status, whether the browser allowed the clipboard or not.
    await box.focus(); // select something to copy first
    await page.keyboard.press("Control+a");
    await page.keyboard.type("node[0001-0010]");
    await page.keyboard.press("Enter");
    await tabTo(page, page.getByRole("button", { name: "Copy hostlist" }));
    await page.keyboard.press("Enter");
    const copied = page.locator(".rb-copied");
    await expect(copied).toHaveText(/Copied|Could not copy/);
    await expect(copied).toHaveAttribute("role", "status");

    // The time of the node states is plain text: it changes on every poll, so announcing it would
    // interrupt a screen reader every 45 seconds; it is not a live region on purpose.
    await expect(page.locator(".fv-time")).toContainText("State from");
  });

  test("an unavailable fabric is announced as an alert", async ({ page }) => {
    await serve(page, true);
    await page.goto("/remotes/lab/fabric");
    // Scoped to the fabric's message: the dev server has no backend and the app shell may raise
    // its own alert about that.
    const alert = page.locator(".fv-message[role=alert]");
    await expect(alert).toContainText("crab is not installed on this cluster");
    await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("each node state has its own glyph, so colour is not the only carrier", async ({ page }) => {
    await openFabric(page);
    const key = page.getByTestId("fabric-key-state");
    const entries = await key.locator(".fk-state").evaluateAll((els) =>
      els
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => ({
          name: (e.querySelector("span")?.textContent ?? "").trim().toLowerCase(),
          glyph: (e.querySelector("b")?.textContent ?? "").trim(),
        })),
    );
    const byName = new Map(entries.map((e) => [e.name, e.glyph]));
    for (const state of ["idle", "mixed", "allocated", "drained", "down"]) {
      expect(byName.has(state), `${state} is in the key`).toBe(true);
      expect(byName.get(state), `${state} has a glyph`).not.toBe("");
    }
    // No two states share a glyph.
    const glyphs = entries.map((e) => e.glyph);
    expect(new Set(glyphs).size, glyphs.join(" ")).toBe(glyphs.length);
    // And the selection's state mix uses the same glyphs beside the state names.
    await page.keyboard.press("/");
    await page.keyboard.type("node[0001-0010]");
    await page.keyboard.press("Enter");
    const chips = page
      .getByRole("list", { name: "State of the selected nodes" })
      .getByRole("listitem");
    await expect(chips.first()).toBeVisible();
    for (const text of await chips.allTextContents()) {
      expect(text, "a chip names its state in words").toMatch(/[a-z]{3,}/i);
    }
  });
});
