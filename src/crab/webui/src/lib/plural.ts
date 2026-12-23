// A count with its noun in the right number: "1 node", "7,612 nodes".

// One formatter for every number: `toLocaleString` makes a new one on each call, and the map
// labels and the jobs rail write hundreds of counts in a frame.
const grouped = new Intl.NumberFormat("en-US");

/** `n` with thousands grouped: "12,450". */
export function numberText(n: number): string {
  return grouped.format(n);
}

/**
 * `n` with thousands grouped, then `noun` (or `plural` when `n` is not one). A numeric string is
 * a count too; anything else is shown as given, with the plural.
 */
export function countOf(n: number | string, noun: string, plural = `${noun}s`): string {
  const count = typeof n === "string" && n.trim() !== "" ? Number(n) : n;
  if (typeof count !== "number" || Number.isNaN(count)) return `${n} ${plural}`;
  return `${numberText(count)} ${count === 1 ? noun : plural}`;
}
