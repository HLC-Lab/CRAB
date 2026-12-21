<script setup lang="ts">
// The inside of one node: NICs on top with the leaf each port plugs into, PCIe switches, GPUs with
// their NVLinks, and the CPU sockets with their NUMA domains, cores and memory. Self-contained:
// it loads its own data through the node detail store and draws it from the pure model in
// `lib/nodeLayout`. What the payload does not know is said as missing, with its reason, and is
// not drawn as if known; every part names its source (slurm, preset, probe-live, probe-cache...).
import { computed, onBeforeUnmount, onMounted, onUpdated, ref, watch } from "vue";
import type { FabricIndex } from "@/lib/fabricIndex";
import { STATE_ORDER } from "@/lib/fabricIndex";
import { groupTitle } from "@/lib/fabricNames";
import {
  buildNodeModel,
  diskLabel,
  CHAR_PX,
  fitText,
  formatKb,
  formatRate,
  layerName,
  formatMib,
  gpuDetailLine,
  nicRateLine,
  nicStatusLine,
  layoutNode,
  matrixView,
  relatedParts,
  type DomainPart,
  type GpuPart,
  type NicPart,
  type NodeJobInfo,
  type Related,
} from "@/lib/nodeLayout";
import { memoryShare, usageLine, type UsageView } from "@/lib/jobUsage";
import { useNodeDetailStore } from "@/stores/nodeDetail";
import NodeMatrix from "./NodeMatrix.vue";

const props = defineProps<{
  /** The remote (cluster) the node belongs to. */
  remote: string;
  /** The node's host name. */
  host: string;
  /** The remote's fabric index, to name the leaf switch of each NIC port. */
  index?: FabricIndex | null;
  /** The fabric's layout hint, for the leaf's display name (a dragonfly's cells are groups). */
  hint?: string | null;
  /** The node's job as the caller knows it (the queue has the time left); else the payload's. */
  job?: NodeJobInfo | null;
  /** The live usage of your job on this node (CPU per step, peak memory, energy), when the queue has it. */
  usage?: UsageView | null;
  /** Start with the matrix table showing. */
  initialMatrix?: boolean;
  /** Start with this part hovered (`gpu0`, `nic1`, `numa0`). */
  initialHover?: string | null;
  /**
   * The node level of the map: the interior fills the map's area under its leaf switch, drawn as a
   * bar on top with one cable per NIC port, and the parts are also listed as text for screen readers.
   */
  inMap?: boolean;
  /**
   * The leaf's facts for the bar ("16 nodes · 4 × 200 Gb/s each · 32 × 400 Gb/s up"), or a list of
   * them longest first: the bar says the longest that fits. Empty when none.
   */
  leafFacts?: string | string[];
  /** How many nodes use each NIC card (the preset's `node_links.shared_by`); said on the card and its cable. */
  sharedBy?: number | null;
}>();

const emit = defineEmits<{ close: [] }>();

const store = useNodeDetailStore();
const entry = computed(() => store.entry(props.remote, props.host));

function ensure() {
  void store.load(props.remote, props.host);
}
onMounted(ensure);
watch(() => [props.remote, props.host], ensure);

// A diagram wider than the sheet scrolls sideways: `more` is true while there is more to the right.
const body = ref<HTMLElement | null>(null);
const more = ref(false);
function measureMore() {
  const el = body.value;
  more.value = el !== null && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}
let resizer: ResizeObserver | null = null;
onMounted(() => {
  measureMore();
  if (body.value === null || typeof ResizeObserver === "undefined") return;
  resizer = new ResizeObserver(measureMore);
  resizer.observe(body.value);
});
// The content changes under the body (loading, then the diagram, then the matrix).
onUpdated(measureMore);
onBeforeUnmount(() => resizer?.disconnect());

const hovered = ref<string | null>(props.initialHover ?? null);
const showMatrix = ref(props.initialMatrix ?? false);
watch(
  () => props.host,
  () => {
    hovered.value = null;
  },
);

const leaf = computed<string | null>(() => {
  const index = props.index;
  if (index == null) return null;
  const i = index.indexOf.get(props.host);
  if (i === undefined) return null;
  const g = index.leafOf[i];
  return g === -1 || g === undefined ? null : groupTitle(index, g, props.hint);
});

// An answer with `available: false` has only the host and its notes (a site that hides node
// details and no job of yours to probe the node with): nothing is drawn, the notes say why.
const unavailable = computed(() => entry.value.answer?.available === false);
const unavailableNotes = computed(() => {
  const notes = entry.value.answer?.notes ?? [];
  return notes.length > 0 ? notes : ["No details are available for this node."];
});

const model = computed(() =>
  entry.value.answer !== null && !unavailable.value
    ? buildNodeModel(entry.value.answer, { leaf: leaf.value })
    : null,
);
const layout = computed(() =>
  model.value !== null
    ? layoutNode(model.value, {
        leafBar: props.inMap === true,
        compact: props.inMap === true,
        sharedBy: props.sharedBy ?? null,
      })
    : null,
);
const matrix = computed(() => (model.value !== null ? matrixView(model.value) : null));

