// One interior per node kind: the scene map draws a node's inside from the preset's documented
// topology at once, asks the backend once per kind to refine it (the first node of the kind to come
// near the screen), and shares the answer across every node of the kind. No request blocks the
// drawing and a failed or hidden answer leaves the documented interior in place (or the plain tile).
// Pure: the loader and the change callback are the host's.

import type { NodeDetailAnswer } from "@/api/types";
import { NO_PROFILE } from "@/lib/fabricIndex";
import type { Scene } from "@/lib/fabricSceneModel";
import { buildNodeModel, type NodeModel } from "@/lib/nodeLayout";
import { buildInterior, type Interior } from "@/lib/fabricSceneNode";

export type InteriorStatus = "unknown" | "documented" | "probed" | "hidden";

interface KindState {
  status: InteriorStatus;
  interior: Interior | null;
  /** Set once a request for the kind was made: the kind is never asked for twice. */
  asked: boolean;
  hidden: boolean;
}

export interface NodeInteriorsOptions {
  scene: Scene;
  /** Fetch one node's detail (any node of the kind will do); a rejected promise is not retried. */
  loader: (host: string) => Promise<NodeDetailAnswer | null>;
  /** Called when an answer changed an interior or told that the site hides them. */
  onChange: () => void;
}

/** The documented interior of a kind's topology, as a node detail answer would describe it. */
function documentedAnswer(name: string, topology: unknown): NodeDetailAnswer {
  return {
    schema: 2,
    node_detail_version: 1,
    host: name,
    available: true,
    profile: {},
    topology: topology as Record<string, unknown>,
    probe: null,
    sources: { profile: "preset", probe: "documented" },
  } as unknown as NodeDetailAnswer;
}

function modelOf(answer: NodeDetailAnswer, options: { hosts?: Iterable<string> } = {}): NodeModel {
  return buildNodeModel(answer, { leaf: null, host: null, hosts: options.hosts });
}

export class NodeInteriors {
  private readonly states = new Map<string, KindState>();
  private readonly kindOfNode: (node: number) => {
    key: string;
    kind: number;
    sharedBy: number | null;
  };
  /** Number of requests made for a kind. */
  requests = 0;

  constructor(private readonly opts: NodeInteriorsOptions) {
    const { scene } = opts;
    this.kindOfNode = (node: number) => {
      const leafIdx = scene.nodes.leaf[node];
      const leaf = leafIdx >= 0 ? scene.leaves[leafIdx] : undefined;
      const physical = scene.index.physical;
      if (physical != null && leaf !== undefined && leaf.kind >= 0) {
        const kind = physical.kinds[leaf.kind];
        return {
          key: `k${leaf.kind}`,
          kind: leaf.kind,
          sharedBy: kind?.node_links?.shared_by ?? null,
        };
      }
      const host = scene.nodes.host[node];
      const profile = host >= 0 ? scene.index.profileOf[host] : NO_PROFILE;
      return {
        key: profile === NO_PROFILE ? `n${node}` : `p${profile}`,
        kind: -1,
        sharedBy: null,
      };
    };
  }

  private stateOf(node: number): KindState {
    const { key, kind, sharedBy } = this.kindOfNode(node);
    let state = this.states.get(key);
    if (state !== undefined) return state;
    state = { status: "unknown", interior: null, asked: false, hidden: false };
    const physical = this.opts.scene.index.physical;
    const k = kind >= 0 && physical != null ? physical.kinds[kind] : undefined;
    if (k?.topology != null) {
      try {
        const model = modelOf(documentedAnswer(k.name || "node", k.topology));
        state.interior = buildInterior(model, { sharedBy });
        state.status = "documented";
      } catch {
        state.interior = null;
        state.status = "unknown";
      }
    }
    this.states.set(key, state);
    return state;
  }

  /** The interior to draw for a scene node now: documented or probed, or null for the plain tile. */
  interiorOf(node: number): Interior | null {
    return this.stateOf(node).interior;
  }

  statusOf(node: number): InteriorStatus {
    return this.stateOf(node).status;
  }

  /** The one-line note drawn at LOD E on a site that hides node details. */
  hiddenNote(node: number): string {
    return this.stateOf(node).hidden ? "details hidden on this site" : "";
  }

  /** Ask once per kind for the live or cached detail of the first node of that kind seen. */
  want(node: number): void {
    const { key } = this.kindOfNode(node);
    const state = this.stateOf(node);
    if (state.asked) return;
    state.asked = true;
    const host = this.opts.scene.hostOf(node);
    if (!host) return;
    this.requests += 1;
    let p: Promise<NodeDetailAnswer | null>;
    try {
      p = Promise.resolve(this.opts.loader(host));
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (answer) => this.answer(key, state, answer),
      () => {
        // Keep the documented interior; a failed request is not retried in a loop.
      },
    );
  }

  private answer(key: string, state: KindState, answer: NodeDetailAnswer | null): void {
    if (!this.states.has(key)) return;
    if (answer == null) return;
    if (answer.available === false) {
      state.status = "hidden";
      state.hidden = true;
      state.interior = null;
      this.opts.onChange();
      return;
    }
    const documented = answer.probe == null && answer.sources?.probe === "documented";
    if (documented) {
      if (state.interior === null) {
        const { sharedBy } = this.kindOfNodeOfKey(key);
        try {
          state.interior = buildInterior(modelOf(answer, { hosts: this.opts.scene.index.hosts }), {
            sharedBy,
          });
        } catch {
          state.interior = null;
        }
        this.opts.onChange();
      }
      state.status = "documented";
      return;
    }
    const { sharedBy } = this.kindOfNodeOfKey(key);
    try {
      const model = modelOf(answer, { hosts: this.opts.scene.index.hosts });
      state.interior = buildInterior(model, { sharedBy });
      state.status = "probed";
      this.opts.onChange();
    } catch {
      // Keep whatever the documented interior was.
    }
  }

  /** Shared-by of the kind behind a state key (for answers that arrive after a lazy build). */
  private kindOfNodeOfKey(key: string): { sharedBy: number | null } {
    if (!key.startsWith("k")) return { sharedBy: null };
    const i = Number(key.slice(1));
    const physical = this.opts.scene.index.physical;
    const kind = physical != null ? physical.kinds[i] : undefined;
    return { sharedBy: kind?.node_links?.shared_by ?? null };
  }
}
