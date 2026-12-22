/**
 * The interior of a node is the same for every node of a kind, so the map needs one answer per kind
 * and never waits for it: the documented interior of the preset is there at once, one request per
 * kind refines it, and a second tile of the same kind makes no request.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { NodeDetailAnswer } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutInputOf } from "@/lib/fabricMapCard";
import { NodeInteriors, publishNodeAnswer } from "@/lib/fabricSceneNodeKinds";
import { buildSceneBundle, type SceneBundle } from "@/lib/fabricSceneUse";
import { fixtureFabric } from "./sceneHelpers";

function node(name: string): NodeDetailAnswer {
  const url = new URL(`./../fixtures/fabric/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

function bundleOf(name: string): SceneBundle {
  const fabric = fixtureFabric(name);
  const index = buildFabricIndex(fabric);
  return buildSceneBundle(layoutInputOf(fabric, index)) as SceneBundle;
}

/** The first scene nodes whose leaf has the kind named `kind`. */
function nodesOfKind(b: SceneBundle, kind: string, count: number): number[] {
  const kinds = b.scene.index.physical?.kinds ?? [];
  const out: number[] = [];
  for (let n = 0; n < b.scene.nodes.n && out.length < count; n++) {
    const leaf = b.scene.leaves[b.scene.nodes.leaf[n]];
    if (kinds[leaf.kind]?.name === kind) out.push(n);
  }
  return out;
}

/** A loader whose answers the test settles by hand. */
function loader() {
  const calls: string[] = [];
  const pending: Array<{
    host: string;
    resolve: (a: NodeDetailAnswer | null) => void;
    reject: (e: unknown) => void;
  }> = [];
  const load = (host: string) => {
    calls.push(host);
    return new Promise<NodeDetailAnswer | null>((resolve, reject) =>
      pending.push({ host, resolve, reject }),
    );
  };
  return { load, calls, pending };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("one interior per node kind, available without waiting", () => {
  const b = bundleOf("physical7k");
  const [cpu1, cpu2] = nodesOfKind(b, "CPU leaf", 2);
  const [gpu1] = nodesOfKind(b, "GPU leaf", 1);

  it("the documented interior of a kind is there at once, with no request", () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    const it0 = kinds.interiorOf(cpu1);
    expect(it0).not.toBeNull();
    expect(it0!.gpus).toHaveLength(0);
    expect(kinds.interiorOf(gpu1)!.gpus.length).toBe(4);
    expect(kinds.statusOf(cpu1)).toBe("documented");
    expect(l.calls).toEqual([]);
  });

  it("two nodes of one kind share one interior object", () => {
    const kinds = new NodeInteriors({
      scene: b.scene,
      loader: loader().load,
      onChange: () => undefined,
    });
    expect(kinds.interiorOf(cpu1)).toBe(kinds.interiorOf(cpu2));
    expect(kinds.interiorOf(cpu1)).not.toBe(kinds.interiorOf(gpu1));
  });

  it("asks once per kind: a second tile of the kind makes no request", () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    kinds.want(cpu1);
    kinds.want(cpu2);
    kinds.want(cpu1);
    expect(l.calls).toEqual([b.scene.index.hosts[b.scene.nodes.host[cpu1]]]);
    kinds.want(gpu1);
    expect(l.calls).toHaveLength(2);
    expect(kinds.requests).toBe(2);
  });

  it("a probed answer replaces the documented interior once and says so", async () => {
    const l = loader();
    const onChange = vi.fn();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange });
    const before = kinds.interiorOf(gpu1);
    kinds.want(gpu1);
    l.pending[0].resolve(node("node-live.json"));
    await flush();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(kinds.statusOf(gpu1)).toBe("probed");
    const after = kinds.interiorOf(gpu1)!;
    expect(after).not.toBe(before);
    expect(after.model.hasProbe).toBe(true);
    // The kind is answered: no second request when the tile is wanted again.
    kinds.want(gpu1);
    expect(l.calls).toHaveLength(1);
  });

  it("a documented answer from the backend keeps the documented interior", async () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    kinds.want(gpu1);
    l.pending[0].resolve(node("node-documented.json"));
    await flush();
    expect(kinds.statusOf(gpu1)).toBe("documented");
    expect(kinds.interiorOf(gpu1)!.gpus).toHaveLength(4);
  });

  it("a failed request keeps the documented interior and is not retried in a loop", async () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    kinds.want(cpu1);
    l.pending[0].reject(new Error("offline"));
    await flush();
    kinds.want(cpu2);
    expect(kinds.statusOf(cpu1)).toBe("documented");
    expect(kinds.interiorOf(cpu1)).not.toBeNull();
    expect(l.calls).toHaveLength(1);
  });
});

describe("a cluster with no documented interior", () => {
  const b = bundleOf("lab4");

  it("has no interior until the first answer, and draws no spinner meanwhile", () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    expect(kinds.interiorOf(0)).toBeNull();
    expect(kinds.statusOf(0)).toBe("unknown");
    kinds.want(0);
    kinds.want(1);
    expect(l.calls).toHaveLength(1);
    expect(kinds.statusOf(0)).toBe("unknown");
  });

  it("the answer is shared by every node of the profile, and its notes never name the probed host", async () => {
    const l = loader();
    const onChange = vi.fn();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange });
    kinds.want(0);
    l.pending[0].resolve(node("node-cpu.json"));
    await flush();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(kinds.interiorOf(0)).not.toBeNull();
    expect(kinds.interiorOf(3)).toBe(kinds.interiorOf(0));
    const notes = kinds.interiorOf(0)!.model.notes;
    expect(notes.some((n) => n.includes("cpu0001"))).toBe(false);
    expect(notes.join(" ")).toContain("this node");
  });

  it("a site that hides the details is told, not drawn", async () => {
    const l = loader();
    const kinds = new NodeInteriors({ scene: b.scene, loader: l.load, onChange: () => undefined });
    kinds.want(0);
    l.pending[0].resolve({
      schema: 2,
      node_detail_version: 1,
      host: "lab01",
      available: false,
      notes: ["This cluster hides node details from users."],
    } as NodeDetailAnswer);
    await flush();
    expect(kinds.statusOf(0)).toBe("hidden");
    expect(kinds.interiorOf(0)).toBeNull();
    expect(kinds.hiddenNote(0)).toBe("details hidden on this site");
  });
});

describe("the opened node draws what its side panel says", () => {
  const b = bundleOf("physical7k");
  const [cpu1, cpu2] = nodesOfKind(b, "CPU leaf", 2);

  it("draws a node from its own published answer, its neighbours from the kind", () => {
    const onChange = vi.fn();
    const kinds = new NodeInteriors({ scene: b.scene, loader: loader().load, onChange });
    publishNodeAnswer(b.scene.index, b.scene.hostOf(cpu1), node("node-live.json"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(kinds.interiorOf(cpu1)!.gpus).toHaveLength(4);
    expect(kinds.interiorOf(cpu1)).toBe(kinds.interiorOf(cpu1));
    expect(kinds.interiorOf(cpu2)!.gpus).toHaveLength(0);
  });

  it("draws nothing for a node whose own answer hides it, as the panel shows nothing", () => {
    const kinds = new NodeInteriors({
      scene: b.scene,
      loader: loader().load,
      onChange: () => undefined,
    });
    publishNodeAnswer(b.scene.index, b.scene.hostOf(cpu2), {
      ...node("node-live.json"),
      available: false,
    });
    expect(kinds.interiorOf(cpu2)).toBeNull();
  });
});
