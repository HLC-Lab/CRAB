import { describe, expect, it } from "vitest";
import { FACE_STEPS, faceOf, type FaceFacts } from "@/lib/stage/face";
import type { FacePart } from "@/lib/stage/types";

export function facts(over: Partial<FaceFacts> = {}): FaceFacts {
  return {
    name: "node6485",
    state: "allocated",
    job: {
      id: "1000128",
      name: "train_resnet_scaling",
      user: "alice",
      nodes: 65,
      elapsed: "4:18:35",
      limit: "1-00:00:00",
    },
    hardware: { sockets: 2, cores: 80, memGb: 512, gpus: 4, gpuName: "H100" },
    links: { rates: [200, 200, 200, 200] },
    sharedBy: null,
    ...over,
  };
}

type Text = Extract<FacePart, { type: "text" }>;
const texts = (parts: FacePart[]) => parts.filter((p): p is Text => p.type === "text");
const words = (parts: FacePart[]) => texts(parts).map((t) => t.text);

/** Every width a tile can have, from the smallest face to a very wide one. */
const WIDTHS = Array.from({ length: 140 }, (_, i) => 44 + i * 10);

describe("faceOf", () => {
  it("says more as the tile grows", () => {
    expect(words(faceOf(facts(), 44))).toEqual(["6485"]);
    expect(words(faceOf(facts(), 80))).toEqual(["node6485"]);
    const at120 = words(faceOf(facts(), 120)).join("|");
    expect(at120).toContain("node6485|allocated");
    expect(at120).toContain("1000128");
    expect(at120).toContain("alice");
    expect(at120).not.toContain("H100");
    const at170 = words(faceOf(facts(), 170)).join("|");
    expect(at170).toContain("1000128");
    expect(at170).toContain("4 × H100 · 512 GB");
    const at240 = words(faceOf(facts(), 240)).join("|");
    expect(at240).toContain("4 × 200 Gb/s");
    expect(at240).toContain("65 nodes");
    expect(at240).toContain("4:18:35 of 1-00:00:00");
  });

  it("drops the word job rather than cut the user's name", () => {
    const long = facts({ job: { ...facts().job!, user: "frank" } });
    expect(words(faceOf(long, 136))).toContain("1000128 · frank");
    expect(words(faceOf(long, 240)).join("|")).toContain("job 1000128 · frank");
  });

  it("keeps a long user name whole and lets the job number give way", () => {
    const long = facts({ job: { ...facts().job!, id: "1009838_13", user: "bartholomew" } });
    const written = words(faceOf(long, 128));
    expect(written).toContain("bartholomew");
    expect(written.join("|")).not.toContain("1009838_13 · bartholomew");
  });

  it("writes the name large and from the left", () => {
    const name = (width: number) => texts(faceOf(facts(), width))[0];
    for (const [width, px] of [
      [120, 16],
      [200, 20],
    ]) {
      const t = name(width);
      const tile = width / 1.6;
      expect(t.size * tile).toBeCloseTo(px, 5);
      expect(t.align).toBe("left");
    }
  });

  it("draws the hardware as blocks on a large tile, in place of the words", () => {
    const parts = faceOf(facts(), 600);
    const boxes = parts.filter((p) => p.type === "box").map((p) => p.id);
    expect(boxes).toEqual(expect.arrayContaining(["face:cpu1", "face:memory0", "face:gpu3"]));
    expect(boxes).toContain("face:link3");
    expect(words(parts)).toContain("GPU 3 · H100");
    expect(words(parts)).not.toContain("4 × H100 · 512 GB");
    for (const p of parts) {
      if (p.type !== "box") continue;
      expect(p.x + p.w).toBeLessThanOrEqual(1.001);
      expect(p.y + p.h).toBeLessThanOrEqual(1.001);
    }
  });

  it("keeps every text 11 px or more, inside the tile and clear of the lines around it", () => {
    for (const f of [facts(), facts({ job: null, state: null, hardware: null, links: null })]) {
      for (const tile of WIDTHS) {
        const h = tile / 1.6;
        const lines = texts(faceOf(f, tile)).map((t) => {
          const size = t.size * h;
          expect(size).toBeGreaterThanOrEqual(10.99);
          const mid = t.y * h;
          expect(mid - size / 2).toBeGreaterThanOrEqual(-0.5);
          expect(mid + size / 2).toBeLessThanOrEqual(h + 0.5);
          const wide = Math.min(t.max * tile, t.text.length * size * 0.5);
          const left = t.x * tile - (t.align === "center" ? wide / 2 : 0);
          return { top: mid - size / 2, bottom: mid + size / 2, left, right: left + wide };
        });
        lines.forEach((a, i) =>
          lines.slice(i + 1).forEach((b) => {
            const across = a.left < b.right - 1 && b.left < a.right - 1;
            expect(across && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5).toBe(false);
          }),
        );
      }
    }
  });

  it("hands back the same array for the same facts and size step", () => {
    const f = facts();
    const first = faceOf(f, 250);
    expect(faceOf(f, 300)).toBe(first);
    expect(faceOf(facts(), 260)).toBe(first);
    expect(faceOf(f, 400)).not.toBe(first);
  });

  it("draws 72 faces already seen in under a millisecond", () => {
    const leaf = Array.from({ length: 72 }, (_, i) => facts({ name: `node${1000 + i}` }));
    for (const step of FACE_STEPS) for (const f of leaf) faceOf(f, step.w);
    const spent: number[] = [];
    for (let run = 0; run < 20; run += 1) {
      const from = performance.now();
      for (const f of leaf) faceOf(f, 250);
      spent.push(performance.now() - from);
    }
    spent.sort((a, b) => a - b);
    expect(spent[10]).toBeLessThan(1);
  });
});
