// The words of one node's interior: the tooltip of each part, the three-line readout under the
// diagram and the counts line. The node view's panel and the scene map's interior both say these, so
// they are built here from the model and nowhere else. Pure: no DOM.

import {
  diskLabel,
  formatKb,
  formatMib,
  nicRateLine,
  nicStatusLine,
  type DiskPart,
  type DomainPart,
  type GpuPart,
  type MatrixView,
  type NicPart,
  type NodeModel,
} from "@/lib/nodeLayout";

/** A GPU's second line: its name and memory. */
export function gpuLine2(g: GpuPart): string {
  const bits = [g.name ?? "type unknown"];
  if (g.memMib !== null) bits.push(formatMib(g.memMib));
  return bits.join(" · ");
}

function title(lines: string[], source: string): string {
  return [...lines, `source: ${source}`].join("\n");
}

export function gpuTitle(g: GpuPart): string {
  return title(
    [
      `GPU${g.index} ${gpuLine2(g)}`,
      g.pci !== null ? `PCI ${g.pci}` : "PCI address unknown",
      g.numa !== null ? `NUMA ${g.numa}` : "NUMA unknown",
    ],
    g.source,
  );
}

export function nicTitle(c: NicPart, sharedBy?: number | null): string {
  return title(
    [
      `NIC${c.index} ${c.name} ${nicRateLine(c)}`,
      c.pci !== null ? `PCI ${c.pci}` : "PCI address unknown",
      c.numa !== null ? `NUMA ${c.numa}` : "NUMA unknown",
      nicStatusLine(c, sharedBy),
    ],
    c.source,
  );
}

export function domainTitle(model: NodeModel, d: DomainPart): string {
  return title(
    [
      model.domainsKnown ? `NUMA ${d.id}, cores ${d.cpuList}` : "All cores (NUMA layout unknown)",
      `${d.cores} cores`,
      d.memKb !== null ? `${formatKb(d.memKb)} memory` : "memory per domain unknown",
    ],
    d.source,
  );
}

export function diskTitle(model: NodeModel, k: DiskPart): string {
  return title(
    [diskLabel(k), k.numa !== null ? `NUMA ${k.numa}` : "NUMA unknown"],
    model.probeSource ?? "preset",
  );
}

export function nvswitchTitle(model: NodeModel): string {
  return title([`NVSwitch, every GPU pair ${model.nvswitch?.label}`], model.gpus[0]?.source ?? "");
}

/** Where the node's facts come from, as the line under the diagram says it. */
export function probeLine(model: NodeModel): string {
  if (model.documented) return "Documented by the preset, not measured on this node";
  if (!model.hasProbe) return "No probe: the numbers are Slurm's";
  const when = model.probedAt !== null ? ` · ${model.probedAt}` : "";
  return `Topology from ${model.probeSource ?? "probe"}${when}`;
}

/** "4 × H100 · 4 NICs · 80 cores · 512 GB". */
export function countsOf(model: NodeModel): string {
  const bits: string[] = [];
  if (model.gpus.length > 0) {
    const name = model.gpus[0].name;
    bits.push(`${model.gpus.length} × ${name ?? "GPU"}`);
  } else {
    bits.push("no GPUs");
  }
  if (model.hasProbe || model.documented) {
    bits.push(`${model.nics.length} NIC${model.nics.length === 1 ? "" : "s"}`);
  }
  const cores = model.domains.reduce((a, d) => a + d.cores, 0);
  if (cores > 0) bits.push(`${cores} cores`);
  if (model.totalMemKb !== null) bits.push(formatKb(model.totalMemKb));
  return bits.join(" · ");
}

/** One matrix row as text: `NV4 GPU1 GPU2 · PIX NIC0`. */
export function rowText(matrix: MatrixView | null, label: string): string {
  if (matrix === null) return "";
  const row = matrix.rows.find((r) => r.label === label);
  if (row === undefined) return "";
  const by = new Map<string, string[]>();
  row.cells.forEach((code, i) => {
    if (code === "X" || code === "") return;
    if (!by.has(code)) by.set(code, []);
    by.get(code)!.push(matrix.labels[i]);
  });
  return [...by].map(([code, names]) => `${code} ${names.join(" ")}`).join(" · ");
}

/**
 * The three lines under the diagram for a hovered part (`gpu0`, `nic1`, `numa0`, `nvsw`); `idle` is
 * what they say with nothing hovered or a part that is not known.
 */
export function readoutOf(
  model: NodeModel,
  matrix: MatrixView | null,
  id: string | null,
  sharedBy: number | null | undefined,
  idle: [string, string, string],
): [string, string, string] {
  const fallback: [string, string, string] = [probeLine(model), "", ""];
  if (id === null) return idle;
  if (id.startsWith("gpu")) {
    const g = model.gpus[Number(id.slice(3))];
    if (g === undefined) return fallback;
    return [
      `GPU${g.index} · ${gpuLine2(g)}${g.pci !== null ? ` · ${g.pci}` : ""}`,
      rowText(matrix, `GPU${g.index}`) !== ""
        ? `topo -m: ${rowText(matrix, `GPU${g.index}`)}`
        : "no topo -m row for this GPU",
      `source: ${g.source}`,
    ];
  }
  if (id.startsWith("nic")) {
    const c = model.nics[Number(id.slice(3))];
    if (c === undefined) return fallback;
    const label = model.links?.nics.find((l) => model.links!.nicNames[l] === c.name);
    return [
      `NIC${c.index} ${c.name} · ${nicRateLine(c)}${c.pci !== null ? ` · ${c.pci}` : ""}`,
      label !== undefined && rowText(matrix, label) !== ""
        ? `topo -m: ${rowText(matrix, label)}`
        : nicStatusLine(c, sharedBy),
      `source: ${c.source}`,
    ];
  }
  if (id.startsWith("numa")) {
    const d = model.domains.find((x) => `numa${x.id}` === id);
    if (d === undefined) return fallback;
    const dev = [
      ...model.gpus.filter((g) => g.numa === d.id).map((g) => `GPU${g.index}`),
      ...model.nics.filter((c) => c.numa === d.id).map((c) => `NIC${c.index}`),
      ...model.disks.filter((k) => k.numa === d.id).map((k) => k.name),
    ];
    return [
      `${model.domainsKnown ? `NUMA ${d.id}` : "All cores"} · ${d.cores} cores${d.memKb !== null ? ` · ${formatKb(d.memKb)} memory` : ""}`,
      dev.length > 0 ? `attached: ${dev.join(" ")}` : "no GPU, NIC or disk attached",
      `source: ${d.source}`,
    ];
  }
  if (id === "nvsw") {
    return [
      `NVSwitch · every GPU pair ${model.nvswitch?.label ?? ""}`,
      `${model.gpus.length} GPUs`,
      `source: ${model.gpus[0]?.source ?? ""}`,
    ];
  }
  return fallback;
}
