import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compareHostNames, compressHostlist, expandHostlist } from "@/lib/hostlist";

// The same vector file the Python tests read (tests/test_hostlist.py): one source of truth.
const VECTOR_FILE = fileURLToPath(
  new URL("../../../../../tests/fixtures/hostlist_vectors.json", import.meta.url),
);
const VECTORS: Array<{ hosts: string[]; text: string }> = JSON.parse(
  readFileSync(VECTOR_FILE, "utf8"),
).cases;

// Same key as _natural_key in tests/test_hostlist.py: prefix, suffix, value, digit count.
const DIGITS = /^(.*?)(\d+)(\D*)$/;
function naturalKey(host: string): [string, string, number, number] {
  const match = DIGITS.exec(host);
  if (match === null) return [host, "", -1, 0];
  return [match[1], match[3], Number(match[2]), match[2].length];
}
function compareKeys(a: string, b: string): number {
  const x = naturalKey(a);
  const y = naturalKey(b);
  if (x[0] !== y[0]) return x[0] < y[0] ? -1 : 1;
  if (x[1] !== y[1]) return x[1] < y[1] ? -1 : 1;
  return x[2] - y[2] || x[3] - y[3];
}

describe("hostlist vectors", () => {
  it("has vectors to check", () => {
    expect(VECTORS.length).toBeGreaterThan(10);
  });

  VECTORS.forEach((vector, index) => {
    const label = `vector ${index} (${vector.text.slice(0, 40)})`;

    it(`${label}: hosts compress to the text`, () => {
      expect(compressHostlist(vector.hosts)).toBe(vector.text);
    });

    it(`${label}: expand(compress(hosts)) is the sorted unique hosts`, () => {
      const expected = [...new Set(vector.hosts)].sort(compareKeys);
      expect(expandHostlist(compressHostlist(vector.hosts))).toEqual(expected);
    });

    it(`${label}: compress(expand(text)) is the text`, () => {
      expect(compressHostlist(expandHostlist(vector.text))).toBe(vector.text);
    });
  });
});

describe("expandHostlist", () => {
  it("expands a single name", () => {
    expect(expandHostlist("gpu01")).toEqual(["gpu01"]);
  });

  it("splits top-level commas", () => {
    expect(expandHostlist("gpu01,node002")).toEqual(["gpu01", "node002"]);
  });

  it("keeps the zero padding of a range", () => {
    expect(expandHostlist("node[001-003]")).toEqual(["node001", "node002", "node003"]);
  });

  it("expands mixed ranges and singles", () => {
    expect(expandHostlist("node[001-003,007],gpu01,sw1[0100,0102]")).toEqual([
      "node001",
      "node002",
      "node003",
      "node007",
      "gpu01",
      "sw10100",
      "sw10102",
    ]);
  });

  it("expands multiple brackets", () => {
    expect(expandHostlist("rack[1-2]node[01-02]")).toEqual([
      "rack1node01",
      "rack1node02",
      "rack2node01",
      "rack2node02",
    ]);
  });

  it("expands a range with a step", () => {
    expect(expandHostlist("node[001-005:2]")).toEqual(["node001", "node003", "node005"]);
  });

  it("expands the empty string to nothing", () => {
    expect(expandHostlist("")).toEqual([]);
  });

  it("keeps the order given", () => {
    expect(expandHostlist("b[2-3],a1")).toEqual(["b2", "b3", "a1"]);
  });

  it("does not treat a comma inside brackets as a split", () => {
    expect(expandHostlist("n[1,3-4],m2")).toEqual(["n1", "n3", "n4", "m2"]);
  });

  it.each([
    ["descending range", "node[003-001]"],
    ["step 0", "node[001-005:0]"],
    ["unclosed bracket", "node[001"],
    ["stray closing bracket", "node001]"],
    ["empty bracket", "node[]"],
    ["trailing empty entry", "node[001-002],"],
    ["dangling open bracket", "node[001-002]["],
  ])("rejects %s", (_name, bad) => {
    expect(() => expandHostlist(bad)).toThrow(Error);
  });

  it("names the problem and the text in the error", () => {
    expect(() => expandHostlist("node[003-001]")).toThrow(/end is below start/);
    expect(() => expandHostlist("node[001")).toThrow(/unbalanced brackets/);
    expect(() => expandHostlist("a,,b")).toThrow(/empty entry/);
  });
});

describe("compressHostlist", () => {
  it("accepts any iterable of names", () => {
    expect(compressHostlist(new Set(["n2", "n1", "n3"]))).toBe("n[1-3]");
  });

  it.each(["", "node001,node002", "node[001]", "node001]"])("rejects the bad name %j", (bad) => {
    expect(() => compressHostlist(["ok01", bad])).toThrow(Error);
  });

  it("compresses a wide range", () => {
    const hosts = Array.from({ length: 3456 }, (_, i) => `node${String(i + 1).padStart(4, "0")}`);
    expect(compressHostlist(hosts)).toBe("node[0001-3456]");
  });

  it("round-trips a pseudo-random mix of names", () => {
    // Small linear congruential generator: deterministic, no dependency.
    let seed = 12345;
    const next = (limit: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    const prefixes = ["node", "gpu", "a1b", "rack-x", "sw"];
    const suffixes = ["", "-ib", "b"];
    const pads = [0, 2, 3, 4];
    const hosts: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const digits = String(next(120)).padStart(pads[next(pads.length)], "0");
      hosts.push(prefixes[next(prefixes.length)] + digits + suffixes[next(suffixes.length)]);
    }
    const expected = [...new Set(hosts)].sort(compareKeys);
    expect(expandHostlist(compressHostlist(hosts))).toEqual(expected);
  });

  it("compresses 50 000 names in time", () => {
    const hosts = Array.from({ length: 50_000 }, (_, i) => `node${String(i).padStart(5, "0")}`);
    // Best of three: the full gate runs many test files in parallel, so one run can be slowed
    // by other workers. Budget is 50 ms; 3x for slow CI.
    let best = Infinity;
    let result = "";
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      result = compressHostlist(hosts);
      best = Math.min(best, performance.now() - start);
    }
    expect(result).toBe("node[00000-49999]");
    expect(best).toBeLessThan(150);
  });
});

describe("compareHostNames", () => {
  it("orders digit runs by value", () => {
    expect(compareHostNames("node2", "node10")).toBeLessThan(0);
    expect(compareHostNames("node10", "node2")).toBeGreaterThan(0);
  });

  it("treats equal values as equal", () => {
    expect(compareHostNames("n1", "n01")).toBe(0);
    expect(compareHostNames("gpu", "gpu")).toBe(0);
  });

  it("orders text by code point and a shorter name first", () => {
    expect(compareHostNames("gpu1", "node1")).toBeLessThan(0);
    expect(compareHostNames("node", "node1")).toBeLessThan(0);
  });

  it("sorts like the natural order of the vectors", () => {
    const names = ["node10", "node2", "gpu1", "node1", "gpu10", "gpu2"];
    expect([...names].sort(compareHostNames)).toEqual([
      "gpu1",
      "gpu2",
      "gpu10",
      "node1",
      "node2",
      "node10",
    ]);
  });
});
