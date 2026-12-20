// Picks made on the fabric map, written into the author's layout draft. `layoutFromSelection.ts`
// turns node sets into a `layout` block; this file is the bookkeeping around it for the Layout
// pane: which groups were picked on a cluster and are still as the picker wrote them, how their
// labels live next to the labels the author typed, what happens to `switches`, and the one line
// the node picker shows from `crab validate`. Pure: no Vue, no store, no fetch.
//
// The memory of a pick is never saved into the config. A pick counts only while the group's four
// placement fields still equal what the picker wrote and the pick was made on the same remote;
// after a hand edit the group is the author's again and the next pick leaves it alone.

import type { LayoutPick, LayoutPickGroup, LayoutPreviewAnswer } from "@/api/types";
import { cloneLayout, type LayoutDraft, type LayoutGroupDraft } from "@/lib/config";
import type { FabricIndex } from "@/lib/fabricIndex";
import { leafNoun, pluralNoun, unitNoun } from "@/lib/fabricNames";
import { expandHostlist } from "@/lib/hostlist";
import { availableForms, layoutFromSets, type Form } from "@/lib/layoutFromSelection";

/** The four placement fields of a group, as text, the way the editor holds them. */
export interface Written {
  nodes: string;
  switch: string;
  within: string;
  hosts: string;
}

export interface PickRecord {
  remote: string;
  /** The picked host names, ascending in the fabric's node order. */
  hosts: string[];
  form: Form;
  written: Written;
  /** Plain sentences about this pick, shown under the group's row. */
  notes: string[];
}

function writtenOf(group: LayoutGroupDraft): Written {
  return { nodes: group.nodes, switch: group.switch, within: group.within, hosts: group.hosts };
}

function sameWritten(a: Written, b: Written): boolean {
  return (
    a.nodes === b.nodes && a.switch === b.switch && a.within === b.within && a.hosts === b.hosts
  );
}

/**
 * What the author session remembers about its picks, keyed by the group's draft object. `raw`
 * turns a reactive proxy into the object behind it (Vue's `toRaw`); plain objects need nothing.
 */
export class PickMemory {
  private picks = new WeakMap<object, PickRecord>();
  private switchJson = new WeakMap<object, string>();

  constructor(private raw: <T extends object>(value: T) => T = (value) => value) {}

  /** The pick of this group while the group is as the picker wrote it (and on this remote). */
  recordOf(group: LayoutGroupDraft, remote?: string): PickRecord | undefined {
    const record = this.picks.get(this.raw(group));
    if (record === undefined) return undefined;
    if (remote !== undefined && record.remote !== remote) return undefined;
    return sameWritten(record.written, writtenOf(group)) ? record : undefined;
  }

  /** The notes of the group's pick, empty once the group was edited by hand. */
  notesOf(group: LayoutGroupDraft): string[] {
    return this.recordOf(group)?.notes ?? [];
  }

  set(group: LayoutGroupDraft, record: PickRecord): void {
    this.picks.set(this.raw(group), record);
  }

  /** True while `layout.switches` is still exactly what the picker wrote there. */
  ownsSwitches(layout: LayoutDraft): boolean {
    const json = this.switchJson.get(this.raw(layout));
    return json !== undefined && JSON.stringify(layout.switches) === json;
  }

  setSwitches(layout: LayoutDraft, value: unknown | undefined): void {
    if (value === undefined) this.switchJson.delete(this.raw(layout));
    else this.switchJson.set(this.raw(layout), JSON.stringify(value));
  }
}

export interface PickArgs {
  index: FabricIndex;
  remote: string;
  /** The author's layout; read, never changed by `planPick`. */
  layout: LayoutDraft;
  memory: PickMemory;
  /** Position of the group in `layout.groups`. */
  target: number;
  /** Host names of the picked nodes. */
  nodes: string[];
  form: Form;
}

interface PickWrite {
  at: number;
  hosts: string[];
  form: Form;
  fields: Written;
  notes: string[];
}

export interface PickPlan {
  writes: PickWrite[];
  /** The rules to write, `clear` to remove the ones the picker wrote, or null to leave `switches`. */
  switches: { value: Record<string, unknown> } | "clear" | null;
}