// The map's node level has no room for the reasons and notes as lines of their own: the first is
// one line in the footer, with a button for the rest and the full text on hover.
const noteLines = computed(() =>
  model.value !== null ? [...model.value.missing, ...model.value.notes] : [],
);
const notesOpen = ref(false);
watch(
  () => props.host,
  () => {
    notesOpen.value = false;
  },
);
function plain(text: string): string {
  return text.replace(/`/g, "");
}
/** The note's first sentence, whole: the footer's one line never stops in the middle of one. */
function firstSentence(text: string): string {
  const m = /^.*?[.!?](?=\s|$)/s.exec(text);
  return m === null ? text : m[0];
}
/** The footer's note: the first sentence of the first note. The rest is one tap away. */
const footNote = computed(() =>
  noteLines.value.length > 0 ? firstSentence(plain(noteLines.value[0])) : "",
);
/** Whether the footer hides words: another note, or the rest of the first one. */
const noteHidden = computed(
  () =>
    noteLines.value.length > 1 ||
    (noteLines.value.length === 1 && footNote.value !== plain(noteLines.value[0])),
);
/** The line is cut by the window's width: the expanded text is the way to read it whole. */
const noteClipped = ref(false);
const noteText = ref<HTMLElement | null>(null);
function measureNote() {
  const el = noteText.value;
  noteClipped.value = el !== null && el.scrollWidth > el.clientWidth + 1;
}
onMounted(measureNote);
onUpdated(measureNote);
const moreLabel = computed(() =>
  noteLines.value.length > 1 ? `+${noteLines.value.length - 1} more` : "full text",
);
const related = computed<Related>(() =>
  layout.value !== null
    ? relatedParts(layout.value, hovered.value)
    : { hot: new Set(), soft: new Set(), links: new Set() },
);

// The matrix needs a table; without one the toggle is off and says why.
const matrixOn = computed(() => showMatrix.value && matrix.value !== null);

function partClass(id: string): string {
  if (hovered.value === null) return "";
  if (id === hovered.value) return "hover";
  if (related.value.hot.has(id)) return "rel";
  if (related.value.soft.has(id)) return "soft";
  return "dim";
}
function linkClass(id: string): string {
  if (hovered.value === null) return "";
  return related.value.links.has(id) ? "hot" : "dim";
}
function setHover(id: string | null) {
  hovered.value = id;
}

// Texts

function stateColor(state: string | null): string {
  return state !== null && (STATE_ORDER as readonly string[]).includes(state)
    ? `var(--fab-${state})`
    : "var(--fab-other)";
}

const jobInfo = computed<NodeJobInfo | null>(() => props.job ?? model.value?.job ?? null);

/** The usage line of your job, and its peak memory as a share of the node's memory. */
const usageText = computed(() => (props.usage ? usageLine(props.usage) : ""));
const memShare = computed(() => memoryShare(props.usage ?? null, model.value?.totalMemKb ?? null));
const memTitle = computed(() =>
  memShare.value === null || props.usage == null || model.value?.totalMemKb == null
    ? ""
    : `Peak memory ${props.usage.peak} of ${formatKb(model.value.totalMemKb)} on the node`,
);

const counts = computed(() => {
  const m = model.value;
  if (m === null) return "";
  const bits: string[] = [];
  if (m.gpus.length > 0) {
    const name = m.gpus[0].name;
    bits.push(`${m.gpus.length} × ${name ?? "GPU"}`);
  } else {
    bits.push("no GPUs");
  }
  if (m.hasProbe || m.documented) {
    bits.push(`${m.nics.length} NIC${m.nics.length === 1 ? "" : "s"}`);
  }
  const cores = m.domains.reduce((a, d) => a + d.cores, 0);
  if (cores > 0) bits.push(`${cores} cores`);
  if (m.totalMemKb !== null) bits.push(formatKb(m.totalMemKb));
  return bits.join(" · ");
});

const summary = computed(() => {
  const m = model.value;
  if (m === null) return "";
  return `Inside ${m.host}: ${counts.value}`;
});

/** Text with `code` spans split out, so the reasons can show commands in mono. */
function pieces(text: string): { code: boolean; text: string }[] {
  return text
    .split("`")
    .map((t, i) => ({ code: i % 2 === 1, text: t }))
    .filter((p) => p.text !== "");
}

function gpuLine2(g: GpuPart): string {
  const bits = [g.name ?? "type unknown"];
  if (g.memMib !== null) bits.push(formatMib(g.memMib));
  return bits.join(" · ");
}
/** The header's right text: `cores 0-19,80-99`, or the bare list when the word does not fit `px`. */
function domainRight(d: DomainPart, px: number): string {
  if (!model.value?.domainsKnown) return "NUMA layout unknown";
  const full = `cores ${d.cpuList}`;
  return fitText(full.length * CHAR_PX <= px ? full : d.cpuList, px);
}

function title(lines: string[], source: string): string {
  return [...lines, `source: ${source}`].join("\n");
}
function gpuTitle(g: GpuPart): string {
  return title(
    [
      `GPU${g.index} ${gpuLine2(g)}`,
      g.pci !== null ? `PCI ${g.pci}` : "PCI address unknown",
      g.numa !== null ? `NUMA ${g.numa}` : "NUMA unknown",
    ],
    g.source,
  );
}
function nicTitle(c: NicPart): string {
  return title(
    [
      `NIC${c.index} ${c.name} ${nicRateLine(c)}`,
      c.pci !== null ? `PCI ${c.pci}` : "PCI address unknown",
      c.numa !== null ? `NUMA ${c.numa}` : "NUMA unknown",
      nicStatusLine(c, props.sharedBy),
    ],
    c.source,
  );
}
function domainTitle(d: DomainPart): string {
  return title(
    [
      model.value?.domainsKnown
        ? `NUMA ${d.id}, cores ${d.cpuList}`
        : "All cores (NUMA layout unknown)",
      `${d.cores} cores`,
      d.memKb !== null ? `${formatKb(d.memKb)} memory` : "memory per domain unknown",
    ],
    d.source,
  );
}

/** The leaf's facts, longest first. */
const leafOptions = computed<string[]>(() => {
  const f = props.leafFacts;
  return (Array.isArray(f) ? f : f ? [f] : []).filter((t) => t !== "");
});
/** The longest of the leaf's facts that fits the bar beside its name; never cut with an ellipsis. */
const leafBarFacts = computed(() => {
  const bar = layout.value?.leafBar;
  if (bar == null) return "";
  const room = bar.leaf.w - 36 - (model.value?.leaf ?? "leaf switch").length * 8;
  return leafOptions.value.find((t) => t.length * CHAR_PX <= room) ?? "";
});
const leafBarTitle = computed(() =>
  [model.value?.leaf ?? "leaf switch", leafOptions.value[0] ?? ""]
    .filter((t) => t !== "")
    .join(" · "),
);

/** The node level's parts as plain lines, for a screen reader: one list in place of the picture. */
const textSummary = computed<string[]>(() => {
  const m = model.value;
  if (m === null) return [];
  const lines: string[] = [summary.value];
  if (m.documented) lines.push("Documented by the preset, not measured on this node.");
  const leaf = m.leaf ?? "the leaf switch";
  for (const s of m.sockets) {
    lines.push(`Socket ${s.id}: ${m.cpuModel !== null ? `${m.cpuModel}, ` : ""}${s.cores} cores`);
  }
  for (const d of m.domains) {
    lines.push(
      `${m.domainsKnown ? `NUMA ${d.id}` : "Cores"}: ${d.cores} cores${
        d.memKb !== null ? `, ${formatKb(d.memKb)} memory` : ""
      }`,
    );
  }
  for (const g of m.gpus) {
    lines.push(`GPU${g.index}: ${gpuLine2(g)}${g.numa !== null ? `, NUMA ${g.numa}` : ""}`);
  }
  for (const k of m.disks) {
    lines.push(`Disk ${diskLabel(k)}${k.numa !== null ? `, on NUMA ${k.numa}` : ""}`);
  }
  for (const p of m.nvPairs) lines.push(`GPU${p.a} to GPU${p.b}: ${p.label}`);
  if (m.nvswitch !== null) lines.push(`NVSwitch: every GPU pair ${m.nvswitch.label}`);
  for (const c of m.nics) {
    for (const port of c.ports) {
      const rate = [formatRate(port.rateMbps), layerName(port.layer)].join(" ").trim();
      lines.push(
        `NIC${c.index} ${port.dev}: ${rate || "rate unknown"}, ${
          port.layer === "Ethernet" ? "to Ethernet" : `to ${leaf}`
        }${c.dist !== null && c.gpus.length > 0 ? `, ${c.dist} to ${gpuRange(c.gpus)}` : ""}`,
      );
    }
  }
  return lines;
});

function gpuRange(list: number[]): string {
  return list.map((i) => `GPU${i}`).join(", ");
}

const probeLine = computed(() => {
  const m = model.value;
  if (m === null) return "";
  if (m.documented) return "Documented by the preset, not measured on this node";
  if (!m.hasProbe) return "No probe: the numbers are Slurm's";
  const when = m.probedAt !== null ? ` · ${m.probedAt}` : "";
  return `Topology from ${m.probeSource ?? "probe"}${when}`;
});

/** One matrix row as text: `NV4 GPU1 GPU2 · PIX NIC0`. */
function rowText(label: string): string {
  const view = matrix.value;
  if (view === null) return "";
  const row = view.rows.find((r) => r.label === label);
  if (row === undefined) return "";
  const by = new Map<string, string[]>();
  row.cells.forEach((code, i) => {
    if (code === "X" || code === "") return;
    if (!by.has(code)) by.set(code, []);
    by.get(code)!.push(view.labels[i]);
  });
  return [...by].map(([code, names]) => `${code} ${names.join(" ")}`).join(" · ");
}

const readout = computed<[string, string, string]>(() => {
  const m = model.value;
  const id = hovered.value;
  if (m === null) return ["", "", ""];
  if (id === null) {
    return [probeLine.value, props.inMap ? footNote.value : "", ""];
  }
  if (id.startsWith("gpu")) {
    const g = m.gpus[Number(id.slice(3))];
    if (g === undefined) return [probeLine.value, "", ""];
    return [
      `GPU${g.index} · ${gpuLine2(g)}${g.pci !== null ? ` · ${g.pci}` : ""}`,
      rowText(`GPU${g.index}`) !== ""
        ? `topo -m: ${rowText(`GPU${g.index}`)}`
        : "no topo -m row for this GPU",
      `source: ${g.source}`,
    ];
  }
  if (id.startsWith("nic")) {
    const c = m.nics[Number(id.slice(3))];
    if (c === undefined) return [probeLine.value, "", ""];
    const label = m.links?.nics.find((l) => m.links!.nicNames[l] === c.name);
    return [
      `NIC${c.index} ${c.name} · ${nicRateLine(c)}${c.pci !== null ? ` · ${c.pci}` : ""}`,
      label !== undefined && rowText(label) !== ""
        ? `topo -m: ${rowText(label)}`
        : nicStatusLine(c, props.sharedBy),
      `source: ${c.source}`,
    ];
  }
  if (id.startsWith("numa")) {
    const d = m.domains.find((x) => `numa${x.id}` === id);
    if (d === undefined) return [probeLine.value, "", ""];
    const dev = [
      ...m.gpus.filter((g) => g.numa === d.id).map((g) => `GPU${g.index}`),
      ...m.nics.filter((c) => c.numa === d.id).map((c) => `NIC${c.index}`),
      ...m.disks.filter((k) => k.numa === d.id).map((k) => k.name),
    ];
    return [
      `${m.domainsKnown ? `NUMA ${d.id}` : "All cores"} · ${d.cores} cores${d.memKb !== null ? ` · ${formatKb(d.memKb)} memory` : ""}`,
      dev.length > 0 ? `attached: ${dev.join(" ")}` : "no GPU, NIC or disk attached",
      `source: ${d.source}`,
    ];
  }
  if (id === "nvsw") {
    return [
      `NVSwitch · every GPU pair ${m.nvswitch?.label ?? ""}`,
      `${m.gpus.length} GPUs`,
      `source: ${m.gpus[0]?.source ?? ""}`,
    ];
  }
  return [probeLine.value, "", ""];
});

// SVG helpers

/** The width of a socket header's plate: "socket 0", the CPU model and the core count, and a margin. */
function socketPlateWidth(cores: number): number {
  const cpu = model.value?.cpuModel ?? "";
  const text = `${cpu}${cpu ? " · " : ""}${cores} cores`;
  return Math.ceil(4 + 9 * 7.8 + 8 + text.length * CHAR_PX + 6);
}
function coreX(d: { grid: { x: number; size: number; cols: number } }, c: number): number {
  return d.grid.x + (c % d.grid.cols) * (d.grid.size + 3);
}
function coreY(d: { grid: { y: number; size: number; cols: number } }, c: number): number {
  return d.grid.y + Math.floor(c / d.grid.cols) * (d.grid.size + 3);
}
function domainOf(id: number): DomainPart | undefined {
  return model.value?.domains.find((d) => d.id === id);
}
const KEY_LABEL: Record<string, string> = {
  nvlink: "NVLink",
  switch: "PCIe switch",
  host: "host bridge",
  numa: "across NUMA",
};
</script>

<template>
  <section
    :class="['nv', { inmap: inMap }]"
    :aria-label="`Node ${host}`"
    @keydown.esc="emit('close')"
  >
    <div class="nv-top">
      <header class="nv-head">
        <h2 class="nv-title">{{ host }}</h2>
        <span v-if="model !== null" class="nv-counts">{{ counts }}</span>
        <span class="nv-sp"></span>
        <span v-if="entry.refreshing" class="nv-busy" role="status">Refreshing…</span>
        <button
          type="button"
          class="nv-btn"
          :aria-pressed="matrixOn ? 'true' : 'false'"
          :disabled="matrix === null"
          :title="
            matrix === null ? 'The probe has no `nvidia-smi topo -m` table for this node' : ''
          "
          @click="showMatrix = !showMatrix"
        >
          Matrix
        </button>
        <button
          type="button"
          class="nv-btn"
          :disabled="entry.refreshing || entry.status === 'loading'"
          title="Ask the cluster again"
          @click="store.refresh(remote, host)"
        >
          Refresh
        </button>
        <button type="button" class="nv-btn" aria-label="Close node view" @click="emit('close')">
          Close
        </button>
      </header>

      <div v-if="model !== null" class="nv-strip">
        <span class="nv-state">
          <i :style="{ background: stateColor(model.state) }"></i
          >{{ model.state ?? "state unknown" }}
        </span>
        <span v-if="model.documented" class="nv-tag" data-testid="node-documented">
          documented, not measured
        </span>
        <span v-if="jobInfo !== null" class="nv-job">
          <em>job {{ jobInfo.id }}</em> · {{ jobInfo.name
          }}<template v-if="jobInfo.user"> · {{ jobInfo.user }}</template
          ><template v-if="jobInfo.timeLeft"> · {{ jobInfo.timeLeft }} left</template>
        </span>
        <span v-else-if="!inMap" class="nv-none">no job of yours</span>
        <span v-if="usageText !== ''" class="nv-usage" data-testid="node-usage">
          {{ usageText }}
          <span
            v-if="memShare !== null"
            class="nv-mem"
            role="img"
            :aria-label="memTitle"
            :title="memTitle"
            data-testid="node-mem"
            ><i :style="{ width: `${Math.max(2, Math.round(memShare * 100))}%` }"></i
          ></span>
        </span>
      </div>
    </div>

    <div
      v-if="model !== null && !inMap && (model.missing.length > 0 || model.notes.length > 0)"
      class="nv-missing"
    >
      <p v-for="m in model.missing" :key="m" class="nv-reason">
        <template v-for="(p, i) in pieces(m)" :key="i"
          ><code v-if="p.code">{{ p.text }}</code
          ><template v-else>{{ p.text }}</template></template
        >
      </p>
      <p v-for="n in model.notes" :key="n" class="nv-note">{{ n }}</p>
    </div>
    <p v-if="entry.error !== null && entry.answer !== null" class="nv-stale" role="alert">
      Could not refresh: {{ entry.error }}. Showing the last answer.
    </p>

    <div ref="body" class="nv-body" :class="{ more }" @scroll="measureMore">
      <p
        v-if="entry.status === 'idle' || entry.status === 'loading'"
        class="nv-state-msg"
        role="status"
      >
        Loading {{ host }}…
      </p>
      <div v-else-if="entry.status === 'error'" class="nv-state-msg" role="alert">
        <p>{{ entry.error }}</p>
        <button type="button" class="nv-btn" @click="store.load(remote, host)">Try again</button>
      </div>

      <div v-else-if="unavailable" class="nv-state-msg" role="status">
        <p v-for="n in unavailableNotes" :key="n">{{ n }}</p>
      </div>

      <NodeMatrix v-else-if="matrixOn && matrix !== null" :view="matrix" :hovered="hovered" />

      <svg
        v-else-if="layout !== null && model !== null"
        class="nv-svg"
        :viewBox="`0 0 ${layout.width} ${layout.height}`"
        role="group"
        :aria-label="summary"
        preserveAspectRatio="xMidYMin meet"
      >
        <rect
          class="chassis"
          :x="layout.chassis.x"
          :y="layout.chassis.y"
          :width="layout.chassis.w"
          :height="layout.chassis.h"
          rx="10"
        />
        <line
          v-for="(d, i) in layout.dividers"
          :key="`div${i}`"
          :class="['divider', { sock: d.cross }]"
          :x1="d.x"
          :x2="d.x"
          :y1="d.y0"
          :y2="d.y1"
        />
        <!-- Links under the parts: cross-NUMA, PCIe, host bridge -->
        <g
          v-for="l in layout.links.filter((x) => x.kind !== 'nvlink')"
          :key="l.id"
          :class="['lk', l.kind, linkClass(l.id)]"
          :data-kind="l.kind"
          :data-link="l.id"
        >
          <path :class="l.kind === 'numa' ? 'xn' : l.kind === 'host' ? 'hb' : 'wire'" :d="l.path" />
        </g>
        <g v-for="g in layout.groups" :key="`j${g.id}`">
          <circle
            v-if="g.junction !== null"
            :class="['dot', partClass(g.id) === 'dim' ? 'dim' : '']"
            :cx="g.junction.x"
            :cy="g.junction.y"
            r="5"
          />
        </g>

        <!-- Socket headers, over the wires that run down to the domains -->
        <g v-for="s in layout.sockets" :key="`sock${s.id}`">
          <!-- A plate in the chassis colour: a line that runs down through the header stops at it. -->
          <rect
            class="plate"
            :x="s.x0 + 2"
            :y="s.y + 2"
            :width="socketPlateWidth(s.cores)"
            height="18"
          />
          <text class="t1 halo" :x="s.x0 + 4" :y="s.y + 15">socket {{ s.id }}</text>
          <text class="t3 halo" :x="s.x0 + 4 + 9 * 7.8 + 8" :y="s.y + 15">
            {{ model.cpuModel ?? "" }}{{ model.cpuModel ? " · " : "" }}{{ s.cores }} cores
          </text>
          <line class="sockline" :x1="s.x0" :x2="s.x1" :y1="s.y + 19.5" :y2="s.y + 19.5" />
        </g>

        <!-- NUMA domains -->
        <g
          v-for="d in layout.domains"
          :key="d.id"
          :class="['part', 'numa', partClass(d.id)]"
          :data-part="d.id"
          tabindex="0"
          @mouseenter="setHover(d.id)"
          @mouseleave="setHover(null)"
          @focus="setHover(d.id)"
          @blur="setHover(null)"
        >
          <title>{{ domainTitle(domainOf(d.domain)!) }}</title>
          <rect class="body" :x="d.x" :y="d.y" :width="d.w" :height="d.h" rx="6" />
          <text class="t1" :x="d.x + 16" :y="d.headY">
            {{ model.domainsKnown ? `NUMA ${d.domain}` : "cores" }}
          </text>
          <text class="t3 tr" :x="d.x + d.w - 16" :y="d.headY">
            {{ domainRight(domainOf(d.domain)!, d.w - 92) }}
          </text>
          <rect
            v-for="c in domainOf(d.domain)!.cores"
            :key="c"
            class="core"
            :x="coreX(d, c - 1)"
            :y="coreY(d, c - 1)"
            :width="d.grid.size"
            :height="d.grid.size"
            rx="2.5"
          />
          <rect class="memb" :x="d.x + 16" :y="d.memY" :width="d.w - 32" :height="d.memH" rx="4" />
          <text class="t3" :x="d.x + 26" :y="d.memY + d.memH / 2 + 4">memory</text>
          <text class="t2 tr" :x="d.x + d.w - 26" :y="d.memY + d.memH / 2 + 4">
            {{
              domainOf(d.domain)!.memKb !== null ? formatKb(domainOf(d.domain)!.memKb!) : "unknown"
            }}
          </text>
        </g>

        <!-- Disks: chips on the chassis's lower edge, under the NUMA domain they hang off -->
        <g v-for="k in layout.disks" :key="k.id" class="disk" :data-part="k.id">
          <title>
            {{
              title(
                [k.label, k.numa !== null ? `NUMA ${k.numa}` : "NUMA unknown"],
                model.probeSource ?? "preset",
              )
            }}
          </title>
          <rect :x="k.x" :y="k.y" :width="k.w" :height="k.h" rx="4" />
          <text class="t2 tc" :x="k.x + k.w / 2" :y="k.y + 15">
            {{ fitText(k.label, k.w - 8) }}
          </text>
        </g>

        <!-- NVSwitch bar, then NVLinks over everything under the GPUs -->
        <g
          v-if="layout.nvswitch !== null"
          :class="['part', partClass('nvsw')]"
          data-part="nvsw"
          tabindex="0"
          @mouseenter="setHover('nvsw')"
          @mouseleave="setHover(null)"
          @focus="setHover('nvsw')"
          @blur="setHover(null)"
        >
          <title>
            {{
              title(
                [`NVSwitch, every GPU pair ${model.nvswitch?.label}`],
                model.gpus[0]?.source ?? "",
              )
            }}
          </title>
          <rect
            class="body"
            :x="layout.nvswitch.x"
            :y="layout.nvswitch.y"
            :width="layout.nvswitch.w"
            :height="layout.nvswitch.h"
            rx="5"
          />
          <text
            class="t1 tc"
            :x="layout.nvswitch.x + layout.nvswitch.w / 2"
            :y="layout.nvswitch.y + 16.5"
          >
            NVSwitch
          </text>
        </g>
        <g
          v-for="l in layout.links.filter((x) => x.kind === 'nvlink')"
          :key="l.id"
          :class="['lk', 'nvl', linkClass(l.id)]"
          data-kind="nvlink"
          :data-link="l.id"
        >
          <path class="out" :d="l.path" />
          <path class="in" :d="l.path" />
          <template v-if="l.labelAt !== null">
            <rect
              v-if="l.labelAt.boxed"
              class="lab"
              :x="l.labelAt.x - 17"
              :y="l.labelAt.y - 8"
              width="34"
              height="16"
              rx="3"
            />
            <text
              :class="l.labelAt.boxed ? 'tc' : ''"
              :x="l.labelAt.x"
              :y="l.labelAt.y + (l.labelAt.boxed ? 4 : 0)"
            >
              {{ l.label }}
            </text>
          </template>
        </g>
        <text
          v-if="layout.nvNote !== null && layout.nvNoteAt !== null"
          class="t3 halo"
          :x="layout.nvNoteAt.x"
          :y="layout.nvNoteAt.y"
        >
          {{ layout.nvNote }}
        </text>

        <!-- The leaf switch as a bar over the node (the node level), and the Ethernet boxes -->
        <g v-if="layout.leafBar !== null" class="lbar" data-part="leafbar">
          <title>{{ leafBarTitle }}</title>
          <rect
            :x="layout.leafBar.leaf.x"
            :y="layout.leafBar.leaf.y"
            :width="layout.leafBar.leaf.w"
            :height="layout.leafBar.leaf.h"
            rx="5"
          />
          <text class="t1" :x="layout.leafBar.leaf.x + 12" :y="layout.leafBar.leaf.y + 18">
            {{ model.leaf ?? "leaf switch" }}
          </text>
          <text
            v-if="leafBarFacts !== ''"
            class="t3 tr"
            :x="layout.leafBar.leaf.x + layout.leafBar.leaf.w - 12"
            :y="layout.leafBar.leaf.y + 18"
          >
            {{ leafBarFacts }}
          </text>
        </g>
        <g v-for="b in layout.leafBar?.ethernet ?? []" :key="b.id" class="ebox">
          <title>Ethernet: this port does not go to the InfiniBand leaf switch</title>
          <rect :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="4" />
          <text class="t3 tc" :x="b.x + b.w / 2" :y="b.y + 15">Ethernet</text>
        </g>

        <!-- Leaf stubs -->
        <g
          v-for="s in layout.stubs"
          :key="s.id"
          :class="['lk', 'stubg', linkClass(s.id)]"
          data-kind="stub"
          :data-link="s.id"
        >
          <path class="stub" :d="`M${s.x} ${s.y0}L${s.x} ${s.y1}`" />
          <rect class="jack" :x="s.x - 4" :y="layout.chassis.y - 2" width="8" height="4" rx="1" />
          <circle class="stub-end" :cx="s.x" :cy="s.y1" r="2.5" />
          <text v-if="s.label !== ''" class="t2 tc halo" :x="s.x" :y="s.labelY">{{ s.label }}</text>
        </g>

        <!-- NICs -->
        <g
          v-for="n in layout.nics"
          :key="n.id"
          :class="['part', 'nic', partClass(n.id)]"
          :data-part="n.id"
          tabindex="0"
          @mouseenter="setHover(n.id)"
          @mouseleave="setHover(null)"
          @focus="setHover(n.id)"
          @blur="setHover(null)"
        >
          <title>{{ nicTitle(model.nics[n.index]) }}</title>
          <rect class="body" :x="n.x" :y="n.y" :width="n.w" :height="n.h" rx="6" />
          <text class="t1" :x="n.x + 12" :y="n.y + 24">NIC{{ n.index }}</text>
          <!-- The device name shares the title row: only a box wide enough has room for both. -->
          <text v-if="n.w >= 124" class="t3 tr" :x="n.x + n.w - 12" :y="n.y + 24">
            {{ model.nics[n.index].name }}
          </text>
          <text class="t2" :x="n.x + 12" :y="n.y + n.h - 27">
            {{ fitText(nicRateLine(model.nics[n.index]), n.w - 24) }}
          </text>
          <text class="t3" :x="n.x + 12" :y="n.y + n.h - 9">
            {{ fitText(nicStatusLine(model.nics[n.index], sharedBy), n.w - 24) }}
          </text>
        </g>

        <!-- GPUs -->
        <g
          v-for="g in layout.gpus"
          :key="g.id"
          :class="[
            'part',
            'gpu',
            { missing: !model.hasProbe && !model.documented },
            partClass(g.id),
          ]"
          :data-part="g.id"
          tabindex="0"
          @mouseenter="setHover(g.id)"
          @mouseleave="setHover(null)"
          @focus="setHover(g.id)"
          @blur="setHover(null)"
        >
          <title>{{ gpuTitle(model.gpus[g.index]) }}</title>
          <rect class="body" :x="g.x" :y="g.y" :width="g.w" :height="g.h" rx="6" />
          <text class="t1" :x="g.x + 12" :y="g.y + 24">GPU{{ g.index }}</text>
          <text class="t2" :x="g.x + 12" :y="g.y + 45">
            {{ fitText(model.gpus[g.index].name ?? "type unknown", g.w - 24) }}
          </text>
          <text class="t3" :x="g.x + 12" :y="g.y + 66">
            {{
              fitText(
                gpuDetailLine(model.gpus[g.index], model.hasProbe, model.documented),
                g.w - 24,
              )
            }}
          </text>
        </g>
      </svg>
    </div>

    <div v-if="inMap && notesOpen && noteLines.length > 0" class="nv-pop" role="note">
      <p v-for="n in noteLines" :key="n">{{ plain(n) }}</p>
    </div>

    <ul
      v-if="inMap && model !== null && layout !== null"
      class="nv-sr"
      aria-label="Inside the node, as a list"
    >
      <li v-for="line in textSummary" :key="line">{{ line }}</li>
    </ul>

    <footer v-if="model !== null && layout !== null" class="nv-foot">
      <div class="nv-read" aria-live="polite">
        <div>{{ readout[0] }}</div>
        <div
          class="nv-read2"
          :title="inMap && hovered === null ? noteLines.map(plain).join('\n') : ''"
        >
          <span ref="noteText" class="nv-read2-t"
            >{{ readout[1] }}<template v-if="readout[2]"> · {{ readout[2] }}</template></span
          >
          <button
            v-if="inMap && hovered === null && noteLines.length > 0 && (noteHidden || noteClipped)"
            type="button"
            class="nv-more"
            :aria-expanded="notesOpen ? 'true' : 'false'"
            @click="notesOpen = !notesOpen"
          >
            {{ moreLabel }}
          </button>
        </div>
      </div>
      <div v-if="!matrixOn && layout.kinds.length > 0" class="nv-key" aria-hidden="true">
        <span v-for="k in layout.kinds" :key="k">
          <svg viewBox="0 0 30 10" class="key-svg">
            <template v-if="k === 'nvlink'">
              <path d="M1 5H29" class="out" />
              <path d="M1 5H29" class="in" />
            </template>
            <template v-else-if="k === 'switch'">
              <path d="M1 5H29" class="wire" />
              <circle cx="15" cy="5" r="4" class="dot" />
            </template>
            <path v-else-if="k === 'host'" d="M1 5H29" class="hb" />
            <path v-else d="M1 5H29" class="xn" />
          </svg>
          {{ KEY_LABEL[k] }}
        </span>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.nv {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font: var(--t-sm) var(--mono);
}
.nv-top {
  display: contents;
}
.nv-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.nv-title {
  font: 600 var(--t-lg) var(--sans);
  letter-spacing: 0.01em;
}
.nv-counts {
  color: var(--text3);
}
.nv-sp {
  flex: 1;
}
.nv-busy {
  color: var(--text3);
}
.nv-btn {
  height: 28px;
  padding: 0 14px;
  font: var(--t-sm) var(--mono);
  color: var(--text);
  background: none;
  border: 1px solid var(--border2);
  border-radius: 4px;
  cursor: pointer;
}
.nv-btn:hover:not(:disabled) {
  border-color: var(--text3);
}
.nv-btn[aria-pressed="true"] {
  background: var(--sel-bg);
  border-color: var(--text3);
}
.nv-btn:disabled {
  color: var(--text3);
  cursor: default;
}
.nv-btn:focus-visible,
.part:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.nv-strip {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 8px 24px;
  color: var(--text2);
  flex-wrap: wrap;
}
.nv-state {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
}
.nv-state i {
  display: block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
}
.nv-job em {
  font-style: normal;
  color: var(--text);
}
.nv-tag {
  color: var(--text);
  padding: 1px 8px;
  border: 1px dashed var(--text3);
  border-radius: 3px;
}
.nv-none {
  color: var(--text3);
}
/* Your job's CPU time per step, peak memory and energy; the bar is the peak against the node's memory. */
.nv-usage {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text2);
}
.nv-mem {
  display: inline-block;
  width: 64px;
  height: 4px;
  background: var(--bg3);
  border-radius: 2px;
  overflow: hidden;
}
.nv-mem i {
  display: block;
  height: 100%;
  background: var(--accent);
}
.nv-missing {
  padding: 0 24px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nv-reason {
  color: var(--text);
}
.nv-reason code {
  color: var(--text);
  background: var(--bg2);
  padding: 1px 5px;
  border-radius: 3px;
}
.nv-note {
  color: var(--text3);
}
.nv-stale {
  padding: 0 24px 8px;
  color: var(--danger);
}
.nv-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.nv-state-msg {
  padding: 32px 24px;
  color: var(--text2);
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-start;
}
.nv-svg {
  display: block;
  width: 100%;
  height: auto;
  /* The diagram is 1000 units wide and its text 12: at 840 px the text is 10 px, no smaller. A
     narrower sheet scrolls sideways, and `.more` fades the right edge to say so. */
  min-width: 840px;
}
.disk rect {
  fill: var(--bg2);
  stroke: var(--border2);
  stroke-width: 1;
}
/* The node level of the map: the header and the strip share one row, and the diagram is scaled to
   the room it has (its text stays at 11 px or more because the layout is cut to fit at 1440x900).
   Below 1280x800 the diagram keeps its size and the body scrolls. */
.nv.inmap .nv-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border);
}
.nv.inmap .nv-head {
  display: contents;
}
.nv.inmap .nv-title {
  order: 0;
}
.nv.inmap .nv-counts {
  order: 1;
  flex: 0 1 auto;
  min-width: 0;
}
.nv.inmap .nv-strip {
  order: 2;
  padding: 0;
  gap: 12px;
  min-width: 0;
  flex: 0 1 auto;
}
.nv.inmap .nv-state,
.nv.inmap .nv-tag,
.nv.inmap .nv-btn {
  flex: none;
}
.nv.inmap .lk.nvl text {
  font-size: 12px;
}
.nv.inmap .nv-job,
.nv.inmap .nv-none {
  min-width: 0;
}
.nv.inmap .nv-sp {
  order: 3;
  flex: 1;
}
.nv.inmap .nv-busy,
.nv.inmap .nv-btn {
  order: 4;
}
.nv.inmap .nv-foot {
  min-height: 0;
  padding: 6px 16px;
  gap: 2px 24px;
}
.nv-more {
  flex: none;
  padding: 0 8px;
  font: var(--t-sm) var(--mono);
  color: var(--text2);
  background: none;
  border: 1px solid var(--border2);
  border-radius: 3px;
  cursor: pointer;
}
.nv-more:hover {
  border-color: var(--text3);
}
.nv-pop {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 62px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  color: var(--text2);
  background: var(--bg2);
  border: 1px solid var(--border2);
  border-radius: 6px;
}
@media (min-width: 1280px) and (min-height: 800px) {
  .nv.inmap .nv-body {
    overflow: hidden;
  }
  .nv.inmap .nv-svg {
    height: 100%;
    min-width: 0;
  }
}
.nv-body.more {
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}
.nv-svg text {
  font-family: var(--mono);
  fill: var(--text2);
  font-size: 12px;
  text-rendering: geometricPrecision;
}
.t1 {
  font-size: 13px;
  font-weight: 600;
  fill: var(--text) !important;
}
.t3 {
  fill: var(--text3) !important;
}
/* Text that wires run across: a ring of the chassis colour keeps it readable. */
.plate {
  fill: var(--bg1);
}
.halo {
  paint-order: stroke;
  stroke: var(--bg1);
  stroke-width: 5px;
  stroke-linejoin: round;
}
.tr {
  text-anchor: end;
}
.tc {
  text-anchor: middle;
}
.chassis {
  fill: var(--bg1);
  stroke: var(--border2);
  stroke-width: 1;
}
.divider {
  stroke: var(--border);
  stroke-width: 1;
  opacity: 0.7;
}
.divider.sock {
  stroke: var(--border2);
}
.sockline {
  stroke: var(--border);
  stroke-width: 1;
}
.part,
.lk,
.dot {
  transition: opacity 0.15s ease;
}
.part {
  cursor: default;
}
.part .body {
  fill: var(--bg2);
  stroke: var(--border2);
  stroke-width: 1;
}
.part.numa .body {
  fill: var(--bg);
  stroke: var(--border);
}
.part.missing .body {
  stroke: var(--node-missing);
  stroke-dasharray: 5 4;
}
.part.hover .body,
.part.rel .body {
  stroke: var(--node-hot);
}
.dim {
  opacity: 0.28;
}
.soft {
  opacity: 0.72;
}
.core {
  fill: var(--bg);
  stroke: var(--border);
  stroke-width: 1;
}
.memb {
  fill: none;
  stroke: var(--border);
  stroke-width: 1;
}
.wire {
  stroke: var(--node-wire);
  stroke-width: 1.5;
  fill: none;
}
.hb {
  stroke: var(--text3);
  stroke-width: 1.6;
  stroke-dasharray: 1.5 4.5;
  stroke-linecap: round;
  fill: none;
}
.xn {
  stroke: var(--text3);
  stroke-width: 1.5;
  stroke-dasharray: 6 5;
  fill: none;
}
.dot {
  fill: var(--bg2);
  stroke: var(--node-wire);
  stroke-width: 1.5;
}
.lk.hot .wire,
.lk.hot .hb,
.lk.hot .stub,
.lk.hot .xn {
  stroke: var(--node-hot);
}
.nv .out {
  stroke: var(--node-tube);
  stroke-width: 6;
  fill: none;
}
.nv .in {
  stroke: var(--bg1);
  stroke-width: 2.2;
  fill: none;
}
.lk.nvl.hot .out {
  stroke: var(--node-hot);
}
.lk.nvl .lab {
  fill: var(--bg1);
}
.lk.nvl text {
  font-size: 11px;
  font-weight: 600;
  fill: var(--text);
}
.stub {
  stroke: var(--text3);
  stroke-width: 1.5;
  fill: none;
}
.jack {
  fill: var(--text3);
}
.lbar rect {
  fill: var(--bg2);
  stroke: var(--border2);
  stroke-width: 1;
}
.ebox rect {
  fill: var(--bg1);
  stroke: var(--text3);
  stroke-width: 1;
  stroke-dasharray: 4 3;
}
.nv-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  list-style: none;
}
.stub-end {
  fill: var(--text3);
}
.nv-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 28px;
  padding: 8px 24px;
  min-height: 54px;
  background: var(--bg1);
  border-top: 1px solid var(--border);
  color: var(--text3);
}
.nv-read {
  flex: 1;
  min-width: 0;
  line-height: 19px;
  color: var(--text);
}
.nv-read > div {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nv-read2 {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text3);
}
.nv-read2-t {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* In the map the note's first sentence wraps rather than stopping at an ellipsis. */
.nv.inmap .nv-read > .nv-read2 {
  overflow: visible;
  white-space: normal;
}
.nv.inmap .nv-read2-t {
  overflow: visible;
  text-overflow: clip;
}
.nv-key {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  align-items: center;
  color: var(--text2);
}
.nv-key span {
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 8px;
}
.key-svg {
  width: 30px;
  height: 10px;
  overflow: visible;
}
@media (prefers-reduced-motion: reduce) {
  .part,
  .lk,
  .dot {
    transition: none;
  }
}
</style>
