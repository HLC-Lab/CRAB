/** `lib/queueDelta.ts`: the whole queue kept up to date from answers with only the differences. */
import { describe, expect, it } from "vitest";
import type { QueueAnswer, QueueJob } from "@/api/types";
import { mergeQueue, takenAt } from "@/lib/queueDelta";

function job(id: string, over: Partial<QueueJob> = {}): QueueJob {
  return {
    id,
    user: "user1",
    name: `n${id}`,
    state: "RUNNING",
    slurm_state: "RUNNING",
    nodes: "node0001",
    node_count: 1,
    reason: "None",
    expected_nodes: "",
    partition: "p1",
    mine: false,
    crab: false,
    ...over,
  };
}

function answer(over: Partial<QueueAnswer>): QueueAnswer {
  return { schema: 2, skipped: 0, running: [], pending: [], ...over };
}

const FIRST = answer({
  rev: "a-1",
  generated_at: "2026-01-01T10:00:00Z",
  running: [job("1"), job("2")],
  pending: [job("3", { start: "2026-01-01T12:00:00+01:00" })],
});

function first() {
  return mergeQueue(null, null, structuredClone(FIRST))!;
}

describe("mergeQueue", () => {
  it("takes a whole answer as it is and remembers when each job was read", () => {
    const merged = first();
    expect(merged.changed).toBe(true);
    expect(merged.held.rev).toBe("a-1");
    expect(merged.held.running.get("1")!.at).toBe(takenAt(FIRST));
  });

  it("keeps the lists of an empty difference and moves the time on", () => {
    const held = first();
    const merged = mergeQueue(
      held.held,
      held.answer,
      answer({
        rev: "a-1",
        base: "a-1",
        generated_at: "2026-01-01T10:00:30Z",
        gone: { running: [], pending: [] },
      }),
    )!;
    expect(merged.changed).toBe(false);
    expect(merged.answer.running).toBe(held.answer.running);
    expect(merged.answer.generated_at).toBe("2026-01-01T10:00:30Z");
    expect(merged.held.running.get("1")!.at).toBe(takenAt(FIRST));
  });

  it("hands on the list no job of which differs, as it was", () => {
    const held = first();
    const merged = mergeQueue(
      held.held,
      held.answer,
      answer({ rev: "a-2", base: "a-1", running: [job("2", { node_count: 4 })] }),
    )!;
    expect(merged.changed).toBe(true);
    expect(merged.answer.running).not.toBe(held.answer.running);
    expect(merged.answer.pending).toBe(held.answer.pending);
  });

  it("adds, replaces and removes jobs, pending ones in the cluster's order", () => {
    const held = first();
    const merged = mergeQueue(
      held.held,
      held.answer,
      answer({
        rev: "a-2",
        base: "a-1",
        generated_at: "2026-01-01T10:00:30Z",
        counts: { running: 2, pending: 3, nodes_busy: 1 },
        running: [job("2", { node_count: 4 }), job("4")],
        pending: [job("10"), job("5", { start: "2026-01-01T11:00:00+01:00" })],
        gone: { running: ["1"], pending: [] },
      }),
    )!;
    expect(merged.answer.running!.map((j) => [j.id, j.node_count])).toEqual([
      ["2", 4],
      ["4", 1],
    ]);
    expect(merged.answer.pending!.map((j) => j.id)).toEqual(["5", "3", "10"]);
  });

  it("asks for the whole queue when the difference does not fit", () => {
    const held = first();
    expect(mergeQueue(held.held, held.answer, answer({ rev: "b-1", base: "b-0" }))).toBeNull();
    expect(mergeQueue(null, null, answer({ rev: "a-2", base: "a-1" }))).toBeNull();
    const short = answer({
      rev: "a-2",
      base: "a-1",
      counts: { running: 7, pending: 1, nodes_busy: 1 },
    });
    expect(mergeQueue(held.held, held.answer, short)).toBeNull();
  });
});
