/**
 * Hover intent: what the pointer passes over is not shown until it is held, a change never comes
 * sooner than 100 ms after the last, and nothing changes while the camera moves.
 */
import { describe, expect, it } from "vitest";
import {
  HoverIntent,
  LINGER_MS,
  MIN_GAP_MS,
  SETTLE_FRESH_MS,
  SETTLE_NEXT_MS,
} from "@/lib/fabricHoverIntent";
import { fakeClock } from "./fakeClock";

function rig() {
  const clock = fakeClock();
  const changes: { at: number; shown: string | null }[] = [];
  const intent = new HoverIntent<string>(
    {
      same: (a, b) => a === b,
      thin: (t) => t.startsWith("p"),
      // "n…" targets are tiles side by side; "p…" are links.
      settle: (a, b) => (a.startsWith("n") && b.startsWith("n") ? SETTLE_NEXT_MS : SETTLE_FRESH_MS),
      change: (shown) => changes.push({ at: clock.now(), shown }),
    },
    clock,
  );
  return { clock, intent, changes };
}

describe("hover intent", () => {
  it("lights nothing while the pointer sweeps across 200 links", () => {
    const { clock, intent, changes } = rig();
    for (let i = 0; i < 200; i++) {
      intent.offer(`p${i}`);
      clock.advance(16);
    }
    intent.offer(null);
    clock.advance(1000);
    expect(changes).toEqual([]);
  });

  it("shows a target held long enough, then its neighbour sooner", () => {
    const { clock, intent, changes } = rig();
    intent.offer("n1");
    clock.advance(SETTLE_FRESH_MS - 1);
    expect(intent.shown).toBeNull();
    clock.advance(1);
    expect(intent.shown).toBe("n1");
    clock.advance(500);
    intent.offer("n2");
    clock.advance(SETTLE_NEXT_MS);
    expect(intent.shown).toBe("n2");
    clock.advance(500);
    intent.offer("p1");
    clock.advance(SETTLE_NEXT_MS);
    expect(intent.shown).toBe("n2");
    clock.advance(SETTLE_FRESH_MS);
    expect(changes.map((c) => c.shown)).toEqual(["n1", "n2", "p1"]);
  });

  it("keeps the target across a short gap and drops it after leaving", () => {
    const { clock, intent } = rig();
    intent.offer("n1");
    clock.advance(200);
    intent.offer(null);
    clock.advance(LINGER_MS - 10);
    intent.offer("n1");
    clock.advance(500);
    expect(intent.shown).toBe("n1");
    intent.offer(null);
    clock.advance(LINGER_MS);
    expect(intent.shown).toBeNull();
  });

  it("never changes twice within the minimum gap", () => {
    const { clock, intent, changes } = rig();
    for (let i = 0; i < 100; i++) {
      intent.offer(`n${Math.floor(i / 6)}`);
      clock.advance(16);
    }
    expect(changes.length).toBeGreaterThan(2);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i].at - changes[i - 1].at).toBeGreaterThanOrEqual(MIN_GAP_MS);
    }
  });

  it("waits for the pointer to rest on a link, however long it stays the nearest", () => {
    const { clock, intent, changes } = rig();
    for (let x = 0; x < 100; x++) {
      intent.offer("p1", { x: x * 3, y: 0 });
      clock.advance(40);
    }
    expect(changes).toEqual([]);
    intent.offer("p1", { x: 301, y: 0 });
    clock.advance(SETTLE_FRESH_MS);
    expect(intent.shown).toBe("p1");
  });

  it("changes nothing while held, and drops at once on reset", () => {
    const { clock, intent, changes } = rig();
    intent.offer("n1");
    clock.advance(200);
    intent.hold();
    intent.offer("n2");
    intent.offer(null);
    clock.advance(1000);
    expect(changes).toHaveLength(1);
    intent.release();
    intent.offer("n2");
    clock.advance(200);
    expect(intent.shown).toBe("n2");
    intent.reset();
    expect(intent.shown).toBeNull();
  });
});
