// The machine pulse strip: the whole machine's running and waiting jobs and the scheduler's cycle
// time in one line, and the partitions' totals for its tooltip. The answer comes from `sdiag` and
// `scontrol show partition` (`/api/remotes/{name}/pulse`); either part may be null with a reason.
// Pure: no Vue, no fetch.

import type { PulseAnswer, PulseCycle } from "@/api/types";

const count = (n: number) => n.toLocaleString("en-US");

/** A cycle time given in microseconds: "850 µs", "42 ms", "2.5 s", "25 s", "3 min". */
export function cycleText(us: number): string {
  if (us < 1000) return `${Math.round(us)} µs`;
  const ms = us / 1000;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 10) return `${Math.round(s * 10) / 10} s`;
  if (s < 120) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}

/** The backfill cycle's time (the last, else the mean), or null when `sdiag` printed none. */
function cycleOf(cycle: PulseCycle | null | undefined): number | null {
  if (cycle == null) return null;
  return cycle.last_cycle_us ?? cycle.mean_cycle_us ?? null;
}

/**
 * The strip's line: "2,852 running · 4,819 waiting · cycle 25 s". Empty when there is no pulse
 * (the answer has none, or it printed neither counter), so the header shows nothing.
 */
export function pulseLine(answer: PulseAnswer | null): string {
  const pulse = answer?.pulse;
  if (pulse == null) return "";
  const bits: string[] = [];
  if (pulse.running != null) bits.push(`${count(pulse.running)} running`);
  if (pulse.pending != null) bits.push(`${count(pulse.pending)} waiting`);
  if (bits.length === 0) return "";
  const cycle = cycleOf(pulse.backfill) ?? cycleOf(pulse.schedule);
  if (cycle !== null) bits.push(`cycle ${cycleText(cycle)}`);
  return bits.join(" · ");
}

/** The tooltip: one line per partition with its totals, then what counts since when. */
export function pulseTitle(answer: PulseAnswer | null): string {
  if (answer === null) return "";
  const lines: string[] = [];
  for (const p of answer.partitions ?? []) {
    const bits: string[] = [];
    if (p.nodes != null) bits.push(`${count(p.nodes)} nodes`);
    if (p.cpus != null) bits.push(`${count(p.cpus)} CPUs`);
    if (p.gpus != null && p.gpus > 0) bits.push(`${count(p.gpus)} GPUs`);
    if (p.max_time) bits.push(`max ${p.max_time}`);
    if (p.state && p.state.toUpperCase() !== "UP") bits.push(p.state.toLowerCase());
    lines.push(bits.length > 0 ? `${p.name}: ${bits.join(" · ")}` : p.name);
  }
  const since = answer.pulse?.since;
  if (lines.length > 0 && since)
    lines.push(`counters since ${since.replace("T", " ").slice(0, 16)}`);
  return lines.join("\n");
}

/** Why there is no strip, or null: the pulse part's own reason, else the answer's note. */
export function pulseReason(answer: PulseAnswer | null): string | null {
  if (answer === null || answer.pulse != null) return null;
  return answer.reasons?.pulse ?? answer.note ?? null;
}