interface Generated {
  groups: Record<string, { nodes: number; switch?: string; within?: string; hosts?: string[] }>;
  switches?: Record<string, { from: string; distance: string }>;
}

function nodesOfHosts(index: FabricIndex, hosts: string[]): number[] {
  const nodes: number[] = [];
  for (const host of hosts) {
    const node = index.indexOf.get(host);
    if (node !== undefined) nodes.push(node);
  }
  return [...new Set(nodes)].sort((a, b) => a - b);
}

function labelNumber(label: string): number {
  return Number(label.slice("switch".length));
}

/** Work out what picking `nodes` for one group writes, over every pick that is still valid. */
export function planPick(args: PickArgs): PickPlan {
  const { index, remote, layout, memory, target, form } = args;
  const names = layout.groups.map((group) => group.name.trim());
  if (names[target] === undefined) throw new Error("That group no longer exists.");
  if (names[target] === "") throw new Error("Give the group a name before choosing its nodes.");
  const picked: Array<{ at: number; nodes: number[]; form: Form }> = [];
  layout.groups.forEach((group, at) => {
    if (at === target) {
      picked.push({ at, nodes: nodesOfHosts(index, args.nodes), form });
      return;
    }
    const record = memory.recordOf(group, remote);
    if (record === undefined) return;
    const nodes = nodesOfHosts(index, record.hosts);
    if (nodes.length === 0 || !availableForms(index, nodes).includes(record.form)) return;
    picked.push({ at, nodes, form: record.form });
  });
  const seen = new Set<string>();
  for (const item of picked) {
    const name = names[item.at];
    if (seen.has(name)) {
      throw new Error(
        `Two groups have the same name, "${name}". Rename one before choosing nodes.`,
      );
    }
    seen.add(name);
  }

  const out = layoutFromSets(
    index,
    picked.map((item) => ({ name: names[item.at], nodes: item.nodes, form: item.form })),
  );
  const generated = out.layout as unknown as Generated;

  // A label that a group without a pick already uses moves to the next free `switchN`.
  const pickedAt = new Set(picked.map((item) => item.at));
  const used = new Set(
    layout.groups
      .filter((_, at) => !pickedAt.has(at))
      .map((group) => group.switch.trim())
      .filter((label) => label !== ""),
  );
  const labels = [
    ...new Set(
      Object.values(generated.groups)
        .map((entry) => entry.switch)
        .filter((label): label is string => label !== undefined),
    ),
  ].sort((a, b) => labelNumber(a) - labelNumber(b));
  const taken = new Set<string>([...used, ...labels]);
  const rename = new Map<string, string>();
  for (const label of labels) {
    if (!used.has(label)) continue;
    let n = 1;
    while (taken.has(`switch${n}`)) n++;
    rename.set(label, `switch${n}`);
    taken.add(`switch${n}`);
  }
  const renamed = (label: string): string => rename.get(label) ?? label;
  const renamedText = (text: string): string => text.replace(/switch\d+/g, renamed);

  const writes: PickWrite[] = picked.map((item) => {
    const entry = generated.groups[names[item.at]];
    return {
      at: item.at,
      hosts: item.nodes.map((node) => index.hosts[node]),
      form: item.form,
      fields: {
        nodes: String(entry.nodes),
        switch: entry.switch === undefined ? "" : renamed(entry.switch),
        within: entry.within ?? "",
        hosts: (entry.hosts ?? []).join(", "),
      },
      notes: [],
    };
  });

  // A note belongs to the group it names; a note about two switches belongs to the group of the
  // second one.
  for (const note of out.notes) {
    const own = writes.find((write) => note.startsWith(`Group "${names[write.at]}" `));
    if (own !== undefined) {
      own.notes.push(note);
      continue;
    }
    const mentioned = note.match(/switch\d+/g) ?? [];
    const last = mentioned.length > 0 ? renamed(mentioned[mentioned.length - 1]) : "";
    const owner = writes.find((write) => write.fields.switch === last) ?? writes[0];
    owner.notes.push(renamedText(note));
  }

  const rules: Record<string, unknown> = {};
  for (const [label, rule] of Object.entries(generated.switches ?? {})) {
    rules[renamed(label)] = { from: renamed(rule.from), distance: rule.distance };
  }
  let switches: PickPlan["switches"] = null;
  if (Object.keys(rules).length > 0) switches = { value: rules };
  else if (memory.ownsSwitches(layout)) switches = "clear";

  return { writes, switches };
}

