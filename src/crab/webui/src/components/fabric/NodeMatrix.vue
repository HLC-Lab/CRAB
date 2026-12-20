<script setup lang="ts">
// The raw `nvidia-smi topo -m` table of a node, for the expert: every cell as the probe read it,
// plus the CPU and NUMA affinity columns when the probe has them. Pure display of the view model.
import { computed } from "vue";
import type { MatrixView } from "@/lib/nodeLayout";

const props = defineProps<{
  view: MatrixView;
  /** The part id the pointer is on (`gpu0`, `nic1`), to mark its row and column. */
  hovered?: string | null;
}>();

const hasCpu = computed(() => props.view.rows.some((r) => r.cpuAffinity !== null));
const hasNuma = computed(() => props.view.rows.some((r) => r.numaAffinity !== null));
const gpuCount = computed(() => props.view.labels.filter((l) => l.startsWith("GPU")).length);

/** `gpu0` to `GPU0`, `nic1` to `NIC1`: the matrix labels are upper case. */
const hotLabel = computed(() => (props.hovered ? props.hovered.toUpperCase() : null));

function cellClass(code: string): string {
  if (code === "X") return "self";
  if (code.startsWith("NV")) return "nv";
  if (code === "PIX" || code === "PXB") return "pix";
  if (code === "PHB" || code === "NODE") return "near";
  if (code === "SYS") return "far";
  return "";
}

const nicNames = computed(() => Object.entries(props.view.nicNames));
const present = computed(() => {
  const seen = new Set<string>();
  for (const r of props.view.rows) for (const c of r.cells) if (c !== "X" && c !== "") seen.add(c);
  return [...seen].sort();
});
const MEANING: Record<string, string> = {
  PIX: "one PCIe switch",
  PXB: "several PCIe switches",
  PHB: "PCIe host bridge",
  NODE: "same NUMA domain",
  SYS: "across sockets",
};
function meaning(code: string): string {
  if (code.startsWith("NV")) return `NVLink, ${code.slice(2)} links`;
  return MEANING[code] ?? code;
}
</script>

<template>
  <div class="nm">
    <table class="nm-table" aria-label="GPU and NIC topology matrix">
      <thead>
        <tr>
          <th class="nm-corner" scope="col"><span class="sr-only">Device</span></th>
          <th
            v-for="l in view.labels"
            :key="l"
            scope="col"
            :class="{ 'nm-hot': l === hotLabel, 'nm-gs': l === `GPU${gpuCount - 1}` }"
          >
            {{ l }}
          </th>
          <th v-if="hasCpu" scope="col" class="nm-aff">CPU affinity</th>
          <th v-if="hasNuma" scope="col" class="nm-aff2">NUMA</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, r) in view.rows"
          :key="row.label"
          :class="{ 'nm-rs': r === gpuCount && gpuCount > 0 }"
        >
          <th scope="row" :class="{ 'nm-hot': row.label === hotLabel }">{{ row.label }}</th>
          <td
            v-for="(c, i) in row.cells"
            :key="i"
            :class="[
              cellClass(c),
              { 'nm-hot': row.label === hotLabel || view.labels[i] === hotLabel },
              { 'nm-gs': view.labels[i] === `GPU${gpuCount - 1}` },
            ]"
          >
            {{ c }}
          </td>
          <td v-if="hasCpu" class="nm-aff">{{ row.cpuAffinity ?? "" }}</td>
          <td v-if="hasNuma" class="nm-aff2">{{ row.numaAffinity ?? "" }}</td>
        </tr>
      </tbody>
    </table>
    <p class="nm-note">
      <span v-for="[label, name] in nicNames" :key="label"
        ><b>{{ label }}</b> {{ name }}</span
      >
      <span v-for="code in present" :key="code"
        ><b>{{ code }}</b> {{ meaning(code) }}</span
      >
    </p>
  </div>
</template>

<style scoped>
.nm {
  padding: 24px;
  overflow: auto;
}
.nm-table {
  border-collapse: separate;
  border-spacing: 0;
  margin: 0 auto;
  font: var(--t-md) var(--mono);
  border: 1px solid var(--border2);
  border-radius: 6px;
  overflow: hidden;
  background: var(--bg1);
}
.nm-table th {
  font-weight: 600;
  color: var(--text);
  background: var(--bg2);
  padding: 0 10px;
  height: 40px;
  text-align: center;
  border-bottom: 1px solid var(--border2);
}
.nm-table tbody th {
  text-align: left;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border2);
  padding: 0 16px;
  min-width: 84px;
}
.nm-table td {
  height: 40px;
  min-width: 52px;
  text-align: center;
  border-bottom: 1px solid var(--border);
  color: var(--text2);
}
.nm-table tr:last-child th,
.nm-table tr:last-child td {
  border-bottom: 0;
}
.nm-table .nv {
  color: var(--text);
  font-weight: 600;
  background: var(--bg3);
}
.nm-table .pix {
  color: var(--text);
}
.nm-table .far {
  color: var(--text3);
}
.nm-table .self {
  color: var(--border2);
}
.nm-table .nm-aff {
  border-left: 1px solid var(--border2);
  padding: 0 14px;
  color: var(--text);
}
.nm-table .nm-aff2 {
  padding: 0 14px;
  color: var(--text);
}
.nm-table .nm-gs {
  border-right: 1px solid var(--border2);
}
.nm-table .nm-rs th,
.nm-table .nm-rs td {
  border-top: 1px solid var(--border2);
}
.nm-table .nm-hot {
  background: var(--sel-bg);
  color: var(--text);
}
.nm-note {
  margin-top: 16px;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px 22px;
  font: var(--t-sm) var(--mono);
  color: var(--text3);
}
.nm-note b {
  font-weight: 600;
  color: var(--text2);
  margin-right: 6px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
