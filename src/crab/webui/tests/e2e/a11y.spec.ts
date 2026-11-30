/**
 * Accessibility basics on the Wrappers page, end to end against a real `crab web`: every input
 * and button has an accessible name, and toggle buttons expose their state. (The Remotes page
 * these checks also covered is unhooked on this line, ADR-048.)
 */
import { expect, test, type Page } from "@playwright/test";

/** The inputs that have no accessible name, as short descriptions. */
async function unnamedInputs(page: Page): Promise<string[]> {
  return page
    .locator("input:not([type=hidden])")
    .evaluateAll((els) =>
      (els as HTMLInputElement[])
        .filter(
          (e) =>
            !(
              (e.labels?.length ?? 0) > 0 ||
              e.getAttribute("aria-label") ||
              e.getAttribute("aria-labelledby")
            ),
        )
        .map((e) => `<input type=${e.type} placeholder="${e.placeholder}">`),
    );
}

/** The buttons that have no accessible name, as short descriptions. */
async function unnamedButtons(page: Page): Promise<string[]> {
  return page
    .locator("button")
    .evaluateAll((els) =>
      els
        .filter(
          (e) =>
            !(
              (e.textContent ?? "").trim() ||
              e.getAttribute("aria-label") ||
              e.getAttribute("aria-labelledby")
            ),
        )
        .map((e) => `<button class="${e.className}" title="${e.getAttribute("title") ?? ""}">`),
    );
}

test.describe("accessibility basics", () => {
  test("every input has an accessible name", async ({ page }) => {
    await page.goto("/wrappers");
    await expect(page.getByRole("heading", { name: "Wrappers", level: 1 })).toBeVisible();
    expect(await unnamedInputs(page), "wrappers, status").toEqual([]);
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(page.getByRole("button", { name: "path_app.py" })).toBeVisible();
    expect(await unnamedInputs(page), "wrappers, library").toEqual([]);
  });

  test("every button has an accessible name", async ({ page }) => {
    await page.goto("/wrappers");
    await expect(page.getByRole("heading", { name: "Wrappers", level: 1 })).toBeVisible();
    expect(await unnamedButtons(page), "wrappers, status").toEqual([]);
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(page.getByRole("button", { name: "path_app.py" })).toBeVisible();
    expect(await unnamedButtons(page), "wrappers, library").toEqual([]);

    // A symbol alone is not a name: these buttons are named in words.
    await expect(page.getByRole("button", { name: "Dark mode" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Re-check backend" })).toBeVisible();
  });

  test("toggle buttons expose their state", async ({ page }) => {
    await page.goto("/wrappers?tab=library");
    await expect(page.getByRole("button", { name: "path_app.py" })).toBeVisible();

    // The theme toggle keeps one name and flips its state.
    const theme = page.getByRole("button", { name: "Dark mode" });
    const before = await theme.getAttribute("aria-pressed");
    expect(["true", "false"]).toContain(before);
    await theme.click();
    await expect(theme).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true");
    await theme.click();
    await expect(theme).toHaveAttribute("aria-pressed", before as string);

    // Disclosure buttons (New wrapper, tree folders): aria-expanded flips on click.
    const disclosures = page.locator("button[aria-expanded]");
    expect(await disclosures.count()).toBeGreaterThan(0);
    for (let i = 0; i < (await disclosures.count()); i++) {
      const button = disclosures.nth(i);
      const was = await button.getAttribute("aria-expanded");
      expect(["true", "false"]).toContain(was);
      await button.click();
      await expect(button).toHaveAttribute("aria-expanded", was === "true" ? "false" : "true");
    }
  });
});
