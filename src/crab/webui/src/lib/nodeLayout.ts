// The inside of one node: the node detail payload (`crab fabric --node`) turned into a model of the
// hardware, and the model turned into SVG geometry. Pure: no DOM, no fetch.
//
// Everything the payload does not say stays unknown in the model (a `null`, a `known: false`, a
// line in `missing`); the view shows it as missing and never as drawn fact. The payload's parts:
//   profile   Slurm's numbers (cpus, memory, gres)            source "slurm"
//   topology  the cluster preset's node type (numa, gpus...)   source "preset"
//   probe     what `crab probe` read on the node itself        source = `sources.probe`
//             (cpu, memory, gpu_info, gpu_links = `nvidia-smi topo -m`, gpus, nics, numa_cpulists)
//
// A node with no probe is described by the preset's documented `topology`, which carries the same
// keys for what the probe reads (`cpu`, `memory`, `gpu_info`, `gpu_links`, and `disks`): the model
// reads them through the same code, so a documented node is drawn like a probed one.

import type { NodeDetailAnswer } from "@/api/types";

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}
function objs(v: unknown): Obj[] {
  return Array.isArray(v) ? v.filter(isObj) : [];
}

/** `0-3,8,10-11` to the cpu numbers it names; a malformed piece is skipped. */
export function parseCpuList(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(",")) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (m === null) continue;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    for (let c = a; c <= b && c - a < 100000; c += 1) out.push(c);
  }
  return out;
}

/** A job on the node as the caller knows it (the queue store has the time left; the payload does not). */
/** One of the jobs on a node, as the node panel lists them. */
export interface NodeJobRow {
  id: string;
  name: string;
  user: string;
  /** Its job colour id on the map. */
  color: number;
  /** What it takes of the node ("2 GPUs"), or "". */
  share: string;
  timeLeft: string | null;
}

export interface NodeJobInfo {
  id: string;
  name: string;
  user?: string | null;
  timeLeft?: string | null;
}

// Formatting