/** Write a plan into a layout draft. Groups without a pick are not touched. */
export function applyPlan(layout: LayoutDraft, plan: PickPlan): void {
  for (const write of plan.writes) {
    const group = layout.groups[write.at];
    group.measure = "nodes";
    group.nodes = write.fields.nodes;
    group.share = "";
    group.switch = write.fields.switch;
    group.within = write.fields.within;
    group.hosts = write.fields.hosts;
  }
  if (plan.switches === "clear") layout.switches = undefined;
  else if (plan.switches !== null) layout.switches = plan.switches.value;
}

/**
 * Pick nodes for one group: write the plan into the layout and remember it. Throws, changing
 * nothing, when the picks cannot be written (two of them share a node, a group has no name).
 */
export function applyPick(args: PickArgs): PickPlan {
  const plan = planPick(args);
  applyPlan(args.layout, plan);
  for (const write of plan.writes) {
    args.memory.set(args.layout.groups[write.at], {
      remote: args.remote,
      hosts: write.hosts,
      form: write.form,
      written: { ...write.fields },
      notes: write.notes,
    });
  }
  if (plan.switches === "clear") args.memory.setSwitches(args.layout, undefined);
  else if (plan.switches !== null) args.memory.setSwitches(args.layout, plan.switches.value);
  return plan;
}

/** A copy of the layout with the pick applied: what the draft would be. Nothing is remembered. */
export function previewLayout(args: PickArgs): LayoutDraft {
  const plan = planPick(args);
  const copy = cloneLayout(args.layout);
  applyPlan(copy, plan);
  return copy;
}

// The preview line

export type PreviewState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "answer"; answer: LayoutPreviewAnswer }
  | { kind: "error"; message: string }
  | { kind: "conflict"; message: string };

export interface PreviewContext {
  form: Form;
  groupName: string;
  /** The fabric's name for its leaf level ("leaf"). */
  leafName: string;
  /** The fabric's name for the level above the leaves ("cell"), or null for a fabric without one. */
  unitName: string | null;
  /**
   * The ids of the fabric's cells. The engine answers the switch above each leaf, which for a leaf
   * straight under the top switch is the top switch itself: only ids in this set count as cells.
   * Without it every switch above counts.
   */
  cellIds?: ReadonlySet<string> | null;
  /** The fabric has no switches (see `hasNoSwitches`): the one group that holds every node is not counted. */
  noSwitches?: boolean;
}

/** The names the fabric gives its levels, with plain fallbacks. */
export function levelNames(
  index: FabricIndex,
  hint?: string | null,
): { leaf: string; unit: string | null } {
  const leaf = leafNoun(index);
  const unit = index.levels.length >= 3 ? unitNoun(index, hint) : null;
  return { leaf, unit };
}

/** A fabric with a single group (a torus, a flat lab) has no switches to choose between. */
export function hasNoSwitches(index: FabricIndex): boolean {
  return index.groups.length <= 1;
}

/** What the node picker calls one way of keeping a choice, in the fabric's own words. */
export function formLabel(form: Form, index: FabricIndex, hint?: string | null): string {
  switch (form) {
    case "leaf": {
      if (hasNoSwitches(index)) return hint === "torus" ? "On the torus" : "On this machine";
      const leaf = leafNoun(index);
      return `On one ${leaf === "leaf" ? "leaf switch" : leaf}`;
    }
    case "within":
      return `Within one ${levelNames(index, hint).unit ?? "group"}`;
    case "pin":
      return "These exact hosts";
    case "count":
      return "Count only (placement is dropped)";
  }
}

function counted(n: number, name: string): string {
  return `${n} ${n === 1 ? name : pluralNoun(name)}`;
}

