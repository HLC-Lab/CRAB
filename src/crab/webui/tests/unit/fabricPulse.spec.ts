/**
 * The machine pulse strip: the line in the header, the partitions' totals in its tooltip, and the
 * reason a site gives when it shows no counters.
 */
import { describe, expect, it } from "vitest";
import type { PulseAnswer } from "@/api/types";
import { cycleText, pulseLine, pulseReason, pulseTitle } from "@/lib/fabricPulse";

const ANSWER: PulseAnswer = {
  schema: 2,
  pulse_version: 1,
  taken_at: "2026-12-21T09:00:00Z",
  pulse: {
    running: 2852,
    pending: 4819,
    since: "2026-12-20T00:00:00+01:00",
    schedule: { last_cycle_us: 41_000, mean_cycle_us: 52_000 },
    backfill: { last_cycle_us: 25_300_000, mean_cycle_us: 22_000_000 },
  },
  partitions: [
    { name: "acc", state: "UP", nodes: 1120, cpus: 71680, gpus: 4480, max_time: "2-00:00:00" },
    { name: "gpp", state: "UP", nodes: 704, cpus: 79000, gpus: 0, max_time: "1-00:00:00" },
    { name: "maint", state: "DOWN", nodes: 4 },
  ],
  reasons: {},
};

describe("the strip's line", () => {
  it("says running, waiting and the backfill cycle for the whole machine", () => {
    expect(pulseLine(ANSWER)).toBe("2,852 running · 4,819 waiting · cycle 25 s");
  });

  it("takes the main scheduler's cycle when there is no backfill one", () => {
    const pulse = { ...ANSWER.pulse!, backfill: null };
    expect(pulseLine({ ...ANSWER, pulse })).toBe("2,852 running · 4,819 waiting · cycle 41 ms");
  });

  it("leaves the cycle out when sdiag printed none", () => {
    const pulse = { running: 3, pending: 0 };
    expect(pulseLine({ ...ANSWER, pulse })).toBe("3 running · 0 waiting");
  });

  it("is empty when the pulse is null, or has no counter", () => {
    expect(pulseLine(null)).toBe("");
    expect(pulseLine({ ...ANSWER, pulse: null })).toBe("");
    expect(pulseLine({ ...ANSWER, pulse: { since: "2026-12-20T00:00:00Z" } })).toBe("");
  });
});

describe("cycle times", () => {
  it.each([
    [850, "850 µs"],
    [42_000, "42 ms"],
    [2_540_000, "2.5 s"],
    [25_300_000, "25 s"],
    [300_000_000, "5 min"],
  ])("%d µs is %s", (us, text) => {
    expect(cycleText(us)).toBe(text);
  });
});

describe("the tooltip", () => {
  it("lists each partition's totals, then since when the counters run", () => {
    const lines = pulseTitle(ANSWER).split("\n");
    expect(lines[0]).toBe("acc: 1,120 nodes · 71,680 CPUs · 4,480 GPUs · max 2-00:00:00");
    // A partition with no GPUs does not say "0 GPUs".
    expect(lines[1]).toBe("gpp: 704 nodes · 79,000 CPUs · max 1-00:00:00");
    // A partition that is not up says so.
    expect(lines[2]).toBe("maint: 4 nodes · down");
    expect(lines[3]).toBe("counters since 2026-12-20 00:00");
  });

  it("is empty without partitions", () => {
    expect(pulseTitle({ ...ANSWER, partitions: null })).toBe("");
    expect(pulseTitle(null)).toBe("");
  });
});

describe("the reason", () => {
  it("is the pulse part's own reason when there is no pulse", () => {
    const answer = { ...ANSWER, pulse: null, reasons: { pulse: "sdiag is not allowed here" } };
    expect(pulseReason(answer)).toBe("sdiag is not allowed here");
  });

  it("is the note of an answer that says the machine has no scheduler", () => {
    const answer = { ...ANSWER, pulse: null, available: false, note: "A local preset." };
    expect(pulseReason(answer)).toBe("A local preset.");
  });

  it("is null when there is a pulse", () => {
    expect(pulseReason(ANSWER)).toBeNull();
    expect(pulseReason(null)).toBeNull();
  });
});
