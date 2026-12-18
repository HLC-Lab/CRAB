// Small pure helpers shared by the config mapping (lib/config.ts), the flow
// diagram (lib/flow.ts) and the validation (lib/configValidate.ts). Kept free of Vue/IO. Types only are imported from
// config.ts, so there is no runtime cycle.

import type { LayoutDraft } from "@/lib/config";

/**
 * Whether the user has actually configured a layout. There is no explicit on/off
 * toggle: the `layout` key is emitted only when there is real content, so an
 * untouched editor leaves the config at the engine's default (each chain head gets
 * an even linear block). A group or any non-default option counts as content.
 */
export function hasLayout(l: LayoutDraft): boolean {
  if (l.groups.length) return true;
  if (l.orderSet || l.order !== "linear") return true;
  if (l.seed.trim() || l.stride.trim() || l.cores.trim() || l.strict !== "") return true;
  if (l.switches !== undefined || l.idleWait !== undefined) return true;
  return false;
}

/** Split a plain-text hosts field ("n1, n2" or "n1 n2") into host names. */
export function hostsList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A non-negative decimal number written out as digits ("4", "2.5"). */
export const isNumeric = (s: string) => /^[0-9]+(\.[0-9]+)?$/.test(s.trim());

/** Values of `order` the engine accepts (allocation/layout.py _ORDERS). */
export const LAYOUT_ORDERS = ["linear", "interleaved", "random"];

/** Values of `cores` the engine accepts (allocation/layout.py _CORES). */
export const CORES_MODES = ["disjoint", "shared"];

/** Launcher kinds the engine accepts (LAUNCHER_KINDS in core/execution/settings.py). */
export const LAUNCHER_KINDS = ["srun", "mpirun", "direct"];

/** An exact `{name}` token: a SbatchMan sweep variable that is substituted later. */
export const PLACEHOLDER = /^\{\w+\}$/;