export function formatRate(mbps: number | null): string {
  if (mbps === null) return "";
  return mbps >= 1000 ? `${Math.round((mbps / 1000) * 10) / 10} Gb/s` : `${mbps} Mb/s`;
}
export function formatKb(kb: number): string {
  const gb = kb / 1048576;
  return gb >= 1024 ? `${Math.round((gb / 1024) * 10) / 10} TB` : `${Math.round(gb)} GB`;
}
export function formatMib(mib: number): string {
  return `${Math.round(mib / 1024)} GB`;
}
/** `InfiniBand` to `IB`, `Ethernet` to `Eth`. */
export function layerName(layer: string | null): string {
  return layer === "InfiniBand" ? "IB" : layer === "Ethernet" ? "Eth" : (layer ?? "");
}
/** `4: ACTIVE` is up; `1: DOWN` and the like are not; no state is unknown. */
function portUp(state: string | null): boolean | null {
  if (state === null) return null;
  return /ACTIVE/i.test(state);
}
/** Width of one character of the 12 px mono face, in view units. */
export const CHAR_PX = 7.3;
/** Space kept clear on each side of a text inside a box. */
const TEXT_PAD = 12;
/** Cut a label to what fits `px` pixels of the 12 px mono face, with an ellipsis. */
export function fitText(text: string, px: number): string {
  const max = Math.max(3, Math.floor(px / CHAR_PX));
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
/** The width a box needs to show `text` whole: the text and the padding on both sides. */
export function textBoxWidth(text: string): number {
  return Math.ceil(text.length * CHAR_PX) + 2 * TEXT_PAD;
}

// The model

export interface DomainPart {
  id: number;
  /** Physical cores in the domain. */
  cores: number;
  cpuList: string;
  memKb: number | null;
  socket: number;
  source: string;
}
export interface SocketPart {
  id: number;
  /** Indices into `domains`. */
  domains: number[];
  cores: number;
}
export interface GpuPart {
  index: number;
  name: string | null;
  memMib: number | null;
  pci: string | null;
  numa: number | null;
  /** Where name and memory came from. */
  source: string;
}
export interface NicPort {
  dev: string;
  rateMbps: number | null;
  layer: string | null;
  up: boolean | null;
}
export interface NicPart {
  index: number;
  /** The card, e.g. `mlx5_0`; its ports are `mlx5_0:1`, `mlx5_0:2`. */
  name: string;
  ports: NicPort[];
  numa: number | null;
  pci: string | null;
  /** `PIX`, `PXB` when the matrix or preset says the card shares a PCIe switch with a GPU. */
  dist: string | null;
  /** GPUs on the same PCIe switch. */
  gpus: number[];
  /** False when no GPU/NIC matrix row says how the card relates to the GPUs. */
  known: boolean;
  /** The node has no GPUs, so there is nothing for the card to relate to. */
  gpuless: boolean;
  source: string;
}
export interface DiskPart {
  name: string;
  sizeGb: number | null;
  /** The NUMA domain the disk hangs off, or null when not said. */
  numa: number | null;
}
export interface NvPair {
  a: number;
  b: number;
  label: string;
}
export interface LinksTable {
  gpus: string[];
  nics: string[];
  nicNames: Record<string, string>;
  matrix: Record<string, Record<string, string>>;
  cpuAffinity: Record<string, string>;
  numaAffinity: Record<string, string>;
}
export interface NodeModel {
  host: string;
  state: string | null;
  job: { id: string; name: string; user: string | null } | null;
  cpuModel: string | null;
  threadsPerCore: number | null;
  totalMemKb: number | null;
  cpus: number | null;
  domains: DomainPart[];
  /** False when the NUMA layout is only a guess from the Slurm profile (one box of all cores). */
  domainsKnown: boolean;
  sockets: SocketPart[];
  gpus: GpuPart[];
  nics: NicPart[];
  /** Local disks; only a documented node lists them (the probe reads none yet). */
  disks: DiskPart[];
  nvPairs: NvPair[];
  nvswitch: { label: string } | null;
  /** The NVLink pairs exist but are too many to draw; the matrix has them. */
  nvOmitted: boolean;
  links: LinksTable | null;
  hasProbe: boolean;
  /** The facts are the site's description of the node, not measured: there is no probe. */
  documented: boolean;
  /** `sources.probe` of the payload (`probe-live`, `probe-cache-host`...), or null. */
  probeSource: string | null;
  probedAt: string | null;
  /** The node the probe was taken on, as it names itself. */
  probeHost: string | null;
  leaf: string | null;
  /** What is not known, each with its reason. */
  missing: string[];
  /** The backend's own notes. */
  notes: string[];
}

/** A group of all-NV pairs on more than this many GPUs is an NVSwitch, not a direct mesh. */
const DIRECT_MESH_MAX = 4;
/** More NVLink partners than this per GPU are listed in the matrix, not drawn. */
const MAX_PARTNERS = 4;

export function shortGpuName(name: string, dropMemory = false): string {
  const short = name.replace(/^NVIDIA\s+/i, "").replace(/^AMD\s+/i, "");
  return dropMemory ? short.replace(/[-\s]\d+\s?GB\b.*$/i, "") || short : short;
}

/** `Intel(R) Xeon(R) Platinum 8358 CPU @ 2.60GHz` to `Intel Xeon Platinum 8358 @ 2.60GHz`. */
export function shortCpuName(name: string | null): string | null {
  if (name === null) return null;
  return name
    .replace(/\((R|TM)\)/gi, "")
    .replace(/\sCPU\b/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The physical cores among a domain's logical cpus: the probe's `core_threads` when it has them,
 * else the preset's `physical` list for the domain, else the logical cpus over the threads per core.
 */
function coresIn(
  cpus: number[],
  probe: Obj | null,
  physical: string | null,
  threadsPerCore: number | null,
): number {
  const set = new Set(cpus);
  const threads = probe?.core_threads;
  if (Array.isArray(threads) && threads.length > 0) {
    let n = 0;
    for (const core of threads) {
      if (Array.isArray(core) && typeof core[0] === "number" && set.has(core[0])) n += 1;
    }
    return n;
  }
  if (physical !== null) return parseCpuList(physical).filter((c) => set.has(c)).length;
  if (threadsPerCore !== null && threadsPerCore > 1)
    return Math.round(cpus.length / threadsPerCore);
  return cpus.length;
}

function buildDomains(
  detail: NodeDetailAnswer,
  probe: Obj | null,
  facts: Obj | null,
  topo: Obj | null,
  probeSrc: string,
): { domains: DomainPart[]; known: boolean } {
  let lists: Obj | null = null;
  let source = probeSrc;
  if (probe !== null && isObj(probe.numa_cpulists) && Object.keys(probe.numa_cpulists).length > 0) {
    lists = probe.numa_cpulists;
  } else if (topo !== null && isObj(topo.numa) && Object.keys(topo.numa).length > 0) {
    lists = topo.numa;
    source = detail.sources?.probe === "documented" ? "documented" : "preset";
  }
  const cpu = facts !== null && isObj(facts.cpu) ? facts.cpu : null;
  const memory = facts !== null && isObj(facts.memory) ? facts.memory : null;
  const physical = topo !== null && isObj(topo.physical) ? topo.physical : null;
  const threadsPerCore = cpu !== null ? num(cpu.threads_per_core) : null;
  const numaKb = memory !== null && isObj(memory.numa_kb) ? memory.numa_kb : null;
  if (lists === null) {
    const total = detail.profile?.cpus ?? null;
    if (total === null) return { domains: [], known: false };
    const memMb = detail.profile?.memory_mb ?? null;
    return {
      domains: [
        {
          id: 0,
          cores: total,
          cpuList: `0-${total - 1}`,
          memKb: memMb === null ? null : memMb * 1024,
          socket: 0,
          source: "slurm",
        },
      ],
      known: false,
    };
  }
  const ids = Object.keys(lists)
    .map(Number)
    .filter((n) => Number.isInteger(n))
    .sort((a, b) => a - b);
  const sockets = cpu !== null && isObj(cpu.socket_cpulists) ? cpu.socket_cpulists : null;
  const socketCount = cpu !== null ? (num(cpu.sockets) ?? 1) : 1;
  const domains = ids.map((id, i): DomainPart => {
    const list = str(lists![String(id)]) ?? "";
    const cpus = parseCpuList(list);
    let socket = Math.floor((i * socketCount) / ids.length);
    if (sockets !== null && cpus.length > 0) {
      for (const [sid, text] of Object.entries(sockets)) {
        if (typeof text === "string" && parseCpuList(text).includes(cpus[0])) socket = Number(sid);
      }
    }
    return {
      id,
      cores: coresIn(
        cpus,
        probe,
        physical !== null ? str(physical[String(id)]) : null,
        threadsPerCore,
      ),
      cpuList: list,
      memKb: numaKb === null ? null : num(numaKb[String(id)]),
      socket,
      source,
    };
  });
  return { domains, known: true };
}

function buildLinks(facts: Obj | null): LinksTable | null {
  const raw = facts !== null && isObj(facts.gpu_links) ? facts.gpu_links : null;
  if (raw === null || !isObj(raw.matrix)) return null;
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const dict = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (isObj(v))
      for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
    return out;
  };
  const matrix: Record<string, Record<string, string>> = {};
  for (const [row, cells] of Object.entries(raw.matrix)) matrix[row] = dict(cells);
  return {
    gpus: strings(raw.gpus),
    nics: strings(raw.nics),
    nicNames: dict(raw.nic_names),
    matrix,
    cpuAffinity: dict(raw.cpu_affinity),
    numaAffinity: dict(raw.numa_affinity),
  };
}

function cell(links: LinksTable, a: string, b: string): string | null {
  return links.matrix[a]?.[b] ?? links.matrix[b]?.[a] ?? null;
}

function numaOrNull(v: unknown): number | null {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
}

/**
 * The backend's notes can name the node whose detail was fetched (the first node of a kind, or the
 * host a cached answer was probed on). When the model describes a different node, rewrite those
 * names so the panel never talks about another host: `host` when given, else "this node".
 */
export function normalizeNoteHosts(
  notes: readonly string[],
  host: string | null,
  knownHosts?: Iterable<string>,
  sourceHost?: string | null,
  probeHost?: string | null,
): string[] {
  if (notes.length === 0) return [];
  const names = new Set<string>();
  if (sourceHost) names.add(sourceHost);
  for (const h of knownHosts ?? []) if (h) names.add(h);
  if (host) names.delete(host);
  // Where a probe was taken is a fact of its own: the sheet says it too.
  if (probeHost) names.delete(probeHost);
  const replacement = host ?? "this node";
  // Whole words looked up in the set, not one pattern per host: a machine can have 100,000 of them.
  return notes.map((note) =>
    note.replace(/[\w.-]+/g, (word) => (names.has(word) ? replacement : word)),
  );
}

/** The same classes as `nvidia-smi topo -m`, from two PCI paths that share a root; null otherwise. */
function switchedBy(a: unknown, b: unknown): "PIX" | "PXB" | "apart" | null {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0) return null;
  let common = 0;
  while (common < Math.min(a.length, b.length) && a[common] === b[common]) common += 1;
  if (common <= 1) return "apart";
  const below = a.length - common - 1;
  return below === b.length - common - 1 && below <= 1 ? "PIX" : "PXB";
}

export function buildNodeModel(
  detail: NodeDetailAnswer,
  opts?: { leaf?: string | null; host?: string | null; hosts?: Iterable<string> },
): NodeModel {
  const probe = isObj(detail.probe) ? (detail.probe as Obj) : null;
  const topo = isObj(detail.topology) ? (detail.topology as Obj) : null;
  const probeSrc = detail.sources?.probe ?? "probe";
  const missing: string[] = [];
  // What the probe reads about the hardware (`cpu`, `memory`, `gpu_info`, `gpu_links`): the probe's
  // own node, or for a node with no probe the preset's documented `topology`, which has the same keys.
  const documentedOnly = probe === null && detail.sources?.probe === "documented";
  const facts = probe ?? topo;
  const links = buildLinks(facts);

  const { domains, known: domainsKnown } = buildDomains(detail, probe, facts, topo, probeSrc);
  const cpu = facts !== null && isObj(facts.cpu) ? facts.cpu : null;

  // Sockets: from the cpu block only.
  const sockets: SocketPart[] = [];
  if (cpu !== null && domainsKnown) {
    for (const [i, d] of domains.entries()) {
      let s = sockets.find((x) => x.id === d.socket);
      if (s === undefined) {
        s = { id: d.socket, domains: [], cores: 0 };
        sockets.push(s);
      }
      s.domains.push(i);
      s.cores += d.cores;
    }
    sockets.sort((a, b) => a.id - b.id);
  }

  // GPUs
  const info = objs(facts?.gpu_info);
  const pgpus = objs(probe?.gpus);
  const tgpus = objs(topo?.gpus);
  const count = Math.max(info.length, pgpus.length, tgpus.length, detail.profile?.gpus ?? 0);
  const gpus: GpuPart[] = [];
  for (let i = 0; i < count; i += 1) {
    const gi = info.find((g) => g.index === i) ?? info[i];
    const infoName = gi !== undefined ? str(gi.name) : null;
    // Slurm writes `quadro_rtx_6000`.
    const slurmName = detail.profile?.gpu_type?.replace(/_/g, " ").toUpperCase() ?? null;
    const affinity = links?.numaAffinity[`GPU${i}`];
    gpus.push({
      index: i,
      // The memory size has its own field: drop it from the name (`H100 80GB HBM3` is `H100`).
      name:
        infoName !== null
          ? shortGpuName(infoName, gi !== undefined && num(gi.memory_mib) !== null)
          : slurmName,
      memMib: gi !== undefined ? num(gi.memory_mib) : null,
      pci: (gi !== undefined ? str(gi.pci) : null) ?? str(pgpus[i]?.pci) ?? str(tgpus[i]?.pci),
      // `nvidia-smi topo -m` says which NUMA domain a GPU is nearest to; the sysfs reading in
      // `gpus` and the preset follow it.
      numa:
        (affinity !== undefined ? numaOrNull(Number(affinity)) : null) ??
        numaOrNull(pgpus[i]?.numa) ??
        numaOrNull(tgpus[i]?.numa),
      source: infoName !== null ? probeSrc : "slurm",
    });
  }

  // NICs, grouped into cards by the device name before the colon
  const nicRows = objs(probe?.nics);
  const nicSource = nicRows.length > 0 ? probeSrc : "preset";
  const rows = nicRows.length > 0 ? nicRows : objs(topo?.nics);
  const cards = new Map<string, NicPart>();
  for (const row of rows) {
    const dev = str(row.dev);
    if (dev === null) continue;
    const base = dev.split(":")[0];
    let card = cards.get(base);
    if (card === undefined) {
      card = {
        index: cards.size,
        name: base,
        ports: [],
        numa: numaOrNull(row.numa),
        pci: str(row.pci),
        dist: str(row.dist),
        gpus: [],
        known: false,
        gpuless: false,
        source: nicSource,
      };
      cards.set(base, card);
    }
    card.ports.push({
      dev,
      rateMbps: num(row.rate_mbps),
      layer: str(row.link_layer),
      up: portUp(str(row.state)),
    });
    // The preset names the nearest GPU and the distance; a matrix overrides it below.
    const near = num(row.near_gpu);
    const dist = str(row.dist);
    if (links === null && near !== null && (dist === "PIX" || dist === "PXB")) {
      if (!card.gpus.includes(near)) card.gpus.push(near);
      card.known = true;
      card.dist = dist;
    }
  }
  if (links !== null) {
    // A card the probe does not list but the matrix does still counts.
    for (const label of links.nics) {
      const name = links.nicNames[label];
      if (name !== undefined && !cards.has(name)) {
        cards.set(name, {
          index: cards.size,
          name,
          ports: [],
          numa: null,
          pci: null,
          dist: null,
          gpus: [],
          known: false,
          gpuless: false,
          source: probeSrc,
        });
      }
    }
    for (const card of cards.values()) {
      const label = links.nics.find((l) => links.nicNames[l] === card.name);
      if (label === undefined) continue;
      card.known = true;
      card.gpus = [];
      card.dist = null;
      // The card shares a switch with the closest GPUs only: PIX is closer than PXB.
      for (const level of ["PIX", "PXB"]) {
        card.gpus = gpus
          .filter((g) => cell(links, `GPU${g.index}`, label) === level)
          .map((g) => g.index);
        if (card.gpus.length > 0) {
          card.dist = level;
          break;
        }
      }
    }
  }
  const nics = [...cards.values()];
  // The PCI paths read on the node win over the matrix; a difference is said, never drawn mixed.
  const disputed: string[] = [];
  for (const card of nics) {
    const path = nicRows.find((r) => str(r.dev)?.split(":")[0] === card.name)?.pci_path;
    const found = gpus.map((g) => {
      const same = pgpus.find((p) => p.pci === g.pci) ?? pgpus[g.index];
      return { index: g.index, level: switchedBy(path, same?.pci_path) };
    });
    if (gpus.length === 0 || found.some((f) => f.level === null)) continue;
    const level = ["PIX", "PXB"].find((l) => found.some((f) => f.level === l)) ?? null;
    const joined = found.filter((f) => f.level === level).map((f) => f.index);
    if (card.known && joined.join() !== card.gpus.join()) disputed.push(card.name);
    card.gpus = joined;
    card.dist = level;
    card.known = true;
  }
  if (gpus.length === 0) for (const c of nics) c.gpuless = true;

  // NVLink
  let nvPairs: NvPair[] = [];
  let nvswitch: { label: string } | null = null;
  let nvOmitted = false;
  if (links !== null) {
    for (let a = 0; a < gpus.length; a += 1) {
      for (let b = a + 1; b < gpus.length; b += 1) {
        const kind = cell(links, `GPU${a}`, `GPU${b}`);
        if (kind !== null && /^NV\d+$/.test(kind)) nvPairs.push({ a, b, label: kind });
      }
    }
    const full = gpus.length > 1 && nvPairs.length === (gpus.length * (gpus.length - 1)) / 2;
    if (full && gpus.length > DIRECT_MESH_MAX && new Set(nvPairs.map((p) => p.label)).size === 1) {
      nvswitch = { label: nvPairs[0].label };
      nvPairs = [];
    } else {
      const partners = new Map<number, number>();
      for (const p of nvPairs) {
        partners.set(p.a, (partners.get(p.a) ?? 0) + 1);
        partners.set(p.b, (partners.get(p.b) ?? 0) + 1);
      }
      if ([...partners.values()].some((n) => n > MAX_PARTNERS)) {
        nvOmitted = true;
        nvPairs = [];
      }
    }
  }

  // Disks: only a description lists them
  const disks: DiskPart[] = objs(facts?.disks).flatMap((d) => {
    const name = str(d.name);
    return name === null ? [] : [{ name, sizeGb: num(d.size_gb), numa: numaOrNull(d.numa) }];
  });

  // What is missing, with the reason
  const hasProbe = probe !== null;
  const documented = documentedOnly;
  if (documented) {
    // Said once in the strip as "documented, not measured"; what the preset cannot know is named here.
    if (gpus.length > 0 && links === null) {
      missing.push("GPU links (NVLink, PCIe distance between GPUs) are not documented.");
    }
  } else if (!hasProbe) {
    missing.push(
      "No probe yet: run a job on this node, or run `crab probe --save` there. " +
        "Cores, memory and GPU counts below come from Slurm; NICs, NUMA domains and wiring are unknown.",
    );
  } else {
    if (gpus.length > 0 && links === null) {
      missing.push("GPU links unknown: the probe has no `nvidia-smi topo -m` data for this node.");
    }
    if (nics.length === 0)
      missing.push("NICs unknown: the probe found none, and the preset lists none.");
  }
  if (gpus.length > 0 && !hasProbe && !documented) {
    missing.push("GPU links and NUMA placement unknown without a probe.");
  }
  if (nvOmitted) {
    missing.push("Too many NVLink pairs to draw: see the matrix for the full table.");
  }

  const memory = facts !== null && isObj(facts.memory) ? facts.memory : null;
  const totalKb =
    memory !== null && num(memory.total_kb) !== null
      ? num(memory.total_kb)
      : detail.profile?.memory_mb != null
        ? detail.profile.memory_mb * 1024
        : null;

  return {
    host: detail.host,
    state: detail.state ?? null,
    job: detail.job ? { id: detail.job.id, name: detail.job.name, user: detail.job.user } : null,
    cpuModel: cpu !== null ? shortCpuName(str(cpu.model)) : null,
    threadsPerCore: cpu !== null ? num(cpu.threads_per_core) : null,
    totalMemKb: totalKb,
    cpus: detail.profile?.cpus ?? null,
    domains,
    domainsKnown,
    sockets,
    gpus,
    nics,
    disks,
    nvPairs,
    nvswitch,
    nvOmitted,
    links,
    hasProbe,
    documented: !hasProbe && topo !== null,
    probeSource: detail.sources?.probe ?? null,
    probedAt: detail.probed_at ?? null,
    probeHost: str(probe?.hostname),
    leaf: opts?.leaf ?? null,
    missing,
    notes: [
      ...normalizeNoteHosts(
        detail.notes ?? [],
        opts?.host ?? null,
        opts?.hosts,
        detail.host,
        str(probe?.hostname),
      ),
      ...(disputed.length > 0
        ? [
            `PCI paths and nvidia-smi disagree on the GPUs behind ${disputed.join(", ")}. The PCI paths are shown.`,
          ]
        : []),
    ],
  };
}

// The matrix

export interface MatrixRow {
  label: string;
  cells: string[];
  cpuAffinity: string | null;
  numaAffinity: string | null;
}
export interface MatrixView {
  labels: string[];
  rows: MatrixRow[];
  nicNames: Record<string, string>;
}

/** The raw `nvidia-smi topo -m` table, or null when the probe has none. */
export function matrixView(model: NodeModel): MatrixView | null {
  const links = model.links;
  if (links === null) return null;
  const labels = [...links.gpus, ...links.nics];
  const rows = labels.map((row): MatrixRow => {
    return {
      label: row,
      cells: labels.map((col) => (col === row ? "X" : (cell(links, row, col) ?? ""))),
      cpuAffinity: links.cpuAffinity[row] ?? null,
      numaAffinity: links.numaAffinity[row] ?? null,
    };
  });
  return { labels, rows, nicNames: links.nicNames };
}

// The lines a box says. The layout sizes the boxes from them, so they are built here.

/** A NIC's second line: its rate and layer, or why there is none. */
export function nicRateLine(c: NicPart): string {
  const p = c.ports[0];
  if (p === undefined || p.rateMbps === null)
    return c.ports.length > 0 ? "rate unknown" : "ports unknown";
  const count = c.ports.length > 1 ? `${c.ports.length} × ` : "";
  return `${count}${formatRate(p.rateMbps)} ${layerName(p.layer)}`.trim();
}
/** `0,1,2,3` to `GPU0-3`, `0,2` to `GPU0,2`. */
function gpuRange(list: number[]): string {
  const sorted = [...list].sort((a, b) => a - b);
  const consecutive = sorted.every((v, i) => i === 0 || v === sorted[i - 1] + 1);
  if (sorted.length > 2 && consecutive) return `GPU${sorted[0]}-${sorted[sorted.length - 1]}`;
  return `GPU${sorted.join(",")}`;
}
/** " · shared by 2 nodes" for a card more than one node uses (the preset's `node_links.shared_by`). */
export function sharedNote(shared: number | null | undefined): string {
  return shared != null && shared > 1 ? `shared by ${shared} nodes` : "";
}
/** A NIC's third line: ports down, or how it relates to the GPUs; `shared` adds who else uses the card. */
export function nicStatusLine(c: NicPart, shared?: number | null): string {
  const base = nicRelationLine(c);
  const note = sharedNote(shared);
  return note === "" ? base : base === "" ? note : `${base} · ${note}`;
}
function nicRelationLine(c: NicPart): string {
  const down = c.ports.filter((p) => p.up === false).length;
  if (down > 0) return `${down} port${down > 1 ? "s" : ""} down`;
  // A node with no GPUs has no wiring to say: the NUMA domain it hangs off is the fact.
  if (c.gpuless) return c.numa !== null ? `NUMA ${c.numa}` : "";
  if (!c.known) return "links unknown";
  if (c.gpus.length === 0) return "no GPU on its switch";
  return `${c.dist ?? "PIX"} · ${gpuRange(c.gpus)}`;
}
/** A GPU's second line: its name. */
export function gpuNameLine(g: GpuPart): string {
  return g.name ?? "GPU";
}
/** A GPU's third line: memory and NUMA domain, or why there is no more. */
export function gpuDetailLine(g: GpuPart, hasProbe: boolean, documented = false): string {
  if (!hasProbe && !documented) return "no probe yet";
  // The NUMA domain is the column the box sits in, so it is said only when it is not known.
  const bits: string[] = g.memMib !== null ? [formatMib(g.memMib)] : [];
  if (g.numa === null) bits.push("NUMA ?");
  return bits.join(" · ");
}

/** A disk chip's text: `nvme0n1 · 480 GB`. */
export function diskLabel(d: DiskPart): string {
  return d.sizeGb === null ? d.name : `${d.name} · ${formatGb(d.sizeGb)}`;
}
export function formatGb(gb: number): string {
  return gb >= 1000 ? `${Math.round((gb / 1000) * 10) / 10} TB` : `${Math.round(gb)} GB`;
}

// Geometry

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface GpuBox extends Box {
  index: number;
}
export interface NicBox extends Box {
  index: number;
}
export interface DomainBox extends Box {
  domain: number;
  /** The core grid: cell size, columns, rows, and where it starts. */
  grid: { size: number; cols: number; rows: number; x: number; y: number };
  memY: number;
  /** The memory bar's height, and the baseline of the box's header text. */
  memH: number;
  headY: number;
}
export interface DiskGeom {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The chip's text, e.g. `nvme0n1 · 480 GB`. */
  label: string;
  /** The NUMA domain it hangs off, or null when not said. */
  numa: number | null;
}
export interface GroupGeom {
  id: string;
  gpus: number[];
  nics: number[];
  /** The NUMA domain id the group hangs from, or null when unknown. */
  numa: number | null;
  junction: { x: number; y: number } | null;
}
export type LinkKind = "nvlink" | "switch" | "host" | "numa";
export interface LinkGeom {
  id: string;
  kind: LinkKind;
  path: string;
  /** Part ids the link joins; a group id stands for the PCIe switch. */
  ends: string[];
  label: string | null;
  /** Where the label goes; boxed on a line, plain beside a stub; null when there is none. */
  labelAt: { x: number; y: number; boxed: boolean } | null;
}
export interface StubGeom {
  id: string;
  ends: string[];
  /** The port's link layer: InfiniBand goes to the leaf bar, Ethernet to its own bar. */
  layer: "ib" | "eth" | "other";
  /** Where the cable's label sits (its text is centred on `x`). */
  labelY: number;
  x: number;
  y0: number;
  y1: number;
  label: string;
}
export interface SocketGeom {
  id: number;
  x0: number;
  x1: number;
  y: number;
  cores: number;
}
/** The leaf switch, drawn as a bar above the chassis, and the Ethernet bar when a port is Ethernet. */
export interface LeafBarGeom {
  leaf: Box;
  ethernet: Box[];
}
export interface NodeLayout {
  width: number;
  height: number;
  chassis: Box;
  nics: NicBox[];
  gpus: GpuBox[];
  domains: DomainBox[];
  groups: GroupGeom[];
  links: LinkGeom[];
  stubs: StubGeom[];
  /** Set with `layoutNode(model, { leafBar: true })`. */
  leafBar: LeafBarGeom | null;
  nvswitch: Box | null;
  /** The disks, drawn as chips on the chassis's lower edge. */
  disks: DiskGeom[];
  /** Said once when every NVLink pair has the same label. */
  nvNote: string | null;
  nvNoteAt: { x: number; y: number } | null;
  sockets: SocketGeom[];
  dividers: { x: number; y0: number; y1: number; cross: boolean }[];
  /** The link kinds drawn, for the key. */
  kinds: LinkKind[];
}

export function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The drawer is about this wide, so the 12 px labels are drawn at their own size. */
const VIEW_W = 1000;
const CX0 = 24;
const CX1 = VIEW_W - 24;
const SOCK_H = 22;
/** Least space between two NIC boxes of a row, and between the row's ends and the column's. */
const NIC_GAP = 12;
/** The leaf bar's own height. */
const LEAF_BAR_H = 26;
const LEAF_BAR_Y = 12;
const LEAF_BAR_MIN_W = 520;
/** An Ethernet port ends in a small box of its own between the leaf bar and the chassis. */
const ETH_BOX_W = 92;
const ETH_BOX_H = 22;
/** A disk is a chip on the chassis's lower edge, under the NUMA domain it hangs off. */
const DISK_H = 22;

/**
 * The vertical sizes of a node. `FULL` is the drawer's; `TIGHT` is the node level of the map
 * (`compact`), which has to fit the map's area without scrolling at 1440x900 with its text no
 * smaller than 11 px, so every gap is cut to what the lines need.
 */
const FULL = {
  /** Height of a GPU box, of a NIC box. */
  gh: 84,
  nh: 70,
  /** Padding in a NUMA box, its header row, the gaps around the core grid, the memory bar. */
  pad: 16,
  head: 22,
  gridTop: 12,
  gridBottom: 14,
  memh: 28,
  /** Space between the NIC row and the GPU row, between the GPU row and the sockets. */
  gapNg: 72,
  gapNsGpu: 44,
  /** Room above the chassis for the leaf bar and its cables, and the Ethernet box's top. */
  barRoom: 84,
  ethY: LEAF_BAR_Y + LEAF_BAR_H + 30,
  /** Stub length between the chassis's top and the NIC row. */
  nicUp: 40,
  /** The NUMA core grid's room, with and without GPUs. */
  gridGpu: 100,
  /** Below the last NUMA box inside the chassis, and below the chassis. */
  bot: 20,
  tail: 24,
  /** NVLink lanes: first lane (labelled, unlabelled), pitch (same), under the last lane, the note. */
  lane0: [28, 22],
  laneh: [25, 17],
  nvTail: 22,
  nvNote: 20,
  nvSwitchBar: 40,
  nvSwitchH: 78,
};
const TIGHT: typeof FULL = {
  gh: 72,
  nh: 66,
  pad: 10,
  head: 18,
  gridTop: 6,
  gridBottom: 6,
  memh: 26,
  gapNg: 42,
  gapNsGpu: 26,
  barRoom: 52,
  ethY: LEAF_BAR_Y + LEAF_BAR_H + 22,
  nicUp: 22,
  gridGpu: 40,
  bot: 12,
  tail: 12,
  lane0: [24, 18],
  laneh: [21, 14],
  nvTail: 12,
  nvNote: 18,
  nvSwitchBar: 28,
  nvSwitchH: 62,
};

function gridFor(n: number, w: number, h: number, cap: number) {
  let best: { rows: number; cols: number; size: number } | null = null;
  for (let rows = 1; rows <= Math.max(1, n); rows += 1) {
    const cols = Math.ceil(Math.max(1, n) / rows);
    const size = Math.floor(
      Math.min((w - 3 * (cols - 1)) / cols, (h - 3 * (rows - 1)) / rows, cap),
    );
    if (size < 6) continue;
    if (best === null || size > best.size) best = { rows, cols, size };
  }
  return best ?? { rows: 1, cols: Math.max(1, n), size: 6 };
}

interface Group {
  gpus: number[];
  nics: number[];
  col: number;
  w: number;
  x: number;
  cx: number;
  /** The free space left of the group in its column. */
  gap: number;
}

export function layoutNode(
  model: NodeModel,
  opts?: { leafBar?: boolean; compact?: boolean; sharedBy?: number | null },
): NodeLayout {
  const K = opts?.compact === true ? TIGHT : FULL;
  const { gh: GH, nh: NH, pad: PAD, head: HEAD, memh: MEMH, gapNg: GAP_NG, bot: BOT } = K;
  const domains = model.domains;
  const n = Math.max(1, domains.length);
  const hasG = model.gpus.length > 0;
  const hasNic = model.nics.length > 0;
  const socketOfCol = (i: number) => domains[i]?.socket ?? 0;
  const gapAfter = (i: number) => (socketOfCol(i) === socketOfCol(i + 1) ? 20 : 44);
  let gapSum = 0;
  for (let i = 0; i < n - 1; i += 1) gapSum += gapAfter(i);
  const AX0 = CX0 + 24;
  const AX1 = CX1 - 24;
  const colW = (AX1 - AX0 - gapSum) / n;
  const cols: { x: number; cx: number }[] = [];
  {
    let x = AX0;
    for (let i = 0; i < n; i += 1) {
      cols.push({ x, cx: x + colW / 2 });
      x += colW + (i < n - 1 ? gapAfter(i) : 0);
    }
  }
  const colOf = (numa: number | null): number => {
    if (numa === null) return 0;
    const i = domains.findIndex((d) => d.id === numa);
    return i < 0 ? 0 : i;
  };

  // Groups: devices that share one PCIe switch (a NIC with the GPUs it is PIX/PXB to).
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  model.gpus.forEach((g) => parent.set(`gpu${g.index}`, `gpu${g.index}`));
  model.nics.forEach((c) => parent.set(`nic${c.index}`, `nic${c.index}`));
  for (const c of model.nics) {
    for (const g of c.gpus) {
      if (parent.has(`gpu${g}`)) parent.set(find(`nic${c.index}`), find(`gpu${g}`));
    }
  }
  const byRoot = new Map<string, Group>();
  const order: Group[] = [];
  const addTo = (id: string, isGpu: boolean) => {
    const root = find(id);
    let g = byRoot.get(root);
    if (g === undefined) {
      g = { gpus: [], nics: [], col: 0, w: 0, x: 0, cx: 0, gap: 24 };
      byRoot.set(root, g);
      order.push(g);
    }
    if (isGpu) g.gpus.push(Number(id.slice(3)));
    else g.nics.push(Number(id.slice(3)));
  };
  model.gpus.forEach((g) => addTo(`gpu${g.index}`, true));
  model.nics.forEach((c) => addTo(`nic${c.index}`, false));
  // A group sits in the column of its first GPU, else of its first NIC.
  for (const g of order) {
    g.col =
      g.gpus.length > 0 ? colOf(model.gpus[g.gpus[0]].numa) : colOf(model.nics[g.nics[0]].numa);
  }
  order.sort(
    (a, b) => a.col - b.col || (a.gpus[0] ?? 1000 + a.nics[0]) - (b.gpus[0] ?? 1000 + b.nics[0]),
  );

  // Sizes. The GPU row and the NIC row are sized apart: a card that shares no switch with a GPU
  // (a lone NIC) takes room in the NIC row only. Every box is first sized to show its lines whole;
  // when no size fits the column, the boxes shrink and the view cuts the lines (last resort).
  let GW = 144;
  let GG = 90;
  let pitch = 96;
  const gpuNeed = model.gpus.reduce(
    (a, g) =>
      Math.max(
        a,
        textBoxWidth(gpuNameLine(g)),
        textBoxWidth(gpuDetailLine(g, model.hasProbe, model.documented)),
        textBoxWidth(`GPU${g.index}`),
      ),
    0,
  );
  const nicNeed = (c: NicPart) =>
    Math.max(textBoxWidth(nicRateLine(c)), textBoxWidth(nicStatusLine(c, opts?.sharedBy)));
  let whole = true;
  const nicWidth = (c: NicPart) => Math.max(whole ? nicNeed(c) : GW, c.ports.length * pitch + 8);
  /** The width of a group's GPU boxes side by side; a group without GPUs has none. */
  const sizeOf = (g: Group) =>
    g.gpus.length > 0 ? g.gpus.length * GW + (g.gpus.length - 1) * GG : 0;
  const fits = () => {
    for (let c = 0; c < n; c += 1) {
      const gs = order.filter((g) => g.col === c && g.gpus.length > 0);
      if (gs.length > 0 && gs.reduce((a, g) => a + sizeOf(g), 0) + (gs.length + 1) * 24 > colW) {
        return false;
      }
    }
    // The NIC row is packed across the whole chassis, not column by column: a node whose cards
    // crowd one NUMA domain (three cards under one socket half) still shows every line whole.
    if (model.nics.length > 0) {
      const total = model.nics.reduce((a, c2) => a + nicWidth(c2), 0);
      if (total + (model.nics.length + 1) * NIC_GAP > AX1 - AX0) return false;
    }
    return true;
  };
  const GPU_WIDTHS = [144, 132, 120, 108, 96, 88, 80, 72, 64];
  const search = (widths: number[]): boolean => {
    for (const gw of widths) {
      for (const p of [96, 80, 64, 52, 44]) {
        for (const gg of [90, 64, 40, 24, 16]) {
          GW = gw;
          GG = gg;
          pitch = p;
          if (fits()) return true;
        }
      }
    }
    return false;
  };
  const wholeWidths = GPU_WIDTHS.filter((w) => w >= gpuNeed);
  if (wholeWidths.length === 0) wholeWidths.push(gpuNeed);
  if (!search(wholeWidths)) {
    whole = false;
    if (!search([144, 132, 120, 108, 96, 88, 80])) {
      GW = 80;
      GG = 16;
      pitch = 44;
    }
  }
  for (const g of order) g.w = sizeOf(g);

  // Place the groups that have GPUs evenly in their column.
  for (let c = 0; c < n; c += 1) {
    const gs = order.filter((g) => g.col === c && g.gpus.length > 0);
    const free = colW - gs.reduce((a, g) => a + g.w, 0);
    const gap = free / (gs.length + 1);
    let x = cols[c].x + gap;
    for (const g of gs) {
      g.gap = gap;
      g.x = x;
      g.cx = x + g.w / 2;
      x += g.w + gap;
    }
  }

  // NVLink geometry needs the GPU x positions: place the GPU and NIC boxes first (y later).
  const gpuBoxes: GpuBox[] = [];
  const nicBoxes: NicBox[] = [];
  for (const g of order) {
    g.gpus.forEach((gi, k) => {
      const cx = g.cx + (k - (g.gpus.length - 1) / 2) * (GW + GG);
      gpuBoxes[gi] = { id: `gpu${gi}`, index: gi, x: cx - GW / 2, y: 0, w: GW, h: GH };
    });
  }
  // The NIC row of a column: a card on a GPU switch sits over its group; the lone cards flank
  // them, half on the left and half on the right, so a lone card's dotted line to its NUMA box
  // runs down outside every GPU. A column with no GPU spreads its cards evenly.
  const nicSpace = new Map<number, { side: "left" | "right"; space: number }>();
  const slots: { i: number; w: number; want: number; side: "left" | "right" | null }[] = [];
  for (let c = 0; c < n; c += 1) {
    const gpuGroups = order.filter((g) => g.col === c && g.gpus.length > 0);
    const lone = order.filter((g) => g.col === c && g.gpus.length === 0).flatMap((g) => g.nics);
    const L = cols[c].x;
    const R = L + colW;
    const wOf = (i: number) => nicWidth(model.nics[i]);
    if (gpuGroups.length === 0) {
      const free = colW - lone.reduce((a, i) => a + wOf(i), 0);
      const gap = free / (lone.length + 1);
      let x = L + gap;
      for (const i of lone) {
        slots.push({ i, w: wOf(i), want: x, side: "left" });
        x += wOf(i) + gap;
      }
    } else {
      const nLeft = Math.floor(lone.length / 2);
      let x = L + NIC_GAP;
      for (const i of lone.slice(0, nLeft)) {
        slots.push({ i, w: wOf(i), want: x, side: "left" });
        x += wOf(i) + NIC_GAP;
      }
      for (const g of gpuGroups) {
        const total = g.nics.reduce((a, i) => a + wOf(i), 0) + (g.nics.length - 1) * NIC_GAP;
        let nx = g.cx - total / 2;
        for (const i of g.nics) {
          slots.push({ i, w: wOf(i), want: nx, side: null });
          nx += wOf(i) + NIC_GAP;
        }
      }
      const right = lone.slice(nLeft);
      let rx = R - NIC_GAP;
      const placed: typeof slots = [];
      for (const i of [...right].reverse()) {
        rx -= wOf(i);
        placed.unshift({ i, w: wOf(i), want: rx, side: "right" });
        rx -= NIC_GAP;
      }
      slots.push(...placed);
    }
  }
  // Pack the row across the chassis: keep each card near where it wants to be, in order,
  // `NIC_GAP` apart. A column with more cards than it has room for pushes its neighbours aside.
  {
    // Cards that cannot all sit where they want to merge into a run, and the run is centred on
    // the mean of its cards' wishes (then kept inside the chassis).
    const runs: { first: number; count: number; q: number; w: number; x: number }[] = [];
    slots.forEach((s, k) => {
      let run = { first: k, count: 1, q: s.want, w: s.w, x: 0 };
      for (;;) {
        run.x = Math.min(Math.max(run.q / run.count, AX0), AX1 - run.w);
        const prev = runs[runs.length - 1];
        if (prev === undefined || prev.x + prev.w + NIC_GAP <= run.x) break;
        prev.q += run.q - run.count * (prev.w + NIC_GAP);
        prev.count += run.count;
        prev.w += NIC_GAP + run.w;
        run = runs.pop()!;
      }
      runs.push(run);
    });
    const xs: number[] = [];
    for (const run of runs) {
      let x = run.x;
      for (let k = run.first; k < run.first + run.count; k += 1) {
        xs[k] = x;
        x += slots[k].w + NIC_GAP;
      }
    }
    slots.forEach((s, k) => {
      nicBoxes[s.i] = { id: `nic${s.i}`, index: s.i, x: xs[k], y: 0, w: s.w, h: NH };
      if (s.side === "left") {
        const prevEnd = k === 0 ? AX0 : xs[k - 1] + slots[k - 1].w;
        nicSpace.set(s.i, { side: "left", space: xs[k] - prevEnd });
      } else if (s.side === "right") {
        const nextStart = k === slots.length - 1 ? AX1 : xs[k + 1];
        nicSpace.set(s.i, { side: "right", space: nextStart - (xs[k] + s.w) });
      }
    });
  }
  const gx = (i: number) => gpuBoxes[i].x + GW / 2;

  // NVLinks under the GPU row: one arc per pair, from the bottom of one GPU to the bottom of the
  // other. A longer link goes deeper, so the arcs nest; arcs of an equal span share a depth and
  // cross once instead of running side by side. Each GPU spreads its ends, nearest partner
  // innermost, so arcs that leave the same GPU never cross each other.
  interface Arc {
    a: number;
    b: number;
    label: string;
    xa: number;
    xb: number;
    level: number;
  }
  const partners = model.gpus.map(() => [] as number[]);
  for (const p of model.nvPairs) {
    partners[p.a].push(p.b);
    partners[p.b].push(p.a);
  }
  const endX = (g: number, partner: number): number => {
    const left = partners[g].filter((j) => j < g).sort((a, b) => g - a - (g - b));
    const right = partners[g].filter((j) => j > g).sort((a, b) => b - g - (a - g));
    const list = [...left, ...right];
    const k = list.indexOf(partner);
    return gpuBoxes[g].x + 30 + ((GW - 30 - 12) * (k + 1)) / (list.length + 1);
  };
  const pairs: Arc[] = model.nvPairs.map((p) => ({
    a: p.a,
    b: p.b,
    label: p.label,
    xa: endX(p.a, p.b),
    xb: endX(p.b, p.a),
    level: 0,
  }));
  // The levels are the distinct spans present, shortest first.
  const spans = [...new Set(pairs.map((p) => p.b - p.a))].sort((x, y) => x - y);
  for (const p of pairs) p.level = spans.indexOf(p.b - p.a);
  const sameLabel = pairs.length > 0 && new Set(pairs.map((p) => p.label)).size === 1;
  const nvNote = sameLabel ? `${pairs[0].label} between every pair` : null;
  const showLabels = pairs.length > 0 && !sameLabel;
  const ARC0 = K.lane0[showLabels ? 0 : 1];
  const ARCH = K.laneh[showLabels ? 0 : 1];
  let nvH = 0;
  if (pairs.length > 0) {
    nvH = ARC0 + (spans.length - 1) * ARCH + K.nvTail + (nvNote !== null ? K.nvNote : 0);
  }
  if (model.nvswitch !== null) nvH = K.nvSwitchH;

  // Domain boxes
  const compact = opts?.compact === true;
  const gridH = hasG ? K.gridGpu : compact ? 120 : 220;
  const cap = hasG ? 30 : 42;
  const domBoxes: DomainBox[] = [];
  let maxBoxH = 0;
  const dgrids = (n === 1 && domains.length === 0 ? [] : domains).map((d) => {
    const g = gridFor(d.cores, colW - 2 * PAD, gridH, cap);
    const gw = g.cols * g.size + (g.cols - 1) * 3;
    const gh = g.rows * g.size + (g.rows - 1) * 3;
    const h = PAD + HEAD + K.gridTop + gh + K.gridBottom + MEMH + PAD;
    maxBoxH = Math.max(maxBoxH, h);
    return { g, gw, gh };
  });

  // Vertical stack
  // The node level draws the leaf switch as a bar over the chassis: room for it, above the cables.
  const bars = opts?.leafBar === true && hasNic;
  const CT = (hasNic ? 56 : 16) + (bars ? K.barRoom : 0);
  const nicY = CT + (hasNic ? K.nicUp : 0);
  const gpuY = hasNic ? nicY + NH + GAP_NG : CT + 40;
  const bandTop = hasG ? gpuY + GH : hasNic ? nicY + NH : CT;
  const bandBottom = hasG ? bandTop + nvH : bandTop;
  const GAP_NS = hasG ? K.gapNsGpu : hasNic ? (compact ? 56 : 90) : 24;
  const socketsKnown = model.sockets.length > 0;
  const sockY = bandBottom + GAP_NS;
  const boxTop = sockY + (socketsKnown ? SOCK_H : 0);
  const chassisBottom = boxTop + maxBoxH + BOT;

  nicBoxes.forEach((b) => (b.y = nicY));
  gpuBoxes.forEach((b) => (b.y = gpuY));
  domains.forEach((d, i) => {
    const { g, gw, gh } = dgrids[i];
    const x = cols[i].x;
    domBoxes.push({
      id: `numa${d.id}`,
      domain: d.id,
      x,
      y: boxTop,
      w: colW,
      h: maxBoxH,
      grid: {
        size: g.size,
        cols: g.cols,
        rows: g.rows,
        x: x + (colW - gw) / 2,
        y: boxTop + PAD + HEAD + K.gridTop,
      },
      memY: boxTop + maxBoxH - PAD - MEMH,
      memH: MEMH,
      headY: boxTop + PAD + 13,
    });
    void gh;
  });

  // Groups, their wires and uplinks
  const links: LinkGeom[] = [];
  const groups: GroupGeom[] = [];
  let linkN = 0;
  const addLink = (l: Omit<LinkGeom, "id">) => links.push({ id: `l${linkN++}`, ...l });
  const jy = nicY + NH + GAP_NG / 2;
  order.forEach((g, gi) => {
    const id = `grp${gi}`;
    const numa = g.gpus.length > 0 ? model.gpus[g.gpus[0]].numa : model.nics[g.nics[0]].numa;
    const dom = domBoxes[colOf(numa)];
    const sw = g.gpus.length > 0 && g.nics.length > 0;
    const left = Math.min(...g.gpus.map((i) => gpuBoxes[i].x), ...g.nics.map((i) => nicBoxes[i].x));
    const xUp = Math.max(dom?.x ?? left, left - Math.min(14, Math.max(0, g.gap) / 2));
    const geom: GroupGeom = {
      id,
      gpus: g.gpus,
      nics: g.nics,
      numa: numa !== null && domBoxes.length > 0 ? domains[colOf(numa)].id : null,
      junction: null,
    };
    groups.push(geom);
    const hasUp = geom.numa !== null;
    const numaId = hasUp ? `numa${geom.numa}` : null;
    if (sw) {
      const xs = [...g.gpus.map(gx), ...g.nics.map((i) => nicBoxes[i].x + nicBoxes[i].w / 2)];
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      geom.junction = { x: Math.min(x1, Math.max(x0, g.cx)), y: jy };
      if (x1 > x0)
        addLink({
          kind: "switch",
          path: `M${x0} ${jy}L${x1} ${jy}`,
          ends: [id],
          label: null,
          labelAt: null,
        });
      for (const i of g.nics) {
        const cx = nicBoxes[i].x + nicBoxes[i].w / 2;
        addLink({
          kind: "switch",
          path: `M${cx} ${nicY + NH}L${cx} ${jy}`,
          ends: [id, `nic${i}`],
          label: null,
          labelAt: null,
        });
      }
      for (const i of g.gpus) {
        addLink({
          kind: "switch",
          path: `M${gx(i)} ${jy}L${gx(i)} ${gpuY}`,
          ends: [id, `gpu${i}`],
          label: null,
          labelAt: null,
        });
      }
      if (hasUp) {
        addLink({
          kind: "switch",
          path: `M${x0} ${jy}L${xUp} ${jy}L${xUp} ${boxTop}`,
          ends: [id, numaId!],
          label: null,
          labelAt: null,
        });
      }
    } else if (hasUp) {
      // Alone on its host bridge: a dotted line from the left side down to the domain.
      const b = g.gpus.length > 0 ? gpuBoxes[g.gpus[0]] : nicBoxes[g.nics[0]];
      const my = b.y + b.h / 2;
      // A lone card on the right of its column leaves from its right side, so its line runs down
      // outside the GPUs; every other lone box leaves from its left side.
      const lone = g.gpus.length === 0 ? nicSpace.get(g.nics[0]) : undefined;
      let edge = b.x;
      let down = xUp;
      if (lone?.side === "right") {
        edge = b.x + b.w;
        down = Math.min(
          dom !== undefined ? dom.x + dom.w : Infinity,
          edge + Math.min(14, Math.max(0, lone.space) / 2),
        );
      } else if (lone !== undefined) {
        down = Math.max(dom?.x ?? b.x, b.x - Math.min(14, Math.max(0, lone.space) / 2));
      }
      addLink({
        kind: "host",
        path: `M${edge} ${my}L${down} ${my}L${down} ${boxTop}`,
        ends: [id, numaId!],
        label: null,
        labelAt: null,
      });
    }
  });
  // The group ids the parts belong to, for the link ends of the parts of a lone device.
  for (const l of links) {
    if (l.kind === "host") {
      const gid = l.ends[0];
      const g = groups.find((x) => x.id === gid)!;
      for (const i of g.gpus) l.ends.push(`gpu${i}`);
      for (const i of g.nics) l.ends.push(`nic${i}`);
    }
  }

  // Cross-NUMA links between neighbouring boxes
  for (let i = 0; i < domBoxes.length - 1; i += 1) {
    const a = domBoxes[i];
    const b = domBoxes[i + 1];
    const y = a.y + a.h / 2;
    addLink({
      kind: "numa",
      path: `M${a.x + a.w} ${y}L${b.x} ${y}`,
      ends: [a.id, b.id],
      label: null,
      labelAt: null,
    });
  }

  // NVLinks
  let nvswitch: Box | null = null;
  if (model.nvswitch !== null && model.gpus.length > 0) {
    const barY = gpuY + GH + K.nvSwitchBar;
    const xa = gpuBoxes[0].x;
    const xb = gpuBoxes[gpuBoxes.length - 1].x + GW;
    nvswitch = { id: "nvsw", x: xa, y: barY, w: xb - xa, h: 24 };
    for (const g of model.gpus) {
      const cx = gx(g.index);
      addLink({
        kind: "nvlink",
        path: `M${cx} ${gpuY + GH}L${cx} ${barY}`,
        ends: [`gpu${g.index}`, "nvsw"],
        label: model.nvswitch.label,
        labelAt: { x: cx + 10, y: gpuY + GH + 24, boxed: false },
      });
    }
  }
  for (const p of pairs) {
    const y0 = gpuY + GH;
    const depth = ARC0 + p.level * ARCH;
    // A cubic that leaves and enters straight down and bottoms out `depth` below the GPUs.
    const k = (depth * 4) / 3;
    const path = `M${p.xa} ${y0}C${p.xa} ${y0 + k} ${p.xb} ${y0 + k} ${p.xb} ${y0}`;
    addLink({
      kind: "nvlink",
      path,
      ends: [`gpu${p.a}`, `gpu${p.b}`],
      label: p.label,
      labelAt: showLabels ? { x: (p.xa + p.xb) / 2, y: y0 + depth, boxed: true } : null,
    });
  }

  // Stubs: one per NIC port, up to the leaf
  const stubs: StubGeom[] = [];
  // Every port goes to the node"s one leaf: the name is said once, on the first stub.
  let named = false;
  const barBottom = LEAF_BAR_Y + LEAF_BAR_H;
  for (const c of model.nics) {
    const b = nicBoxes[c.index];
    const ports = Math.max(1, c.ports.length);
    for (let k = 0; k < ports; k += 1) {
      const port = c.ports[k];
      const layer: StubGeom["layer"] =
        port?.layer === "InfiniBand" ? "ib" : port?.layer === "Ethernet" ? "eth" : "other";
      let label = model.leaf !== null && !named ? `→ ${model.leaf}` : "";
      if (bars) {
        // The node level labels each cable with its own rate and layer.
        const rate = port !== undefined ? formatRate(port.rateMbps) : "";
        label = `${rate} ${layerName(port?.layer ?? null)}`.trim();
        // A card several nodes use says so on its cable too (the Ethernet box has no such note).
        const shared = layer === "eth" ? "" : sharedNote(opts?.sharedBy);
        if (shared !== "") label = `${label} · ${shared}`;
      } else if (label !== "") named = true;
      // The node level draws an Ethernet port to a small Ethernet box of its own, never to the leaf.
      const y1 = !bars ? CT - 14 : layer === "eth" ? K.ethY + ETH_BOX_H : barBottom;
      stubs.push({
        id: `stub-nic${c.index}-${k}`,
        ends: [`nic${c.index}`],
        layer,
        x: b.x + b.w / 2 + (k - (ports - 1) / 2) * pitch,
        y0: b.y,
        y1,
        labelY: bars ? y1 + 18 : y1 - 12,
        label,
      });
    }
  }
  let leafBar: LeafBarGeom | null = null;
  if (bars) {
    const ib = stubs.filter((st) => st.layer !== "eth");
    const xs = ib.map((st) => st.x);
    let x0 = ib.length > 0 ? Math.max(CX0, Math.min(...xs) - 36) : CX0;
    let x1 = ib.length > 0 ? Math.min(CX1, Math.max(...xs) + 36) : CX1;
    // A bar for one cable is still wide enough for the switch's name and facts.
    if (x1 - x0 < LEAF_BAR_MIN_W) {
      x0 = Math.max(CX0, Math.min(x0, (x0 + x1) / 2 - LEAF_BAR_MIN_W / 2));
      x1 = Math.min(CX1, x0 + LEAF_BAR_MIN_W);
      x0 = Math.max(CX0, x1 - LEAF_BAR_MIN_W);
    }
    leafBar = {
      leaf: { id: "leafbar", x: x0, y: LEAF_BAR_Y, w: x1 - x0, h: LEAF_BAR_H },
      ethernet: stubs
        .filter((st) => st.layer === "eth")
        .map((st, i) => ({
          id: `ethbar${i}`,
          x: st.x - ETH_BOX_W / 2,
          y: K.ethY,
          w: ETH_BOX_W,
          h: ETH_BOX_H,
        })),
    };
  }

  const sockets: SocketGeom[] = model.sockets.map((s) => ({
    id: s.id,
    x0: cols[s.domains[0]].x,
    x1: cols[s.domains[s.domains.length - 1]].x + colW,
    y: sockY,
    cores: s.cores,
  }));
  const dividers = [];
  for (let i = 0; i < n - 1; i += 1) {
    dividers.push({
      x: cols[i].x + colW + gapAfter(i) / 2,
      y0: CT + 10,
      y1: (socketsKnown ? sockY : boxTop) - 8,
      cross: socketOfCol(i) !== socketOfCol(i + 1),
    });
  }

  const kinds: LinkKind[] = [];
  for (const k of ["nvlink", "switch", "host", "numa"] as LinkKind[]) {
    if (links.some((l) => l.kind === k)) kinds.push(k);
  }
  const chassis: Box = { id: "chassis", x: CX0, y: CT, w: CX1 - CX0, h: chassisBottom - CT };

  // Disks: a chip on the chassis's lower edge under the domain each one hangs off, side by side
  // when a domain has several.
  const disks: DiskGeom[] = [];
  const perDomain = new Map<number, number[]>();
  model.disks.forEach((d, i) => {
    const col = d.numa !== null && domains.some((x) => x.id === d.numa) ? colOf(d.numa) : n - 1;
    perDomain.set(col, [...(perDomain.get(col) ?? []), i]);
  });
  for (const [col, list] of perDomain) {
    const labels = list.map((i) => diskLabel(model.disks[i]));
    const widths = labels.map((l) => Math.min(colW - 16, textBoxWidth(l)));
    const total = widths.reduce((a, w) => a + w, 0) + (list.length - 1) * 8;
    let x = cols[col].x + (colW - total) / 2;
    list.forEach((i, k) => {
      disks.push({
        id: `disk${i}`,
        x,
        y: chassisBottom - DISK_H / 2,
        w: widths[k],
        h: DISK_H,
        label: labels[k],
        numa: model.disks[i].numa,
      });
      x += widths[k] + 8;
    });
  }
  disks.sort((a, b) => a.id.localeCompare(b.id));
  return {
    width: VIEW_W,
    height: chassisBottom + K.tail,
    chassis,
    nics: nicBoxes,
    gpus: gpuBoxes,
    domains: domBoxes,
    groups,
    links,
    stubs,
    leafBar,
    nvswitch,
    disks,
    nvNote,
    nvNoteAt: nvNote !== null ? { x: AX0 + 44, y: gpuY + GH + nvH - 8 } : null,
    sockets,
    dividers,
    kinds,
  };
}

// Hover

export interface Related {
  /** Parts drawn at full strength, the hovered one included. */
  hot: Set<string>;
  /** Parts drawn a little dimmed: NVLink partners. */
  soft: Set<string>;
  /** Ids of the links and stubs to light. */
  links: Set<string>;
}

/** What lights up when `id` (`gpu0`, `nic1`, `numa0`, `nvsw`) is hovered. */
export function relatedParts(layout: NodeLayout, id: string | null): Related {
  const hot = new Set<string>();
  const soft = new Set<string>();
  const lit = new Set<string>();
  if (id === null) return { hot, soft, links: lit };
  hot.add(id);
  const groupOf = (part: string) =>
    layout.groups.find(
      (g) => g.gpus.some((i) => `gpu${i}` === part) || g.nics.some((i) => `nic${i}` === part),
    );
  if (id.startsWith("gpu")) {
    const g = groupOf(id);
    if (g !== undefined) {
      hot.add(g.id);
      if (g.numa !== null) hot.add(`numa${g.numa}`);
      g.nics.forEach((i) => hot.add(`nic${i}`));
    }
    for (const l of layout.links) {
      if (l.kind !== "nvlink" || !l.ends.includes(id)) continue;
      for (const e of l.ends) {
        if (e === "nvsw") hot.add(e);
        else if (e !== id) soft.add(e);
      }
    }
    if (layout.nvswitch !== null) layout.gpus.forEach((b) => b.id !== id && soft.add(b.id));
  } else if (id.startsWith("nic")) {
    const g = groupOf(id);
    if (g !== undefined) {
      hot.add(g.id);
      if (g.numa !== null) hot.add(`numa${g.numa}`);
      g.gpus.forEach((i) => hot.add(`gpu${i}`));
    }
  } else if (id.startsWith("numa")) {
    for (const g of layout.groups) {
      if (`numa${g.numa}` !== id) continue;
      hot.add(g.id);
      g.gpus.forEach((i) => hot.add(`gpu${i}`));
      g.nics.forEach((i) => hot.add(`nic${i}`));
    }
  } else if (id === "nvsw") {
    layout.gpus.forEach((b) => soft.add(b.id));
  }
  const on = (ends: string[], kind: LinkKind | "stub") =>
    ends.every((e) => hot.has(e)) || (kind === "nvlink" && ends.includes(id));
  for (const l of layout.links) if (on(l.ends, l.kind)) lit.add(l.id);
  for (const s of layout.stubs) if (on(s.ends, "stub")) lit.add(s.id);
  return { hot, soft, links: lit };
}
