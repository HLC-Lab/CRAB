/**
 * The job overlay: the queue turned into colour ids per node, the nodes of each job, the dominant
 * job per leaf, and the rail's sort, filters and search. Pure functions over the real cells23
 * fabric and its queue fixture, so every number below is checked against the fixture itself.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer, QueueJob } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { expandHostlist } from "@/lib/hostlist";
import {
  JOB_COLOR_COUNT,
  OTHER_COLOR,
  assignColors,
  buildHighlight,
  buildJobModel,
  highlightOf,
  jobAtNode,
  leafDominance,
  railRows,
  selectJob,
  waitText,
  type RailFilters,
} from "@/lib/jobOverlay";
import { NodeSelection } from "@/lib/selection";

function fixture<T>(name: string): T {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const index = buildFabricIndex(fixture<{ fabric: Fabric }>("cells23.json").fabric);
const queue = fixture<QueueAnswer>("cells23.queue.json");
const NONE: RailFilters = { mine: false, crab: false, running: false, pending: false };

describe("assignColors", () => {
  it("gives the biggest jobs the palette and the rest 'other', whatever the order of the queue", () => {
    const jobs = queue.running ?? [];
    const a = assignColors(jobs);
    const b = assignColors([...jobs].reverse());
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
    const own = [...a.values()];
    expect(new Set(own.filter((c) => c !== OTHER_COLOR)).size).toBe(JOB_COLOR_COUNT);
    expect(own.filter((c) => c === OTHER_COLOR).length).toBe(jobs.length - JOB_COLOR_COUNT);
    expect(Math.max(...own)).toBe(OTHER_COLOR);
    expect(Math.min(...own)).toBe(1);
  });

  it("keeps the colour of a job across polls, even when jobs come and go", () => {
    const jobs = queue.running ?? [];
    const first = assignColors(jobs);
    const keep = [...first.entries()].filter(([, c]) => c !== OTHER_COLOR);
    // The first colour holder ends; a new huge job arrives; the order changes.
    const [gone] = keep[0];
    const fresh = { ...jobs[0], id: "9999999", node_count: 9999, mine: true } as QueueJob;
    const second = assignColors([fresh, ...jobs.filter((j) => j.id !== gone).reverse()], first);
    for (const [id, color] of keep.slice(1)) expect(second.get(id)).toBe(color);
    // The freed colour goes to the new job, the first in line (yours, then biggest).
    expect(second.get("9999999")).toBe(keep[0][1]);
    expect(second.has(gone)).toBe(false);
  });

  it("puts your own jobs first when the palette is short", () => {
    const base = queue.running ?? [];
    const small = { ...base[base.length - 1], id: "42", mine: true, node_count: 1 } as QueueJob;
    const map = assignColors([...base.slice(0, 20), small]);
    expect(map.get("42")).not.toBe(OTHER_COLOR);
  });
});

describe("buildJobModel on the cells23 queue", () => {
  const model = buildJobModel(index, queue);

  it("sorts the running jobs by size, then id, and every node gets the colour of its job", () => {
    const sizes = model.running.map((r) => r.nodes.length);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i - 1]).toBeGreaterThanOrEqual(sizes[i]);
    for (const r of model.running) {
      expect(r.nodes.length).toBe(
        expandHostlist(r.job.nodes).filter((h) => index.indexOf.has(h)).length,
      );
      for (const n of r.nodes) expect(model.colors[n]).toBe(r.color);
    }
  });

  it("leaves the nodes of no job at colour 0 and counts the busy nodes as the queue does", () => {
    let busy = 0;
    for (const c of model.colors) if (c !== 0) busy += 1;
    expect(busy).toBe(queue.counts?.nodes_busy);
  });

  it("never puts two jobs on one node (the fixture's invariant)", () => {
    expect(model.shared).toBe(0);
    const seen = new Set<number>();
    for (const r of model.running) {
      for (const n of r.nodes) {
        expect(seen.has(n)).toBe(false);
        seen.add(n);
      }
    }
  });

  it("flags the nodes of your own jobs for the outline, and only those", () => {
    let mine = 0;
    for (const r of model.running) {
      for (const n of r.nodes) expect(model.outline[n]).toBe(r.job.mine ? 1 : 0);
      if (r.job.mine) mine += r.nodes.length;
    }
    expect(mine).toBeGreaterThan(0);
    let flagged = 0;
    for (const v of model.outline) flagged += v;
    expect(flagged).toBe(mine);
  });

  it("marks the planned nodes of pending jobs", () => {
    const expected = new Set<number>();
    for (const p of model.pending) for (const n of p.expected) expected.add(n);
    expect(expected.size).toBeGreaterThan(0);
    for (let n = 0; n < index.hosts.length; n++) {
      expect(model.expected[n]).toBe(expected.has(n) ? 1 : 0);
    }
  });

  it("finds the job of a node and highlights the whole job", () => {
    const job = model.running[0];
    const node = job.nodes[3];
    expect(jobAtNode(model, node)?.job.id).toBe(job.job.id);
    const mask = highlightOf(model, node);
    expect(mask).not.toBeNull();
    let lit = 0;
    for (let n = 0; n < mask!.length; n++) {
      lit += mask![n];
      expect(mask![n] === 1).toBe(model.owner[n] === 0);
    }
    expect(lit).toBe(job.nodes.length);
    // A node of no job highlights nothing.
    const idle = model.colors.findIndex((c) => c === 0);
    expect(jobAtNode(model, idle)).toBeNull();
    expect(highlightOf(model, idle)).toBeNull();
  });

  it("names the dominant job of each leaf, with its share of the leaf's nodes", () => {
    const dom = leafDominance(index, model);
    let checked = 0;
    index.groups.forEach((group, g) => {
      if (group.level !== 0) return;
      const counts = new Map<number, number>();
      for (const [start, end] of group.ranges) {
        for (let n = start; n < end; n++) {
          const j = model.owner[n];
          if (j >= 0) counts.set(j, (counts.get(j) ?? 0) + 1);
        }
      }
      let best = -1;
      let most = 0;
      for (const [j, c] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
        if (c > most) {
          best = j;
          most = c;
        }
      }
      expect(dom.job[g]).toBe(best);
      expect(dom.color[g]).toBe(best >= 0 ? model.running[best].color : 0);
      expect(dom.share[g]).toBeCloseTo(group.count > 0 ? most / group.count : 0, 5);
      checked += 1;
    });
    expect(checked).toBe(396);
  });

  it("counts hosts the fabric does not know instead of failing", () => {
    const odd: QueueAnswer = {
      ...queue,
      running: [
        {
          ...(queue.running ?? [])[0],
          id: "7",
          nodes: "node[0001-0002],ghost[1-3]",
          node_count: 5,
        },
      ],
      pending: [],
    };
    const m = buildJobModel(index, odd);
    expect(m.running[0].nodes.length).toBe(2);
    expect(m.running[0].missing).toBe(3);
  });
});

describe("the rail", () => {
  const model = buildJobModel(index, queue);

  it("lists the running jobs by size, then the pending ones in the queue's order", () => {
    const rows = railRows(model, NONE, "");
    expect(rows.running.length).toBe(264);
    expect(rows.pending.length).toBe(44);
    expect(rows.running[0].job.id).toBe("1000001");
    expect(rows.pending.map((p) => p.job.id)).toEqual((queue.pending ?? []).map((j) => j.id));
  });

  it("filters by mine, crab, running and pending", () => {
    const mine = railRows(model, { ...NONE, mine: true }, "");
    expect(mine.running.every((r) => r.job.mine)).toBe(true);
    expect(mine.pending.every((p) => p.job.mine)).toBe(true);
    expect(mine.running.length + mine.pending.length).toBeGreaterThan(0);
    const crab = railRows(model, { ...NONE, crab: true }, "");
    expect(crab.running.every((r) => r.job.name.startsWith("crab_"))).toBe(true);
    const pending = railRows(model, { ...NONE, pending: true }, "");
    expect(pending.running).toHaveLength(0);
    expect(pending.pending).toHaveLength(44);
    const running = railRows(model, { ...NONE, running: true }, "");
    expect(running.pending).toHaveLength(0);
    // Both on is the same as both off.
    expect(railRows(model, { ...NONE, running: true, pending: true }, "").running.length).toBe(264);
  });

  it("searches id, user, name and partition, ignoring case", () => {
    expect(railRows(model, NONE, "1000001").running.map((r) => r.job.id)).toEqual(["1000001"]);
    const byUser = railRows(model, NONE, "DAVE");
    expect(byUser.running.length + byUser.pending.length).toBeGreaterThan(0);
    for (const r of byUser.running) expect(r.job.user).toBe("dave");
    const byName = railRows(model, NONE, "postproc");
    for (const r of byName.running) expect(r.job.name).toBe("postproc");
    expect(railRows(model, NONE, "no such job anywhere").running).toHaveLength(0);
  });

  it("says how long a pending job waits and why", () => {
    const p = (queue.pending ?? [])[0];
    // generated_at 2026-01-01T00:00:00Z, start 2026-01-01T00:51:36+00:00 (the fixture cluster runs on UTC).
    expect(waitText(p, queue.generated_at)).toBe("in 51m");
    expect(waitText({ ...p, start: null }, queue.generated_at)).toBe("no estimate");
    expect(waitText({ ...p, start: "2026-01-02T03:00:00" }, queue.generated_at)).toBe("in 1d 3h");
  });

  it("reads a start with the cluster's UTC offset exactly", () => {
    const p = (queue.pending ?? [])[0];
    const generated = "2026-03-01T12:00:00Z";
    // 13:30 at UTC+1 is 12:30 UTC: thirty minutes after generated_at.
    expect(waitText({ ...p, start: "2026-03-01T13:30:00+01:00" }, generated)).toBe("in 30m");
    expect(waitText({ ...p, start: "2026-03-01T08:30:00-05:00" }, generated)).toBe("in 1h 30m");
    expect(waitText({ ...p, start: "2026-03-01T12:30:00Z" }, generated)).toBe("in 30m");
    // A naive start (an older cluster CRAB) is still read as UTC.
    expect(waitText({ ...p, start: "2026-03-01T13:30:00" }, generated)).toBe("in 1h 30m");
  });

  it("selects the nodes of a job through the selection, so it can be undone", () => {
    const sel = new NodeSelection(index.hosts.length);
    const job = model.running[5];
    selectJob(sel, job, "replace");
    expect(sel.count()).toBe(job.nodes.length);
    for (const n of job.nodes) expect(sel.has(n)).toBe(true);
    expect(sel.undoLabel()).toContain(job.job.id);
    expect(sel.undo()).toBe(true);
    expect(sel.count()).toBe(0);
    // Adding keeps what was selected.
    selectJob(sel, model.running[5], "replace");
    selectJob(sel, model.running[6], "add");
    expect(sel.count()).toBe(model.running[5].nodes.length + model.running[6].nodes.length);
  });
});

describe("what the map needs to light a job", () => {
  const model = buildJobModel(index, queue);
  const fabric = fixture<{ fabric: Fabric }>("cells23.json").fabric;
  const layout = layoutFabric(layoutInputOf(fabric, index));

  it("lights the job's nodes and the leaves it touches, and curves its parts together", () => {
    // The biggest job runs across many cells.
    const job = model.running[0];
    const light = buildHighlight(index, layout, job.nodes);
    let lit = 0;
    for (const v of light.nodes) lit += v;
    expect(lit).toBe(job.nodes.length);
    const touched = new Set<number>();
    for (const n of job.nodes) touched.add(index.leafOf[n]);
    let leaves = 0;
    for (let g = 0; g < light.leaves.length; g++) {
      leaves += light.leaves[g];
      expect(light.leaves[g] === 1).toBe(touched.has(g));
    }
    expect(leaves).toBe(touched.size);
    // One curve from the biggest cell to each other cell the job spans.
    const cells = new Set<number>();
    for (const n of job.nodes) {
      let g = index.leafOf[n];
      while (!layout.tiles.includes(g)) g = index.groups[g].parent;
      cells.add(g);
    }
    expect(cells.size).toBeGreaterThan(1);
    expect(light.curves).toHaveLength(cells.size - 1);
    for (const c of light.curves) {
      expect([c.x1, c.y1, c.x2, c.y2].every(Number.isFinite)).toBe(true);
    }
  });

  it("has no curve for a job inside one cell", () => {
    const small = [...model.running].reverse().find((r) => {
      const cells = new Set(r.nodes.map((n) => index.groups[index.leafOf[n]].parent));
      return cells.size === 1;
    })!;
    expect(buildHighlight(index, layout, small.nodes).curves).toHaveLength(0);
  });

  it("flags the leaves with your own nodes and with planned nodes", () => {
    const dom = leafDominance(index, model);
    index.groups.forEach((group, g) => {
      if (group.level !== 0) return;
      let mine = 0;
      let planned = 0;
      for (const [start, end] of group.ranges) {
        for (let n = start; n < end; n++) {
          mine += model.outline[n];
          planned += model.expected[n];
        }
      }
      expect(dom.mine[g]).toBe(mine > 0 ? 1 : 0);
      expect(dom.expected[g]).toBe(planned > 0 ? 1 : 0);
    });
  });
});
