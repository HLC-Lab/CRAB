/** `lib/jobList.ts`: folded arrays, waiting reasons, GPU shares and run times between polls. */
import { describe, expect, it } from "vitest";
import type { QueueJob } from "@/api/types";
import {
  durationText,
  elapsedAt,
  foldRows,
  gpusPerNode,
  leftAt,
  reasonWords,
  seconds,
  shownId,
  waitingFor,
} from "@/lib/jobList";
import type { PendingJob } from "@/lib/jobOverlay";

function row(id: string, over: Partial<QueueJob> = {}): PendingJob {
  const job = { id, user: "user1", reason: "Priority", ...over } as QueueJob;
  return { job, expected: new Int32Array(), ranges: [] };
}

describe("foldRows", () => {
  const rows = [row("7_1"), row("8"), row("7_2"), row("9+0"), row("9+1"), row("10_[0-99]")];

  it("puts an array's rows together where its first one is", () => {
    expect(foldRows(rows, new Set()).map((r) => r.key)).toEqual([
      "array 7",
      "8",
      "array 9",
      "10_[0-99]",
    ]);
  });

  it("shows an open array's rows under it", () => {
    const open = foldRows(rows, new Set(["7"]));
    expect(open.map((r) => [r.key, r.kind === "job" && r.part])).toEqual([
      ["array 7", false],
      ["7_1", true],
      ["7_2", true],
      ["8", false],
      ["array 9", false],
      ["10_[0-99]", false],
    ]);
  });
});

describe("the words of the rail", () => {
  it("shows a waiting array's row by its base id and task count", () => {
    expect(shownId({ id: "10_[0-99%4]", tasks: 100 } as QueueJob)).toBe("10");
    expect(shownId({ id: "10_3" } as QueueJob)).toBe("10_3");
  });

  it("sums up why jobs wait, most common first", () => {
    const rows = [
      row("1"),
      row("2"),
      row("3", { reason: "Dependency" }),
      row("4", { reason: "job requeued in held state" }),
      row("5", { reason: "SomethingNew" }),
    ];
    expect(waitingFor(rows).map((w) => [w.words, w.jobs])).toEqual([
      ["wait on priority", 2],
      ["held after a failed start", 1],
      ["SomethingNew", 1],
      ["wait on another job", 1],
    ]);
    expect(reasonWords("QOSMaxNodePerUserLimit")).toBe("over a per-user limit");
  });

  it("reads the GPUs a job takes on a node", () => {
    expect(gpusPerNode("gres/gpu:4")).toBe(4);
    expect(gpusPerNode("gres:gpu:a100:2(IDX:0-1)")).toBe(2);
    expect(gpusPerNode("gres/gpu=1")).toBe(1);
    expect(gpusPerNode(null)).toBeNull();
  });

  it("lets run time go on from the poll that read it", () => {
    expect(seconds("1-02:03:04")).toBe(93784);
    expect(durationText(93784)).toBe("1-02:03:04");
    expect(durationText(59)).toBe("0:59");
    const job = { elapsed: "59:50", left: "1:00:00", at: 1000 } as QueueJob & { at: number };
    expect(elapsedAt(job, 31_000)).toBe("1:00:20");
    expect(leftAt(job, 31_000)).toBe("59:30");
    expect(elapsedAt({ elapsed: "INVALID" } as QueueJob, 0)).toBe("INVALID");
  });
});
