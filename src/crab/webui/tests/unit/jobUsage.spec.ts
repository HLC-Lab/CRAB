/**
 * The usage of your own running jobs as the rail and the node view say it: CPU time per step, peak
 * memory, energy, and the peak as a share of the node's memory.
 */
import { describe, expect, it } from "vitest";
import type { QueueJob } from "@/api/types";
import { bytesText, cpuText, energyText, memoryShare, usageLine, usageView } from "@/lib/jobUsage";

function job(extra: Partial<QueueJob>): QueueJob {
  return {
    id: "1001",
    user: "me",
    name: "crab_x",
    state: "RUNNING",
    slurm_state: "RUNNING",
    nodes: "n1",
    node_count: 1,
    reason: "",
    expected_nodes: "",
    partition: "boost",
    mine: true,
    crab: true,
    ...extra,
  };
}

describe("formatting", () => {
  it.each([
    [42, "00:00:42"],
    [725, "00:12:05"],
    [3725, "01:02:05"],
    [93_784, "1-02:03:04"],
  ])("%d CPU seconds are %s", (s, text) => expect(cpuText(s)).toBe(text));

  it.each([
    [512, "512 B"],
    [536_870_912, "512 MiB"],
    [3.1 * 1024 ** 3, "3.1 GiB"],
    [120 * 1024 ** 3, "120 GiB"],
  ])("%d bytes are %s", (b, text) => expect(bytesText(b)).toBe(text));

  it.each([
    [420, "420 J"],
    [4200, "4.2 kJ"],
    [123_000, "123 kJ"],
    [4_500_000, "1.25 kWh"],
  ])("%d joules are %s", (j, text) => expect(energyText(j)).toBe(text));
});

describe("a job's usage", () => {
  const own = job({
    usage: {
      steps: [
        { step: "batch", ave_cpu_s: 725, max_rss_bytes: 3.1 * 1024 ** 3 },
        { step: "0", ave_cpu_s: 3725, max_rss_bytes: 1024 ** 3 },
        { step: "extern", ave_cpu_s: null, max_rss_bytes: null },
      ],
    },
    energy_j: 4200,
  });

  it("lists CPU time and memory per step, the peak and the energy", () => {
    const view = usageView(own)!;
    expect(view.steps).toEqual([
      { step: "batch", cpu: "00:12:05", rss: "3.1 GiB" },
      { step: "0", cpu: "01:02:05", rss: "1 GiB" },
    ]);
    expect(view.peak).toBe("3.1 GiB");
    expect(view.energy).toBe("4.2 kJ");
  });

  it("is one line for the rail", () => {
    expect(usageLine(usageView(own)!)).toBe("batch 00:12:05 · 0 01:02:05 · peak 3.1 GiB · 4.2 kJ");
  });

  it("is null for a job with no usage, and works with the energy alone", () => {
    expect(usageView(job({}))).toBeNull();
    const energyOnly = usageView(job({ energy_j: 900 }))!;
    expect(energyOnly.steps).toEqual([]);
    expect(usageLine(energyOnly)).toBe("900 J");
  });

  it("gives the peak as a share of the node's memory, never above 1", () => {
    const view = usageView(own)!;
    // 3.1 GiB of a 512 GiB node.
    expect(memoryShare(view, 512 * 1024 * 1024)).toBeCloseTo(3.1 / 512, 5);
    expect(memoryShare(view, 1024 * 1024)).toBe(1);
    expect(memoryShare(view, null)).toBeNull();
    expect(memoryShare(null, 1024)).toBeNull();
  });
});
