/** layoutSummary node counts and the {var} placeholder handling in layout numerics. */
import { describe, expect, it } from "vitest";

import { emptyApp, fromLayout, layoutSummary, toLayout } from "@/lib/config";

describe("layoutSummary badge math", () => {
  function app(path: string, on: string[] = []) {
    const a = emptyApp();
    a.path = path;
    a.on = on;
    return a;
  }

  it("groups 50/50 on 8 nodes give 4 each", () => {
    const layout = fromLayout({
      groups: { victim: { share: 50 }, aggressor: { share: 50 } },
    });
    const sum = layoutSummary([app("a.py", ["victim"]), app("b.py", ["aggressor"])], layout, "8");
    expect(sum[0].group).toBe("victim");
    expect(sum.map((s) => s.nodes)).toEqual([4, 4]);
  });

  it("node counts are used as given", () => {
    const layout = fromLayout({
      groups: { victim: { nodes: 3 }, aggressor: { nodes: 5 } },
    });
    const sum = layoutSummary([app("a.py", ["victim"]), app("b.py", ["aggressor"])], layout, "8");
    expect(sum.map((s) => s.nodes)).toEqual([3, 5]);
  });

  it("an app with no on covers every group", () => {
    const layout = fromLayout({
      groups: { victim: { nodes: 3 }, aggressor: { nodes: 5 } },
    });
    const sum = layoutSummary([app("a.py")], layout, "8");
    expect(sum[0].nodes).toBe(8);
    // Loose null check on purpose: the summary leaves the group unset.
    expect(sum[0].group ?? null).toBeNull();
  });

  it("no layout gives no counts and no group", () => {
    const sum = layoutSummary([app("a.py")], fromLayout(undefined), "8");
    // Loose null check on purpose: the summary leaves these fields unset.
    expect(sum[0].nodes ?? null).toBeNull();
    expect(sum[0].group ?? null).toBeNull();
  });
});

describe("layout placeholders", () => {
  it("keeps {var} tokens next to numbers, in order", () => {
    const l = fromLayout({ groups: { g1: { share: "{left}" }, g2: { share: 50 } } });
    expect(toLayout(l)).toEqual({ groups: { g1: { share: "{left}" }, g2: { share: 50 } } });
  });
  it("a non-token, non-number value is still not emitted as a string", () => {
    const l = fromLayout({ groups: { g1: { nodes: 1 } }, order: "interleaved" });
    l.stride = "abc";
    expect(typeof toLayout(l)?.stride).not.toBe("string");
  });
});
