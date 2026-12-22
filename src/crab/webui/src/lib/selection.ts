// A fast node selection over a fixed node order: a bitset in a Uint32Array, kept outside Vue
// reactivity. A store watches `version`, which increments on every change, instead of the
// bitset. Index ranges are half-open `[start, end)`; a "mask" is an array-like of length n
// where a nonzero entry means the node is included.

import { compressHostlist, expandHostlist } from "@/lib/hostlist";

export type IndexRange = [number, number];
export type NodeMask = ArrayLike<number>;
export type SelectMode = "add" | "subtract" | "replace";
export type GroupState = "none" | "partial" | "all";

/** Most steps the undo history keeps. */
export const HISTORY_LIMIT = 100;

interface HistoryEntry {
  words: Uint32Array;
  label: string;
}

const WORD_BITS = 32;

function popcount(value: number): number {
  let v = value - ((value >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  v = (v + (v >>> 4)) & 0x0f0f0f0f;
  return Math.imul(v, 0x01010101) >>> 24;
}

/** Merge sorted node indices into half-open `[start, end)` ranges (repeats are ignored). */
export function rangesFromIndices(sorted: ArrayLike<number> & Iterable<number>): IndexRange[] {
  const ranges: IndexRange[] = [];
  for (const index of sorted) {
    const last = ranges[ranges.length - 1];
    if (last !== undefined && index < last[1]) continue;
    if (last !== undefined && index === last[1]) {
      last[1] = index + 1;
    } else {
      ranges.push([index, index + 1]);
    }
  }
  return ranges;
}

export class NodeSelection {
  /** Number of nodes the selection covers. */
  readonly size: number;
  /** Increments on every change to the selection, including undo and redo. */
  version = 0;

  private words: Uint32Array;
  private readonly undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly named = new Map<string, string>();
  private cachedCount = 0;
  private cachedCountVersion = -1;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 0) {
      throw new RangeError(`node count must be a non-negative integer, got ${size}`);
    }
    this.size = size;
    this.words = new Uint32Array(Math.ceil(size / WORD_BITS));
  }

  // Queries

  has(index: number): boolean {
    this.checkIndex(index);
    return (this.words[index >>> 5] & (1 << (index & 31))) !== 0;
  }

  /** Number of selected nodes. */
  count(): number {
    if (this.cachedCountVersion !== this.version) {
      let total = 0;
      for (let w = 0; w < this.words.length; w++) total += popcount(this.words[w]);
      this.cachedCount = total;
      this.cachedCountVersion = this.version;
    }
    return this.cachedCount;
  }

  /** Selected node indices, ascending. */
  indices(): number[] {
    const out: number[] = [];
    for (let w = 0; w < this.words.length; w++) {
      let word = this.words[w];
      while (word !== 0) {
        const low = word & -word;
        out.push(w * WORD_BITS + (31 - Math.clz32(low)));
        word ^= low;
      }
    }
    return out;
  }

  /** Number of selected nodes inside the given sorted `[start, end)` ranges. */
  countIn(ranges: ReadonlyArray<IndexRange>): number {
    let total = 0;
    for (const [start, end] of ranges) {
      this.checkRange(start, end);
      total += this.countRange(start, end);
    }
    return total;
  }

  /** `none`, `partial` or `all` for one group's ranges; a group without nodes is `none`. */
  groupState(ranges: ReadonlyArray<IndexRange>): GroupState {
    let total = 0;
    for (const [start, end] of ranges) total += end - start;
    const selected = this.countIn(ranges);
    if (selected === 0) return "none";
    return selected === total ? "all" : "partial";
  }

  // Changes (each takes an optional history label and is one undo step)

  add(indices: ArrayLike<number>, label = "add"): void {
    this.commit(label, () => this.setIndices(indices, 1));
  }

  subtract(indices: ArrayLike<number>, label = "subtract"): void {
    this.commit(label, () => this.setIndices(indices, 0));
  }

  toggle(indices: ArrayLike<number>, label = "toggle"): void {
    this.commit(label, () => this.toggleIndices(indices));
  }

  addRange(start: number, end: number, label = "add"): void {
    this.checkRange(start, end);
    this.commit(label, () => this.applyRange(start, end, "add"));
  }

  subtractRange(start: number, end: number, label = "subtract"): void {
    this.checkRange(start, end);
    this.commit(label, () => this.applyRange(start, end, "subtract"));
  }

  toggleRange(start: number, end: number, label = "toggle"): void {
    this.checkRange(start, end);
    this.commit(label, () => this.applyRange(start, end, "toggle"));
  }

  /** Flip the selection of the nodes inside `scope` and leave the others alone. */
  invertWithin(scope: NodeMask, label = "invert"): void {
    this.checkMask(scope);
    this.commit(label, () => {
      for (let i = 0; i < this.size; i++) {
        if (scope[i] !== 0) this.words[i >>> 5] ^= 1 << (i & 31);
      }
    });
  }

  /** Flip the selection of the nodes inside the given ranges. */
  invertWithinRanges(ranges: ReadonlyArray<IndexRange>, label = "invert"): void {
    for (const [start, end] of ranges) this.checkRange(start, end);
    this.commit(label, () => {
      for (const [start, end] of ranges) this.applyRange(start, end, "toggle");
    });
  }

  /** Apply a filter's mask: add its nodes, subtract them, or replace the selection with them. */
  selectMatching(mask: NodeMask, mode: SelectMode, label = "select matching"): void {
    this.checkMask(mask);
    this.commit(label, () => this.applyMask(mask, mode));
  }

  clear(label = "clear"): void {
    this.commit(label, () => this.words.fill(0));
  }

  selectAll(label = "select all"): void {
    this.commit(label, () => this.applyRange(0, this.size, "add"));
  }

  // History

  /** Undo the last change; false when there is nothing to undo. */
  undo(): boolean {
    const entry = this.undoStack.pop();
    if (entry === undefined) return false;
    this.redoStack.push({ words: this.words, label: entry.label });
    this.words = entry.words;
    this.version += 1;
    return true;
  }

  /** Redo the last undone change; false when there is nothing to redo. */
  redo(): boolean {
    const entry = this.redoStack.pop();
    if (entry === undefined) return false;
    this.undoStack.push({ words: this.words, label: entry.label });
    this.words = entry.words;
    this.version += 1;
    return true;
  }

  /** Label of the change `undo()` would revert, or null. */
  undoLabel(): string | null {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null;
  }

  /** Label of the change `redo()` would reapply, or null. */
  redoLabel(): string | null {
    return this.redoStack[this.redoStack.length - 1]?.label ?? null;
  }

  // Hostlist text

  /** The selected nodes as a Slurm hostlist; `names` is the node order the bits follow. */
  toHostlist(names: ReadonlyArray<string>): string {
    return compressHostlist(this.indices().map((index) => names[index]));
  }

  /** Apply a hostlist to the selection and return the names that are not nodes.
   *
   * Throws an Error for malformed text, before the selection changes.
   */
  fromHostlist(
    text: string,
    indexOf: (name: string) => number | undefined,
    mode: SelectMode = "replace",
    label = "hostlist",
  ): string[] {
    const known: number[] = [];
    const unknown: string[] = [];
    for (const name of expandHostlist(text)) {
      const index = indexOf(name);
      if (index === undefined) unknown.push(name);
      else known.push(index);
    }
    const mask = new Uint8Array(this.size);
    for (const index of known) {
      this.checkIndex(index);
      mask[index] = 1;
    }
    this.selectMatching(mask, mode, label);
    return unknown;
  }

  // Named selections, kept as hostlist text

  saveNamed(name: string, names: ReadonlyArray<string>): void {
    this.named.set(name, this.toHostlist(names));
  }

  /** Apply a saved selection; null when no selection has that name. */
  loadNamed(
    name: string,
    indexOf: (name: string) => number | undefined,
    mode: SelectMode = "replace",
  ): string[] | null {
    const text = this.named.get(name);
    if (text === undefined) return null;
    return this.fromHostlist(text, indexOf, mode, `load ${name}`);
  }

  namedText(name: string): string | undefined {
    return this.named.get(name);
  }

  namedNames(): string[] {
    return [...this.named.keys()];
  }

  deleteNamed(name: string): boolean {
    return this.named.delete(name);
  }

  // Internals

  /** Run `apply` on the bits; keep the change as one undo step if it altered anything. */
  private commit(label: string, apply: () => void): void {
    const before = this.words.slice();
    try {
      apply();
    } catch (error) {
      this.words.set(before);
      throw error;
    }
    if (this.sameWords(before)) return;
    this.undoStack.push({ words: before, label });
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.version += 1;
  }

  private sameWords(other: Uint32Array): boolean {
    for (let w = 0; w < other.length; w++) {
      if (this.words[w] !== other[w]) return false;
    }
    return true;
  }

  private setIndices(indices: ArrayLike<number>, bit: 0 | 1): void {
    for (let k = 0; k < indices.length; k++) {
      const index = indices[k];
      this.checkIndex(index);
      if (bit === 1) this.words[index >>> 5] |= 1 << (index & 31);
      else this.words[index >>> 5] &= ~(1 << (index & 31));
    }
  }

  private toggleIndices(indices: ArrayLike<number>): void {
    for (let k = 0; k < indices.length; k++) {
      const index = indices[k];
      this.checkIndex(index);
      this.words[index >>> 5] ^= 1 << (index & 31);
    }
  }

  private applyMask(mask: NodeMask, mode: SelectMode): void {
    if (mode === "replace") this.words.fill(0);
    for (let i = 0; i < this.size; i++) {
      if (mask[i] === 0) continue;
      if (mode === "subtract") this.words[i >>> 5] &= ~(1 << (i & 31));
      else this.words[i >>> 5] |= 1 << (i & 31);
    }
  }

  /** Bits `start..end` of word `w`, as a mask. */
  private wordMask(w: number, start: number, end: number): number {
    const low = Math.max(start, w * WORD_BITS) - w * WORD_BITS;
    const high = Math.min(end, (w + 1) * WORD_BITS) - w * WORD_BITS;
    const width = high - low;
    if (width >= WORD_BITS) return 0xffffffff;
    return ((1 << width) - 1) << low;
  }

  private applyRange(start: number, end: number, op: "add" | "subtract" | "toggle"): void {
    if (start === end) return;
    const firstWord = start >>> 5;
    const lastWord = (end - 1) >>> 5;
    for (let w = firstWord; w <= lastWord; w++) {
      const mask = this.wordMask(w, start, end);
      if (op === "add") this.words[w] |= mask;
      else if (op === "subtract") this.words[w] &= ~mask;
      else this.words[w] ^= mask;
    }
  }

  private countRange(start: number, end: number): number {
    if (start === end) return 0;
    let total = 0;
    const lastWord = (end - 1) >>> 5;
    for (let w = start >>> 5; w <= lastWord; w++) {
      total += popcount(this.words[w] & this.wordMask(w, start, end));
    }
    return total;
  }

  private checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) {
      throw new RangeError(`node index ${index} is outside 0..${this.size - 1}`);
    }
  }

  private checkRange(start: number, end: number): void {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > this.size
    ) {
      throw new RangeError(`node range [${start}, ${end}) is outside 0..${this.size}`);
    }
  }

  private checkMask(mask: NodeMask): void {
    if (mask.length !== this.size) {
      throw new RangeError(`mask has ${mask.length} entries, expected ${this.size}`);
    }
  }
}
