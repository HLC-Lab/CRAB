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

/**
 * Whether a piece of code in a notice is a command worth a copy icon. A lone flag mentioned in
 * prose ("run it again without `--dry-run`") starts with "-" and is not runnable by itself.
 */
export function isCopyableCommand(text: string): boolean {
  const t = text.trim();
  return t !== "" && !t.startsWith("-");
}