/** "14:30" out of "2026-12-20T14:30:00+01:00": the cluster's own clock, not converted. */
function clockOf(iso: string): string {
  const match = iso.match(/T(\d{2}):(\d{2})/);
  return match === null ? iso : `${match[1]}:${match[2]}`;
}

function wouldRun(group: LayoutPickGroup, pick: LayoutPick, ctx: PreviewContext): string {
  let text = `Would run on ${counted(group.count, "node")}`;
  const leaves = ctx.noSwitches === true ? [] : (group.leaves ?? []);
  const cellIds = ctx.cellIds ?? null;
  const above = (group.above ?? []).filter((id) => cellIds === null || cellIds.has(id));
  if (leaves.length > 0) text += `, ${counted(leaves.length, ctx.leafName)}`;
  if (leaves.length > 0 && ctx.unitName !== null && above.length > 0) {
    text += ` in ${counted(above.length, ctx.unitName)}`;
  }
  const busy = pick.busy ?? {};
  const busyHere = expandHostlist(group.hosts).filter((host) => host in busy).length;
  if (busyHere === 0) text += ", all idle";
  else text += `, ${busyHere} busy`;
  if (pick.expected_start) text += `, expected start ${clockOf(pick.expected_start)}`;
  return text;
}

/** The one line under the form choice, from the state of the last `crab validate` call. */
export function previewLine(state: PreviewState, ctx: PreviewContext): string {
  switch (state.kind) {
    case "idle":
      return "";
    case "checking":
      return "Checking with crab validate…";
    case "conflict":
      return state.message;
    case "error":
      return `Preview failed: ${state.message}`;
    case "answer":
      break;
  }
  const answer = state.answer;
  const pick = answer.layout_pick;
  // A strict layout that cannot be met is itself one of validate's errors: its own reason reads
  // better than the generic line, so the pick is shown whenever it failed.
  const pickFailed = pick != null && (Boolean(pick.unavailable) || !pick.met);
  if (!answer.ok && !pickFailed) {
    return `The preview runs once the config has no errors. First: ${answer.errors?.[0] ?? "unknown"}`;
  }
  if (pick == null) {
    return ctx.form === "leaf" || ctx.form === "within"
      ? "No preset on this cluster's profile, so CRAB cannot preview the pick."
      : "";
  }
  // The engine says why in a sentence of its own (the switches or nodes could not be read, or the
  // site hides node details): shown as is, with a capital letter.
  if (pick.unavailable) return pick.unavailable.charAt(0).toUpperCase() + pick.unavailable.slice(1);
  if (!pick.met) {
    const reasons = (pick.reasons ?? []).join("; ");
    return reasons === "" ? "Not met" : `Not met: ${reasons}`;
  }
  const group = (pick.groups ?? []).find((entry) => entry.name === ctx.groupName);
  return group === undefined ? "" : wouldRun(group, pick, ctx);
}

export interface PreviewRunner<T> {
  /** Ask after the delay; a newer call or `cancel` drops the answer of an older one. */
  schedule(arg: T): void;
  cancel(): void;
}

/** How long the selection must stay still before the cluster is asked. */
export const PREVIEW_DELAY_MS = 800;

export function createPreviewRunner<T>(options: {
  delayMs?: number;
  run: (arg: T) => Promise<LayoutPreviewAnswer>;
  onChange: (state: PreviewState) => void;
}): PreviewRunner<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let serial = 0;
  function clear() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  return {
    schedule(arg) {
      clear();
      serial += 1;
      const mine = serial;
      options.onChange({ kind: "checking" });
      timer = setTimeout(async () => {
        timer = null;
        try {
          const answer = await options.run(arg);
          if (mine === serial) options.onChange({ kind: "answer", answer });
        } catch (e) {
          if (mine === serial) {
            options.onChange({
              kind: "error",
              message: e instanceof Error ? e.message : "the request failed",
            });
          }
        }
      }, options.delayMs ?? PREVIEW_DELAY_MS);
    },
    cancel() {
      clear();
      serial += 1;
    },
  };
}
