// What is wired to what inside one node, as a list of facts read from the node model. The map's
// drawing (lib/fabricSceneNode.ts) draws exactly this list: one wire per fact, and no wire that is
// not a fact. A part whose link is not known is listed as unlinked, never wired by guess.
// Element ids: `gpu{i}`, `nic{i}`, `disk{i}` (indices into the model's arrays), `numa{id}`,
// `socket{id}`, `sw{n}` (a PCIe switch), `nvsw`, `leaf` (the cable to the fabric) and `off`
// (a port that is not on this fabric). Pure: no DOM.

import { formatRate, layerName, type NodeModel } from "@/lib/nodeLayout";

export type WireKind = "cable" | "stub" | "pcie" | "nvlink" | "socket" | "disk";

export interface WiringFact {
  from: string;
  to: string;
  kind: WireKind;
  detail: string;
  /** The NIC port of a cable or stub. */
  port?: number;
  /** NVLink links of a GPU pair. */
  links?: number;
}

/** A PCIe switch: the NICs and GPUs that sit behind it (indices into the model's arrays). */
export interface SwitchGroup {
  id: string;
  nics: number[];
  gpus: number[];
}

export interface Wiring {
  facts: WiringFact[];
  switches: SwitchGroup[];
  /** Parts with no wire to a CPU domain: their link is not known. */
  unlinked: Set<string>;
}

/** NICs and GPUs joined by PIX or PXB, merged when they share a part. */
function switchGroups(model: NodeModel): SwitchGroup[] {
  const groups: SwitchGroup[] = [];
  model.nics.forEach((c, i) => {
    const gpus = c.gpus
      .map((index) => model.gpus.findIndex((g) => g.index === index))
      .filter((g) => g >= 0);
    if (gpus.length === 0) return;
    const hit = groups.filter((s) => s.gpus.some((g) => gpus.includes(g)));
    const merged: SwitchGroup = {
      id: "",
      nics: [...hit.flatMap((s) => s.nics), i],
      gpus: [...new Set([...hit.flatMap((s) => s.gpus), ...gpus])].sort((a, b) => a - b),
    };
    for (const s of hit) groups.splice(groups.indexOf(s), 1);
    groups.push(merged);
  });
  groups.sort((a, b) => a.gpus[0] - b.gpus[0]);
  return groups.map((s, n) => ({ ...s, id: `sw${n}` }));
}

/** The NUMA domain id of a part, when the node's domains are known and name it. */
export function domainOf(model: NodeModel, numa: number | null): number | null {
  if (!model.domainsKnown || numa === null) return null;
  return model.domains.some((d) => d.id === numa) ? numa : null;
}

/** `NV6` to 6. */
function linkCount(label: string): number {
  return Number(/\d+/.exec(label)?.[0] ?? 1);
}

/** NVLink 2 to 4 carry 50 GB/s per link (both directions); other generations are not claimed. */
const FIFTY_GB_LINKS = /\b(V100|A100|A800|H100|H200|H800)/;

export function nvLinkText(model: NodeModel, links: number): string {
  const bandwidth = FIFTY_GB_LINKS.test(model.gpus[0]?.name ?? "")
    ? `, ${links * 50} GB/s per pair`
    : "";
  return `${links} link${links === 1 ? "" : "s"}${bandwidth}`;
}

/** The link between sockets is named by the CPU's maker. */
export function socketLinkName(cpuModel: string | null): string {
  if (cpuModel === null) return "socket link";
  if (/intel|xeon/i.test(cpuModel)) return "UPI";
  if (/amd|epyc/i.test(cpuModel)) return "xGMI";
  return "socket link";
}

/**
 * The link layer of the node's high speed network: InfiniBand, or on a node with no InfiniBand
 * port, the Ethernet ports the probe lists (RDMA ones only). The engine counts cables by the same.
 */
export function fabricLayer(model: NodeModel): "InfiniBand" | "Ethernet" {
  const ib = model.nics.some((c) => c.ports.some((p) => p.layer === "InfiniBand"));
  return ib ? "InfiniBand" : "Ethernet";
}

export function nodeWiring(model: NodeModel): Wiring {
  const facts: WiringFact[] = [];
  const unlinked = new Set<string>();
  const switches = switchGroups(model);
  const fabric = fabricLayer(model);

  model.nics.forEach((c, i) => {
    c.ports.forEach((p, port) => {
      const onFabric = p.layer === fabric;
      const rate = [formatRate(p.rateMbps), p.layer ?? ""].join(" ").trim();
      facts.push({
        from: `nic${i}`,
        to: onFabric ? "leaf" : "off",
        kind: onFabric ? "cable" : "stub",
        detail: p.up === false ? `${rate || layerName(p.layer)} down`.trim() : rate,
        port,
      });
    });
    const sw = switches.find((s) => s.nics.includes(i));
    const domain = domainOf(model, c.numa);
    if (sw !== undefined) {
      facts.push({ from: `nic${i}`, to: sw.id, kind: "pcie", detail: c.dist ?? "PIX" });
    } else if (domain !== null) {
      facts.push({ from: `nic${i}`, to: `numa${domain}`, kind: "pcie", detail: "PCIe" });
    } else unlinked.add(`nic${i}`);
  });

  model.gpus.forEach((g, i) => {
    const sw = switches.find((s) => s.gpus.includes(i));
    if (sw !== undefined) {
      facts.push({ from: `gpu${i}`, to: sw.id, kind: "pcie", detail: "PCIe switch" });
    }
    const domain = domainOf(model, g.numa);
    if (domain !== null) {
      facts.push({ from: `gpu${i}`, to: `numa${domain}`, kind: "pcie", detail: "PCIe" });
    } else unlinked.add(`gpu${i}`);
  });

  if (model.nvswitch !== null) {
    const links = linkCount(model.nvswitch.label);
    model.gpus.forEach((_, i) => {
      facts.push({
        from: `gpu${i}`,
        to: "nvsw",
        kind: "nvlink",
        detail: model.nvswitch!.label,
        links,
      });
    });
  }
  for (const p of model.nvPairs) {
    const links = linkCount(p.label);
    facts.push({
      from: `gpu${p.a}`,
      to: `gpu${p.b}`,
      kind: "nvlink",
      detail: nvLinkText(model, links),
      links,
    });
  }

  for (let s = 1; s < model.sockets.length; s += 1) {
    facts.push({
      from: `socket${model.sockets[s - 1].id}`,
      to: `socket${model.sockets[s].id}`,
      kind: "socket",
      detail: socketLinkName(model.cpuModel),
    });
  }

  model.disks.forEach((d, i) => {
    const domain = domainOf(model, d.numa);
    if (domain !== null) {
      facts.push({ from: `disk${i}`, to: `numa${domain}`, kind: "disk", detail: "PCIe" });
    } else unlinked.add(`disk${i}`);
  });

  return { facts, switches, unlinked };
}
