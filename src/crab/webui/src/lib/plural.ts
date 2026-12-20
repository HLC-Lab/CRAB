// A count with its noun in the right number: "1 node", "7,612 nodes".

/**
 * `n` with thousands grouped, then `noun` (or `plural` when `n` is not one). A numeric string is
 * a count too; anything else is shown as given, with the plural.
 */
export function countOf(n: number | string, noun: string, plural = `${noun}s`): string {
  const count = typeof n === "string" && n.trim() !== "" ? Number(n) : n;
  if (typeof count !== "number" || Number.isNaN(count)) return `${n} ${plural}`;
  return `${count.toLocaleString("en-US")} ${count === 1 ? noun : plural}`;
}
