// Expand and compress Slurm hostlist strings, exactly like the Python engine
// (src/crab/core/allocation/hostlist.py). Both sides are pinned by one shared vector file,
// tests/fixtures/hostlist_vectors.json, so they cannot drift.
//
// "node[001-003,007],gpu01" <-> ["node001", "node002", "node003", "node007", "gpu01"].
// Ranges keep the zero padding of their first number, commas only split entries outside
// brackets, and expansion keeps the order given.

// One host expression: text, a bracketed list, then more text (which may hold more brackets).
const BRACKET = /^([\s\S]*?)\[([^[\]]+)\]([\s\S]*)$/;
// A numeric range inside a bracket: "001-003", with an optional ":step".
const RANGE = /^(\d+)-(\d+)(?::(\d+))?$/;
// Digit runs, kept by split() so compareHostNames can compare them as numbers.
const DIGIT_RUNS = /(\d+)/;

function repr(text: string): string {
  return `'${text}'`;
}

function padded(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** Return the host names in a Slurm hostlist string, in the order given.
 *
 * Throws an Error if a bracket is unbalanced, a range is empty, descending or has a step
 * below 1, or a top-level entry is empty.
 */
export function expandHostlist(text: string): string[] {
  if (text === "") return [];
  const names: string[] = [];
  for (const entry of splitTopLevel(text)) {
    if (entry === "") throw new Error(`malformed hostlist ${repr(text)}: empty entry`);
    expandEntry(entry, names);
  }
  return names;
}

/** Split on commas that are not inside brackets. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth < 0) throw new Error(`malformed hostlist ${repr(text)}: unbalanced brackets`);
    } else if (char === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0) throw new Error(`malformed hostlist ${repr(text)}: unbalanced brackets`);
  parts.push(text.slice(start));
  return parts;
}

/** Expand the first bracket of one host expression, then recurse on the rest. */
function expandEntry(entry: string, out: string[]): void {
  const match = BRACKET.exec(entry);
  if (match === null) {
    if (entry.includes("[") || entry.includes("]")) {
      throw new Error(`malformed hostlist ${repr(entry)}: unbalanced brackets`);
    }
    out.push(entry);
    return;
  }
  const [, prefix, body, suffix] = match;
  for (const part of body.split(",")) {
    if (part === "") throw new Error(`malformed hostlist ${repr(entry)}: empty range`);
    expandPart(prefix, part, suffix, out);
  }
}

/** Expand one bracket item: a numeric range or a plain piece of the name. */
function expandPart(prefix: string, part: string, suffix: string, out: string[]): void {
  const match = RANGE.exec(part);
  if (match === null) {
    expandEntry(`${prefix}${part}${suffix}`, out);
    return;
  }
  const [, firstText, lastText, stepText] = match;
  const first = Number(firstText);
  const last = Number(lastText);
  const step = stepText === undefined ? 1 : Number(stepText);
  if (step < 1) {
    throw new Error(`malformed hostlist range ${repr(part)}: step must be at least 1`);
  }
  if (last < first) {
    throw new Error(`malformed hostlist range ${repr(part)}: end is below start`);
  }
  const width = firstText.length;
  // With no bracket left the names are done: a queue of thousands of jobs comes through here.
  const plain = !/[[\]]/.test(prefix + suffix);
  for (let value = first; value <= last; value += step) {
    const name = `${prefix}${padded(value, width)}${suffix}`;
    if (plain) out.push(name);
    else expandEntry(name, out);
  }
}

interface HostRecord {
  prefix: string;
  suffix: string;
  /** The last digit run's value, or -1 for a name without digits. */
  value: number;
  digits: string;
  host: string;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** Split a host name into its prefix, last run of digits, and suffix (no digits after the run). */
function splitHost(host: string): HostRecord {
  let suffixStart = host.length;
  while (suffixStart > 0 && !isDigit(host.charCodeAt(suffixStart - 1))) suffixStart -= 1;
  if (suffixStart === 0) return { prefix: host, suffix: "", value: -1, digits: "", host };
  let digitsStart = suffixStart;
  while (digitsStart > 0 && isDigit(host.charCodeAt(digitsStart - 1))) digitsStart -= 1;
  const digits = host.slice(digitsStart, suffixStart);
  return {
    prefix: host.slice(0, digitsStart),
    suffix: host.slice(suffixStart),
    value: Number(digits),
    digits,
    host,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRecords(a: HostRecord, b: HostRecord): number {
  return (
    compareText(a.prefix, b.prefix) ||
    compareText(a.suffix, b.suffix) ||
    a.value - b.value ||
    a.digits.length - b.digits.length
  );
}

/** Compress host names into a canonical Slurm hostlist string.
 *
 * Hosts with the same prefix and suffix share one bracket. Inside a group, a run starts at an
 * item whose digit text sets its zero-padding width; the next item joins when its value
 * follows on and its digit text equals the value formatted at that width. Output groups
 * follow prefix, suffix, value, then digit count; names without digits sort by their full
 * text. Duplicates are dropped; an empty input gives "".
 *
 * Throws an Error if a host name is empty or contains `,`, `[` or `]`.
 */
export function compressHostlist(hosts: Iterable<string>): string {
  const records: HostRecord[] = [];
  const seen = new Set<string>();
  for (const host of hosts) {
    if (host === "" || host.includes(",") || host.includes("[") || host.includes("]")) {
      throw new Error(`invalid host name ${repr(host)}`);
    }
    if (seen.has(host)) continue;
    seen.add(host);
    records.push(splitHost(host));
  }
  records.sort(compareRecords);
  const parts: string[] = [];
  let i = 0;
  while (i < records.length) {
    if (records[i].value === -1) {
      parts.push(records[i].host);
      i += 1;
      continue;
    }
    const { prefix, suffix } = records[i];
    const items: Array<[number, string]> = [];
    while (i < records.length && records[i].prefix === prefix && records[i].suffix === suffix) {
      items.push([records[i].value, records[i].digits]);
      i += 1;
    }
    parts.push(compressGroup(prefix, suffix, items));
  }
  return parts.join(",");
}

/** Compress the (value, digits) items sharing one prefix and suffix. */
function compressGroup(prefix: string, suffix: string, items: Array<[number, string]>): string {
  if (items.length === 1) return `${prefix}${items[0][1]}${suffix}`;
  const runs: string[] = [];
  let [startValue, startText] = items[0];
  let prevValue = startValue;
  let width = startText.length;
  for (let k = 1; k < items.length; k++) {
    const [value, digits] = items[k];
    if (value === prevValue + 1 && digits === padded(value, width)) {
      prevValue = value;
      continue;
    }
    runs.push(formatRun(startValue, startText, prevValue, width));
    startValue = value;
    startText = digits;
    prevValue = value;
    width = digits.length;
  }
  runs.push(formatRun(startValue, startText, prevValue, width));
  return `${prefix}[${runs.join(",")}]${suffix}`;
}

/** Format one run as its first text or `first-last` at the given width. */
function formatRun(start: number, first: string, end: number, width: number): string {
  if (start === end) return first;
  return `${first}-${padded(end, width)}`;
}

/** Compare two host names naturally: digit runs by value, so "node2" precedes "node10".
 *
 * Mirrors natural_key in the Python module: text pieces compare as text, digit runs as
 * numbers, a digit run sorts after text, and a shorter piece list sorts first.
 */
export function compareHostNames(a: string, b: string): number {
  const left = a.split(DIGIT_RUNS).filter((piece) => piece !== "");
  const right = b.split(DIGIT_RUNS).filter((piece) => piece !== "");
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) {
    const x = left[i];
    const y = right[i];
    const xIsNumber = /^\d/.test(x);
    const yIsNumber = /^\d/.test(y);
    if (xIsNumber !== yIsNumber) return xIsNumber ? 1 : -1;
    const order = xIsNumber ? Number(x) - Number(y) : compareText(x, y);
    if (order !== 0) return order < 0 ? -1 : 1;
  }
  return left.length - right.length;
}
