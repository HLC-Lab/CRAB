import {
  diskLabel,
  formatKb,
  formatMib,
  formatRate,
  layerName,
  nicStatusLine,
  shortCpuName,
  type NicPart,
  type NodeModel,
} from "@/lib/nodeLayout";
import { nvLinkText } from "@/lib/nodeWiring";

/** The node panel's facts, grouped by what they describe. */
export interface FactGroup {
  title: "CPU" | "Memory" | "GPUs" | "Network" | "Disks";
  rows: string[];
}

/** `4 × A100-SXM, 64 GB`; GPUs that differ get one row per kind. */
function gpuRows(m: NodeModel): string[] {
  const kinds = new Map<string, number>();
  for (const g of m.gpus) {
    const memory = g.memMib !== null ? `, ${formatMib(g.memMib)}` : "";
    const kind = `${g.name ?? "type unknown"}${memory}`;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  return [...kinds].map(([kind, n]) => `${n} × ${kind}`);
}

/** How the GPUs reach each other, said once; the matrix has every pair. */
function nvRows(m: NodeModel): string[] {
  if (m.nvswitch !== null) return [`NVSwitch: every GPU pair ${m.nvswitch.label}`];
  if (m.nvPairs.length === 0) return [];
  const links = m.nvPairs.map((p) => Number(p.label.slice(2)));
  const low = Math.min(...links);
  const high = Math.max(...links);
  if (low === high) return [`NVLink ${nvLinkText(m, low)}`];
  return [`NVLink ${low} to ${high} links per pair`];
}

function nicRow(c: NicPart, sharedBy: number | null | undefined): string {
  const port = c.ports[0];
  const bits = [c.name];
  if (port !== undefined) {
    const count = c.ports.length > 1 ? `${c.ports.length} × ` : "";
    bits.push(`${count}${formatRate(port.rateMbps) || "rate unknown"}`);
    bits.push(layerName(port.layer));
  }
  bits.push(nicStatusLine(c, sharedBy));
  if (c.numa !== null && !c.gpuless) bits.push(`NUMA ${c.numa}`);
  return bits.filter(Boolean).join(" · ");
}

export function factGroups(m: NodeModel, sharedBy?: number | null): FactGroup[] {
  const cpu = shortCpuName(m.cpuModel);
  const cores = m.sockets.reduce((sum, s) => sum + s.cores, 0);
  const sockets = m.sockets.length;
  const memory = m.domains.reduce((sum, d) => sum + (d.memKb ?? 0), 0);
  const perDomain = m.domainsKnown && m.domains.length > 1;
  const groups: FactGroup[] = [
    {
      title: "CPU",
      rows: [
        ...(cpu ? [cpu] : []),
        ...(sockets > 0 ? [`${sockets} socket${sockets > 1 ? "s" : ""}, ${cores} cores`] : []),
        ...(perDomain
          ? [`${m.domains.length} NUMA domains, ${m.domains.map((d) => d.cores).join(" + ")} cores`]
          : []),
      ],
    },
    { title: "Memory", rows: memory > 0 ? [formatKb(memory)] : [] },
    { title: "GPUs", rows: [...gpuRows(m), ...nvRows(m)] },
    { title: "Network", rows: m.nics.map((c) => nicRow(c, sharedBy)) },
    {
      title: "Disks",
      rows: m.disks.map((d) => `${diskLabel(d)}${d.numa !== null ? `, NUMA ${d.numa}` : ""}`),
    },
  ];
  return groups.filter((g) => g.rows.length > 0);
}
