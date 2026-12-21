/**
 * "Where would it land?": the form, its query, the start time in the cluster's own clock, and the
 * nodes of an answer as map marks (on `cells23`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, ForecastAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import {
  defaultForm,
  forecastMarks,
  forecastNodes,
  forecastResult,
  formQuery,
  inText,
  startText,
} from "@/lib/fabricForecast";

const url = new URL("./../fixtures/fabric/cells23.json", import.meta.url);
const fabric = JSON.parse(readFileSync(fileURLToPath(url), "utf8")).fabric as Fabric;
const index = buildFabricIndex(fabric);

describe("the form", () => {
  it("starts at one node, ten minutes and every GPU of the biggest profile", () => {
    const form = defaultForm(index);
    const most = Math.max(...index.profiles.map((p) => p.gpus ?? 0));
    expect(form.nodes).toBe("1");
    expect(form.time).toBe("10");
    expect(form.gpus).toBe(most > 0 ? String(most) : "");
  });

  it("has no GPU count when the machine's profiles are not known", () => {
    expect(defaultForm(null)).toEqual({ nodes: "1", gpus: "", time: "10" });
  });

  it("becomes a query", () => {
    expect(formQuery({ nodes: "4", gpus: "2", time: "1:30:00" })).toEqual({
      nodes: 4,
      gpus_per_node: 2,
      time: "1:30:00",
    });
    expect(formQuery({ nodes: " 2 ", gpus: "", time: "" })).toEqual({ nodes: 2 });
  });

  it("refuses what Slurm would not take, in a line", () => {
    expect(formQuery({ nodes: "0", gpus: "", time: "10" })).toEqual({
      error: "Nodes: a whole number, 1 or more.",
    });
    expect(formQuery({ nodes: "two", gpus: "", time: "10" })).toHaveProperty("error");
    expect(formQuery({ nodes: "1", gpus: "x", time: "10" })).toEqual({
      error: "GPUs per node: a whole number, or empty.",
    });
  });
});

describe("the start time", () => {
  // Wednesday 2026-12-23 16:16 in a zone two hours east of UTC, two days and seven hours on.
  const start = "2026-12-23T16:16:00+02:00";
  const now = "2026-12-21T07:16:00Z";

  it("says the wait, then the weekday and the clock of the cluster", () => {
    expect(startText(start, now)).toBe("in 2 d 7 h · Wed 16:16");
  });

  it("keeps the cluster's clock whatever the zone of the viewer", () => {
    // The same instant in UTC would read 14:16; the offset in the text decides.
    expect(startText("2026-12-23T16:16:00+02:00", now)).toContain("Wed 16:16");
    expect(startText("2026-12-23T14:16:00Z", now)).toContain("Wed 14:16");
    expect(startText("2026-12-23T05:16:00-09:00", now)).toContain("Wed 05:16");
  });

  it("counts hours and minutes under a day, minutes under an hour, and now", () => {
    expect(inText(3 * 3600_000 + 20 * 60_000)).toBe("in 3 h 20 min");
    expect(inText(3 * 3600_000)).toBe("in 3 h");
    expect(inText(12 * 60_000)).toBe("in 12 min");
    expect(inText(5 * 86_400_000)).toBe("in 5 d");
    expect(inText(10_000)).toBe("now");
    expect(inText(-5000)).toBe("now");
  });

  it("is empty for a missing or unreadable start", () => {
    expect(startText(null, now)).toBe("");
    expect(startText("soon", now)).toBe("");
  });
});

describe("the nodes of an answer", () => {
  const picked = [index.hosts[0], index.hosts[1], index.hosts[40]];
  const answer: ForecastAnswer = {
    schema: 2,
    start: "2026-12-23T16:16:00+02:00",
    taken_at: "2026-12-21T07:16:00Z",
    nodes: [...picked, "elsewhere9"],
    partition: "boost",
  };

  it("are the indices on this fabric, and the hosts it does not know are dropped", () => {
    expect(forecastNodes(index, answer)).toEqual([0, 1, 40]);
    expect(forecastNodes(index, null)).toEqual([]);
  });

  it("flag the nodes and their leaves", () => {
    const marks = forecastMarks(index, [0, 1, 40]);
    expect([...marks.nodes].reduce((a, b) => a + b, 0)).toBe(3);
    expect(marks.nodes[0]).toBe(1);
    expect(marks.nodes[2]).toBe(0);
    expect(marks.leaves[index.leafOf[0]]).toBe(1);
    expect(marks.leaves[index.leafOf[40]]).toBe(1);
    expect([...marks.leaves].reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3);
  });
});

describe("the result line", () => {
  it("says when, and where it lands", () => {
    const answer: ForecastAnswer = {
      schema: 2,
      start: "2026-12-23T16:16:00+02:00",
      taken_at: "2026-12-21T07:16:00Z",
      nodes: ["a1", "a2", "a3", "a4"],
      partition: "boost",
    };
    expect(forecastResult(answer, 4, "x")).toEqual({
      kind: "start",
      text: "in 2 d 7 h · Wed 16:16",
      detail: "boost · 4 nodes",
    });
    expect(forecastResult(answer, 3, "x").detail).toBe("boost · 4 nodes · 1 not on this map");
  });

  it("gives Slurm's refusal word for word", () => {
    const refused = "Requested node configuration is not available";
    const answer: ForecastAnswer = { schema: 2, refused, nodes: [] };
    expect(forecastResult(answer, 0, "x")).toEqual({ kind: "refused", text: refused, detail: "" });
  });

  it("has a plain line for a cluster that cannot estimate, and for no start", () => {
    const local: ForecastAnswer = { schema: 2, available: false, note: "A local preset." };
    expect(forecastResult(local, 0, "x").text).toBe("A local preset.");
    expect(forecastResult({ schema: 2, nodes: [] }, 0, "x").kind).toBe("none");
  });
});
