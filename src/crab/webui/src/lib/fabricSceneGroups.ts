// The hardware classes of a small cluster's nodes: the scene map groups the nodes under one switch
// by what they are (GPUs, memory, cores) so a department cluster reads as a few labelled blocks
// instead of one grid. A class is a GPU count and type, a core count and a memory size rounded to
// the nearest size a machine is sold with, so 257566 MB and 257600 MB are one class. The classes
// are ordered GPU nodes first, then large-memory nodes, then the rest. Pure: no canvas, no Vue.

import { NO_PROFILE, type FabricIndex } from "@/lib/fabricIndex";
import { countOf } from "@/lib/plural";

export interface HardwareClass {
  gpus: number;
  gpuType: string | null;
  cpus: number | null;
  /** Memory in GB as the machine is sold (256 for 257566 MB), or null when unknown. */
  memoryGb: number | null;
  /** True for the class of nodes with no profile at all. */
  unknown: boolean;
}

export interface HardwareClasses {
  /** The classes in display order. */
  classes: HardwareClass[];
  /** Index into `classes` of each host (an index into `FabricIndex.hosts`). */
  classOfHost: Int16Array;
}

/** Memory sizes machines are sold with, in GB. */
const SIZES_GB = [
  8, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096,
];

/** Memory in GB as sold: the smallest standard size that holds it, if it is within 4% of it. */
export function memoryGbOf(memoryMb: number | null | undefined): number | null {
  if (memoryMb == null || !(memoryMb > 0)) return null;
  const gb = memoryMb / 1024;
  const size = SIZES_GB.find((s) => s >= gb);
  if (size !== undefined && gb >= size * 0.96) return size;
  return Math.max(1, Math.round(gb));
}

/** "256 GB", "1 TB", "1.5 TB". */
export function memoryText(gb: number): string {
  if (gb < 1024) return `${gb} GB`;
  const tb = gb / 1024;
  return `${Number.isInteger(tb) ? tb : tb.toFixed(1)} TB`;
}

const UPPER = new Set(["rtx", "gtx", "gpu", "nvl", "sxm", "pcie", "amd", "hbm"]);

/** "quadro_rtx_6000" as "Quadro RTX 6000", "tesla_v100" as "Tesla V100". */
export function gpuName(type: string | null): string {
  if (type == null || type === "") return "GPU";
  return type
    .split(/[_\s]+/)
    .filter((t) => t !== "")
    .map((t) => {
      if (/^\d+$/.test(t)) return t;
      if (UPPER.has(t.toLowerCase()) || (/\d/.test(t) && /[a-z]/i.test(t))) return t.toUpperCase();
      return t.charAt(0).toUpperCase() + t.slice(1);
    })
    .join(" ");
}

function key(c: HardwareClass): string {
  return `${c.gpus}|${c.gpuType ?? ""}|${c.cpus ?? ""}|${c.memoryGb ?? ""}|${c.unknown ? 1 : 0}`;
}

/** GPU nodes first (more GPUs first), then more memory, then more cores; unknown hardware last. */
function order(a: HardwareClass, b: HardwareClass): number {
  if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
  return (
    b.gpus - a.gpus ||
    (b.memoryGb ?? 0) - (a.memoryGb ?? 0) ||
    (b.cpus ?? 0) - (a.cpus ?? 0) ||
    (a.gpuType ?? "").localeCompare(b.gpuType ?? "")
  );
}

/** The hardware classes of the fabric's profiles, and the class of every host. */
export function hardwareClasses(index: FabricIndex): HardwareClasses {
  const byKey = new Map<string, HardwareClass>();
  const classKeyOfProfile = index.profiles.map((p) => {
    const c: HardwareClass = {
      gpus: p.gpus,
      gpuType: p.gpus > 0 ? (p.gpu_type ?? null) : null,
      cpus: p.cpus ?? null,
      memoryGb: memoryGbOf(p.memory_mb),
      unknown: false,
    };
    const k = key(c);
    if (!byKey.has(k)) byKey.set(k, c);
    return k;
  });
  let anyUnknown = false;
  for (let h = 0; h < index.hosts.length; h++) {
    if (index.profileOf[h] === NO_PROFILE) {
      anyUnknown = true;
      break;
    }
  }
  const unknown: HardwareClass = {
    gpus: 0,
    gpuType: null,
    cpus: null,
    memoryGb: null,
    unknown: true,
  };
  if (anyUnknown) byKey.set(key(unknown), unknown);
  const classes = [...byKey.values()].sort(order);
  const at = new Map(classes.map((c, i) => [key(c), i]));
  const classOfHost = new Int16Array(index.hosts.length);
  for (let h = 0; h < index.hosts.length; h++) {
    const p = index.profileOf[h];
    classOfHost[h] = at.get(p === NO_PROFILE ? key(unknown) : classKeyOfProfile[p]) ?? 0;
  }
  return { classes, classOfHost };
}

/** The pieces of a block's title, in order: GPUs, cores, memory, nodes. Unknown hardware has none but the count. */
export function hardwareParts(c: HardwareClass, nodes: number): string[] {
  const parts: string[] = [];
  if (c.unknown) parts.push("hardware not listed");
  if (c.gpus > 0) parts.push(`${c.gpus}× ${gpuName(c.gpuType)}`);
  if (c.cpus != null) parts.push(`${c.cpus} cores`);
  if (c.memoryGb != null) parts.push(memoryText(c.memoryGb));
  parts.push(countOf(nodes, "node"));
  return parts;
}

/** A block's title on one line: "2× Quadro RTX 6000 · 64 cores · 256 GB · 7 nodes". */
export function hardwareTitle(c: HardwareClass, nodes: number): string {
  return hardwareParts(c, nodes).join(" · ");
}
