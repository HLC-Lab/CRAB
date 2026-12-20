import { describe, expect, it } from "vitest";
import { countOf } from "@/lib/plural";

describe("countOf", () => {
  it("says one in the singular and the rest in the plural", () => {
    expect(countOf(1, "node")).toBe("1 node");
    expect(countOf(0, "node")).toBe("0 nodes");
    expect(countOf(2, "node")).toBe("2 nodes");
  });

  it("groups thousands the way the map does", () => {
    expect(countOf(7612, "node")).toBe("7,612 nodes");
    expect(countOf(1000, "node")).toBe("1,000 nodes");
  });

  it("takes an irregular plural", () => {
    expect(countOf(1, "leaf", "leaves")).toBe("1 leaf");
    expect(countOf(161, "leaf", "leaves")).toBe("161 leaves");
  });
});

describe("countOf with a string count", () => {
  it("reads a numeric string as a number", () => {
    expect(countOf("1", "node")).toBe("1 node");
    expect(countOf("4", "node")).toBe("4 nodes");
  });
  it("keeps text that is not a number as given", () => {
    expect(countOf("2-4", "node")).toBe("2-4 nodes");
  });
});
