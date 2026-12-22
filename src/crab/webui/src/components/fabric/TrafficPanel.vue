<script setup lang="ts">
// The side panel of the Traffic mode: which source the cables show (measured, estimated or none),
// a picker when both exist, what thickness means, why a source is missing, the payload's notes and
// a small summary per kind of cable. It draws nothing itself: the page builds the numbers
// (`lib/trafficEstimate.ts`, `lib/trafficMeasured.ts`) and the map draws the cables.
import { computed } from "vue";
import { percent, type TierSummary, type TrafficEstimate } from "@/lib/trafficEstimate";
import type { MeasuredTraffic, TrafficSource } from "@/lib/trafficMeasured";

const props = defineProps<{
  source: TrafficSource;
  /** Both a measurement and an estimate exist: the user may choose. */
  both: boolean;
  estimate: TrafficEstimate | null;
  measured: MeasuredTraffic | null;
  /** A measurement is running (it can take a minute). */
  loading: boolean;
  /** The last measurement failed with this message. */
  error: string | null;
}>();
const emit = defineEmits<{ pick: [source: TrafficSource] }>();

const TAG: Record<TrafficSource, string> = {
  measured: "Measured",
  estimated: "Estimated",
  none: "No traffic data",
};

const WORDS: Record<TrafficSource, string> = {
  measured:
    "Counters read on the nodes of your running jobs, and the link loads an administrator publishes.",
  estimated:
    "Worked out from the running jobs: a job that spans leaves or groups loads the cables between them. Relative to the busiest cable, not Gb/s.",
  none: "Nothing is measured and nothing can be estimated, so no cable carries a number.",
};

/** Plain reasons a source is not drawn, one line each. */
const reasons = computed<string[]>(() => {
  const out: string[] = [];
  const m = props.measured;
  const e = props.estimate;
  if (props.source !== "measured" && m !== null && !m.available && m.reason) {
    out.push(`Measured: ${m.reason}`);
  }
  if (props.source !== "estimated" && e !== null && !e.available && e.note) {
    out.push(`Estimated: ${e.note}`);
  }
  return out;
});

const remarks = computed<string[]>(() => {
  const out: string[] = [];
  const e = props.estimate;
  if (props.source === "estimated" && e?.available && e.note) out.push(e.note);
  const m = props.measured;
  if (props.source === "measured" && m !== null) {
    out.push(...m.notes);
    if (m.failed > 0) {
      out.push(`${m.failed} ${m.failed === 1 ? "node" : "nodes"} gave no counters.`);
    }
    if (m.skippedJobs > 0) {
      out.push(
        `${m.skippedJobs} running ${m.skippedJobs === 1 ? "job was" : "jobs were"} not sampled.`,
      );
    }
    if (m.linksStale) out.push("The administrator's link file is out of date.");
    if (m.unmatched.length > 0) {
      const shown = m.unmatched.slice(0, 4).join(", ");
      const more = m.unmatched.length > 4 ? ` and ${m.unmatched.length - 4} more` : "";
      out.push(`Links this map has no cable for: ${shown}${more}.`);
    }
  }
  return out;
});

/** What was measured, in one line. */
const measuredLine = computed(() => {
  const m = props.measured;
  if (props.source !== "measured" || m === null) return "";
  const parts: string[] = [];
  if (m.nodes > 0) {
    parts.push(
      `${m.nodes} ${m.nodes === 1 ? "node" : "nodes"}, busiest NIC ${m.peakGbps.toFixed(1)} Gb/s`,
    );
  }
  if (m.matched > 0) parts.push(`${m.matched} switch ${m.matched === 1 ? "link" : "links"}`);
  return parts.join(" · ");
});

const tiers = computed<TierSummary[]>(() => {
  if (props.source === "measured") return props.measured?.tiers ?? [];
  if (props.source === "estimated") return props.estimate?.tiers ?? [];
  return [];
});

const caption = computed(() =>
  props.source === "measured"
    ? "Per kind of cable, busiest as share of link rate"
    : "Per kind of cable, busiest as share of the top cable",
);
</script>

<template>
  <section class="traffic-panel" data-testid="traffic-panel" aria-label="Traffic">
    <h2 class="tp-tag" data-testid="traffic-source">
      {{ TAG[source] }}
      <span v-if="loading" class="tp-busy" role="status">measuring…</span>
    </h2>
    <p class="tp-words">{{ WORDS[source] }}</p>

    <div v-if="both" class="tp-pick" role="group" aria-label="Source of the numbers">
      <button
        v-for="s in ['measured', 'estimated'] as const"
        :key="s"
        type="button"
        :aria-pressed="source === s"
        :data-testid="`traffic-pick-${s}`"
        @click="emit('pick', s)"
      >
        {{ s }}
      </button>
    </div>

    <p v-if="measuredLine" class="tp-line">{{ measuredLine }}</p>

    <p v-if="error" class="tp-error" role="alert">
      The last measurement failed: {{ error }} The map keeps the last answer.
    </p>

    <ul v-if="reasons.length" class="tp-list" data-testid="traffic-reasons">
      <li v-for="line in reasons" :key="line">{{ line }}</li>
    </ul>

    <table v-if="tiers.length" class="tp-tiers" data-testid="traffic-tiers">
      <caption>
        {{
          caption
        }}
      </caption>
      <thead>
        <tr>
          <th scope="col">cable</th>
          <th scope="col" class="num">loaded</th>
          <th scope="col" class="num">busiest</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in tiers" :key="t.key">
          <th scope="row">{{ t.label }}</th>
          <td class="num">{{ t.loaded }} of {{ t.cables }}</td>
          <td class="num">{{ percent(t.peak) }} %</td>
        </tr>
      </tbody>
    </table>

    <ul v-if="remarks.length" class="tp-list" data-testid="traffic-notes">
      <li v-for="line in remarks" :key="line">{{ line }}</li>
    </ul>
  </section>
</template>

<style scoped>
.traffic-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px;
  font-size: var(--fs-small);
  color: var(--text2);
}
.tp-tag {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin: 0;
  font-size: var(--fs-body);
  font-weight: 600;
  color: var(--text);
}
.tp-busy {
  font-size: var(--fs-small);
  font-weight: 400;
  color: var(--text3);
}
.tp-words,
.tp-line {
  margin: 0;
  line-height: 1.5;
}
.tp-line {
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}
.tp-pick {
  display: flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  background: var(--bg1);
  border-radius: 6px;
}
.tp-pick button {
  padding: 3px 12px;
  font-size: var(--fs-small);
  color: var(--text2);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.tp-pick button[aria-pressed="true"] {
  color: var(--text);
  background: var(--bg3);
}
.tp-pick button:focus-visible {
  outline: 2px solid var(--fab-select);
  outline-offset: -2px;
}
.tp-error {
  margin: 0;
  padding: 6px 8px;
  color: var(--text);
  border: 1px solid var(--warn);
  border-radius: 4px;
}
.tp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
  line-height: 1.45;
}
.tp-tiers {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
.tp-tiers caption {
  padding-bottom: 4px;
  text-align: left;
  font-weight: 600;
  color: var(--text2);
}
.tp-tiers th,
.tp-tiers td {
  height: 28px;
  padding: 0 0 0 8px;
  white-space: nowrap;
  text-align: left;
  font-weight: 400;
  border-bottom: 1px solid var(--border);
}
.tp-tiers th:first-child {
  padding-left: 0;
}
.tp-tiers .num {
  text-align: right;
}
.tp-tiers thead th {
  color: var(--text3);
}
.tp-tiers tbody th {
  color: var(--text);
}
</style>
