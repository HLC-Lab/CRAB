/** The part of the browser clipboard we use; a test passes a fake. */
export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

/**
 * Copy text to the clipboard. Never throws: a blocked, missing or failing clipboard (an
 * insecure origin, a denied permission) resolves false so the caller can fall back to
 * selecting the text for a manual Ctrl+C.
 */
export async function copyText(
  text: string,
  clipboard: ClipboardLike | undefined = globalThis.navigator?.clipboard,
): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** First words that make a piece of code in a notice a command. */
const COMMAND_WORDS = new Set(["sbatchman", "cd", "crab", "git", "source", "module"]);

/**
 * Whether a piece of code in a notice is a command worth a copy icon: it starts with "./" (a
 * script in the current folder) or its first word is a known command. A lone flag mentioned in
 * prose ("run it again without `--dry-run`") and a path (`configs/clusters.yaml`,
 * `site/gamma.env`) are not runnable, so they get no icon.
 */
export function isCopyableCommand(text: string): boolean {
  const t = text.trim();
  return t.startsWith("./") || COMMAND_WORDS.has(t.split(/\s+/)[0]);
}
