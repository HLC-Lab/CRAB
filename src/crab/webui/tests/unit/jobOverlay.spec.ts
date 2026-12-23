/**
 * The job overlay: the queue turned into colour ids per node, the nodes of each job, the dominant
 * job per leaf, and the rail's sort, filters and search. Pure functions over the real cells23
 * fabric and its queue fixture, so every number below is checked against the fixture itself.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Fabric, QueueAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { expandHostlist } from "@/lib/hostlist";
import {
  MINE_COLOR,
  OTHER_COLOR,
  USER_HUES,
  assignColors,
  buildHighlight,
  buildJobModel,
  highlightOf,
  jobAtNode,
  jobsAtNode,
  leafDominance,
  railRows,
  selectNodes,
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
const NONE: RailFilters = { mine: false, crab: false };

/** Jobs on the fabric's own hosts: `[user, hosts, mine]`, ids from 1. */
function queueOf(jobs: [string, string, boolean?][]): QueueAnswer {
  return {
    schema: 2,
    skipped: 0,
    running: jobs.map(([user, nodes, mine], i) => ({
      id: String(i + 1),
      user,
      name: `job${i + 1}`,
      state: "RUNNING",
      slurm_state: "RUNNING",
      nodes,
      node_count: expandHostlist(nodes).length,
      reason: "None",
      expected_nodes: "",
      partition: "p1",
      mine: mine === true,
      crab: false,
    })),
    pending: [],
  };
}

const HOST = (n: number) => index.hosts[n];

describe("assignColors", () => {
  const users = Array.from({ length: 9 }, (_, i) => ({
    user: `user${i}`,
    mine: i === 8,
    nodes: 100 - i,
  }));

  it("gives a hue to the users who hold the most nodes, never to you", () => {
    const a = assignColors(users);
    expect([...a].sort()).toEqual([...assignColors([...users].reverse())].sort());
    expect([...a.keys()].sort()).toEqual(users.slice(0, USER_HUES).map((u) => u.user));
    expect(new Set(a.values()).size).toBe(USER_HUES);
    expect(Math.max(...a.values())).toBeLessThan(MINE_COLOR);
  });

  it("keeps a user's hue across polls and gives a newcomer the free one", () => {
    const first = assignColors(users);
    const newcomer = { user: "big", mine: false, nodes: 500 };
    const second = assignColors([newcomer, ...users.filter((u) => u.user !== "user2")], first);
    for (const [user, color] of first) {
      if (user !== "user2" && second.has(user)) expect(second.get(user)).toBe(color);
    }
    expect(second.get("big")).toBe(first.get("user2"));
  });
});

describe("shared nodes, users and colours", () => {
  const many = Array.from({ length: USER_HUES }, (_, i): [string, string] => [
    `big${i}`,
    `${HOST(10 + 2 * i)},${HOST(11 + 2 * i)}`,
  ]);
  const model = buildJobModel(
    index,
    queueOf([
      ["small", HOST(0)],
      ["other", `${HOST(0)},${HOST(1)}`],
      ["me", HOST(0), true],
      ["small", HOST(0)],
      ...many,
    ]),
  );

  it("lists every job of a shared node, yours first, then the largest", () => {
    expect(jobsAtNode(model, 0).map((r) => r.job.id)).toEqual(["3", "2", "1", "4"]);
    expect(jobAtNode(model, 0)!.job.id).toBe("3");
    expect(jobsAtNode(model, 1).map((r) => r.job.id)).toEqual(["2"]);
    expect(jobsAtNode(model, 2)).toEqual([]);
    expect(model.shared).toBe(1);
    expect(model.busy).toBe(2 + 2 * USER_HUES);
  });

  it("counts each user's nodes once, most first", () => {
    const small = model.users.find((u) => u.user === "small")!;
    expect([small.nodes, small.running.length]).toEqual([1, 2]);
    expect(model.users.map((u) => u.nodes)).toEqual(
      [...model.users.map((u) => u.nodes)].sort((a, b) => b - a),
    );
  });

  it("colours yours, then the biggest users, and the rest alike", () => {
    expect(model.colors[0]).toBe(MINE_COLOR);
    expect(model.colors[10]).toBeGreaterThan(0);
    expect(model.colors[10]).toBeLessThan(MINE_COLOR);
    const small = model.users.find((u) => u.user === "small")!;
    expect(small.color).toBe(OTHER_COLOR);
  });

  it("shades neighbouring jobs apart", () => {
    const two = buildJobModel(
      index,
      queueOf([
        ["a", HOST(0)],
        ["a", HOST(1)],
      ]),
    );
    expect(two.colors[0]).toBe(two.colors[1]);
    expect(two.shade[0]).not.toBe(two.shade[1]);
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

  it("filters by mine and crab", () => {
    const mine = railRows(model, { ...NONE, mine: true }, "");
    expect(mine.running.length).toBeGreaterThan(0);
    expect(mine.running.every((r) => r.job.mine)).toBe(true);
    expect(mine.pending.every((p) => p.job.mine)).toBe(true);
    const crab = railRows(model, { ...NONE, crab: true }, "");
    expect(crab.running.every((r) => r.job.crab)).toBe(true);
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
    selectNodes(sel, job.nodes, "replace", `job ${job.job.id}`);
    expect(sel.count()).toBe(job.nodes.length);
    for (const n of job.nodes) expect(sel.has(n)).toBe(true);
    expect(sel.undoLabel()).toContain(job.job.id);
    expect(sel.undo()).toBe(true);
    expect(sel.count()).toBe(0);
    // Adding keeps what was selected.
    selectNodes(sel, model.running[5].nodes, "replace", "job");
    selectNodes(sel, model.running[6].nodes, "add", "job");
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
