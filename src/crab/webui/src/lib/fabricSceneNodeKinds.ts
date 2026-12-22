// One interior per node kind: the scene map draws a node's inside from the preset's documented
// topology at once, asks the backend once per kind to refine it (the first node of the kind to come
// near the screen), and shares the answer across every node of the kind. No request blocks the
// drawing and a failed or hidden answer leaves the documented interior in place (or the plain tile).
// Pure: the loader and the change callback are the host's.

import type { NodeDetailAnswer } from "@/api/types";
import { NO_PROFILE, type FabricIndex } from "@/lib/fabricIndex";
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
  /** Nodes sharing one network card, from the preset's kind of the leaf. */
  sharedBy: number | null;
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

/** What a node answered about itself, as the side panel read it, per loaded fabric. */
const ownAnswers = new WeakMap<
  FabricIndex,
  { byHost: Map<string, NodeDetailAnswer>; changed: () => void }
>();

function answersOf(index: FabricIndex) {
  let made = ownAnswers.get(index);
  if (made === undefined) {
    made = { byHost: new Map(), changed: () => undefined };
    ownAnswers.set(index, made);
  }
  return made;
}

/**
 * The answer a node gave about itself. From here on the map draws that node from it, not from its
 * kind, so the panel and the picture of an opened node always say the same.
 */
export function publishNodeAnswer(
  index: FabricIndex,
  host: string,
  answer: NodeDetailAnswer,
): void {
  const own = answersOf(index);
  if (own.byHost.get(host) === answer) return;
  own.byHost.set(host, answer);
  own.changed();
}

export class NodeInteriors {
  /** The interior of each published answer (null for one that hides the node). */
  private readonly ofAnswer = new WeakMap<NodeDetailAnswer, Interior | null>();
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
    answersOf(scene.index).changed = opts.onChange;
    this.kindOfNode = (node: number) => {
      const leafIdx = scene.nodes.leaf[node];
      const leaf = leafIdx >= 0 ? scene.leaves[leafIdx] : undefined;
      const physical = scene.index.physical;
      const kind =
        physical != null && leaf !== undefined && leaf.kind >= 0
          ? physical.kinds[leaf.kind]
          : undefined;
      // A kind that documents the topology of its nodes shares one interior; a kind that only
      // names the switch (a flat cluster with its description) leaves the nodes to their profiles.
      if (kind?.topology != null && leaf !== undefined) {
        return {
          key: `k${leaf.kind}`,
          kind: leaf.kind,
          sharedBy: kind.node_links?.shared_by ?? null,
        };
      }
      const host = scene.nodes.host[node];
      const profile = host >= 0 ? scene.index.profileOf[host] : NO_PROFILE;
      return {
        key: profile === NO_PROFILE ? `n${node}` : `p${profile}`,
        kind: -1,
        sharedBy: kind?.node_links?.shared_by ?? null,
      };
    };
  }

  private stateOf(node: number): KindState {
    const { key, kind, sharedBy } = this.kindOfNode(node);
    let state = this.states.get(key);
    if (state !== undefined) return state;
    state = { status: "unknown", interior: null, asked: false, hidden: false, sharedBy };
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
    const host = this.opts.scene.nodes.host[node];
    const name = host >= 0 ? this.opts.scene.index.hosts[host] : undefined;
    const answer = name && answersOf(this.opts.scene.index).byHost.get(name);
    if (!answer) return this.stateOf(node).interior;
    let own = this.ofAnswer.get(answer);
    if (own === undefined) {
      own = null;
      if (answer.available !== false) {
        try {
          own = buildInterior(modelOf(answer, { hosts: this.opts.scene.index.hosts }), {
            sharedBy: this.kindOfNode(node).sharedBy,
          });
        } catch {
          own = this.stateOf(node).interior;
        }
      }
      this.ofAnswer.set(answer, own);
    }
    return own;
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
        try {
          state.interior = buildInterior(modelOf(answer, { hosts: this.opts.scene.index.hosts }), {
            sharedBy: state.sharedBy,
          });
        } catch {
          state.interior = null;
        }
        this.opts.onChange();
      }
      state.status = "documented";
      return;
    }
    try {
      const model = modelOf(answer, { hosts: this.opts.scene.index.hosts });
      state.interior = buildInterior(model, { sharedBy: state.sharedBy });
      state.status = "probed";
      this.opts.onChange();
    } catch {
      // Keep whatever the documented interior was.
    }
  }
}
