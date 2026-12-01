/**
 * copyText is the one place that talks to the clipboard for the copy icons: it must never
 * throw, so a blocked clipboard becomes `false` and the caller falls back to selecting the text.
 */
import { describe, expect, it, vi } from "vitest";

import { copyText, isCopyableCommand } from "@/lib/clipboard";

describe("copyText", () => {
  it("resolves true and writes exactly the text when writeText succeeds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    await expect(copyText("sbatchman sync", { writeText })).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("sbatchman sync");
  });

  it("resolves false when writeText rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    await expect(copyText("x", { writeText })).resolves.toBe(false);
  });

  it("resolves false when writeText throws synchronously", async () => {
    const writeText = vi.fn(() => {
      throw new Error("blocked");
    });
    await expect(copyText("x", { writeText })).resolves.toBe(false);
  });

  it("resolves false when there is no clipboard", async () => {
    await expect(copyText("x", undefined)).resolves.toBe(false);
  });
});

describe("isCopyableCommand", () => {
  it("is true for a plain command", () => {
    expect(isCopyableCommand("sbatchman sync")).toBe(true);
  });

  it("is true for a compound command that ends in a flag", () => {
    expect(isCopyableCommand("cd x && sbatchman launch -f a.yaml --dry-run")).toBe(true);
  });

  it("is false for a lone flag mentioned in prose", () => {
    expect(isCopyableCommand("--dry-run")).toBe(false);
  });
});
