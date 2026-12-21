// The live usage of your own running jobs: CPU time per step, the peak memory and the energy, as the
// rail and the node view say them. The numbers come from `sstat` and `sacct` through
// `/api/remotes/{name}/queue?usage=true`; a site that denies either leaves it out. Pure: no Vue.

import type { QueueJob } from "@/api/types";

/** CPU seconds as Slurm writes a time: `00:12:05`, or `1-02:03:04` from a day on. */
export function cpuText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const clock = [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
  return d > 0 ? `${d}-${clock}` : clock;
}

function one(n: number): string {
  return String(Math.round(n * 10) / 10);
}

/** Bytes in binary units: "512 MiB", "3.1 GiB". */
export function bytesText(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = Math.max(0, bytes);
  let u = 0;
  while (value >= 1024 && u < units.length - 1) {
    value /= 1024;
    u += 1;
  }
  return `${value >= 100 || u === 0 ? Math.round(value) : one(value)} ${units[u]}`;
}

/** Joules as "420 J", "4.2 kJ", "12 kJ", and from a kilowatt hour on "1.25 kWh". */
export function energyText(joules: number): string {
  if (joules < 1000) return `${Math.round(joules)} J`;
  if (joules < 3.6e6) {
    const kj = joules / 1000;
    return `${kj >= 100 ? Math.round(kj) : one(kj)} kJ`;
  }
  return `${Math.round((joules / 3.6e6) * 100) / 100} kWh`;
}

export interface UsageStep {
  step: string;
  /** "00:12:05", or "" when `sstat` printed none. */
  cpu: string;
  rss: string;
}

export interface UsageView {
  steps: UsageStep[];
  /** The biggest resident memory of any step, in bytes, or null. */
  peakBytes: number | null;
  /** "3.1 GiB", or "". */
  peak: string;
  /** "4.2 kJ", or "". */
  energy: string;
}

/**
 * What a job's usage says, or null when the answer carries none (not your job, not asked for, or
 * the site denied it). A step with neither number (the `extern` step) is left out.
 */
export function usageView(job: QueueJob): UsageView | null {
  const steps: UsageStep[] = [];
  let peakBytes: number | null = null;
  for (const s of job.usage?.steps ?? []) {
    if (s.ave_cpu_s == null && s.max_rss_bytes == null) continue;
    steps.push({
      step: s.step,
      cpu: s.ave_cpu_s != null ? cpuText(s.ave_cpu_s) : "",
      rss: s.max_rss_bytes != null ? bytesText(s.max_rss_bytes) : "",
    });
    if (s.max_rss_bytes != null) peakBytes = Math.max(peakBytes ?? 0, s.max_rss_bytes);
  }
  const energy = job.energy_j != null ? energyText(job.energy_j) : "";
  if (steps.length === 0 && energy === "") return null;
  return {
    steps,
    peakBytes,
    peak: peakBytes !== null ? bytesText(peakBytes) : "",
    energy,
  };
}

/** The rail's second line for a job: "batch 00:12:05 · peak 3.1 GiB · 4.2 kJ". */
export function usageLine(view: UsageView): string {
  const bits = view.steps.filter((s) => s.cpu !== "").map((s) => `${s.step} ${s.cpu}`);
  if (view.peak !== "") bits.push(`peak ${view.peak}`);
  if (view.energy !== "") bits.push(view.energy);
  return bits.join(" · ");
}

/** The peak memory as a share of the node's memory (kB, as the node view has it), 0 to 1, or null. */
export function memoryShare(view: UsageView | null, nodeKb: number | null): number | null {
  if (view === null || view.peakBytes === null || nodeKb === null || nodeKb <= 0) return null;
  return Math.min(1, view.peakBytes / (nodeKb * 1024));
}
