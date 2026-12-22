/** A clock the tests move by hand, for what waits on timers. */
import type { Timers } from "@/lib/fabricSceneCache";

export interface FakeClock extends Timers {
  advance(ms: number): void;
}

export function fakeClock(): FakeClock {
  let now = 0;
  let next = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    set(fn, ms) {
      pending.set(++next, { at: now + ms, fn });
      return next;
    },
    clear: (handle) => void pending.delete(handle as number),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (due.length === 0) break;
        const [id, timer] = due[0];
        pending.delete(id);
        now = timer.at;
        timer.fn();
      }
      now = end;
    },
  };
}
