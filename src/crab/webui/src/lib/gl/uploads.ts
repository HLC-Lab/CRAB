// What makes the dynamic buffers stale. The painter asks once per frame; an upload happens only when
// a key differs from the last one seen, never because the camera moved.

export class Stale {
  private readonly seen = new Map<string, readonly unknown[]>();

  /** True the first time and whenever any part differs from the last call for `name`. */
  changed(name: string, parts: readonly unknown[]): boolean {
    const old = this.seen.get(name);
    this.seen.set(name, parts);
    return old === undefined || old.length !== parts.length || parts.some((p, i) => p !== old[i]);
  }

  clear(): void {
    this.seen.clear();
  }
}
