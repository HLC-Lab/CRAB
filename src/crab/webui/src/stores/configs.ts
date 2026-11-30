import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, ApiError } from "@/api/client";
import type { ConfigsInfo, ConfigsUpdateBody } from "@/api/types";
import {
  type ConfigForm,
  countProblems,
  formatCounts,
  formsChanged,
  newForm,
  parseCounts,
  toForm,
  toUpdate,
} from "@/lib/configs";
import { useSbatchmanStore } from "@/stores/sbatchman";

// The Configs tab: the umbrella's configs template as forms, one list per cluster block. The
// drafts live here, not in the view, so leaving the tab for a jobs file and coming back keeps
// them (ADR-048). Launching and syncing stay SbatchMan's job: after a save the tab only says
// what to run next.

function msg(e: unknown): string {
  if (!(e instanceof ApiError)) return "Unexpected error";
  return e.detail ? `${e.message}\n${e.detail}` : e.message;
}

export const useConfigsStore = defineStore("configs", () => {
  const info = ref<ConfigsInfo | null>(null);
  const loading = ref(false);
  // Why the template could not be read (no umbrella, no backend), or "".
  const loadError = ref("");
  const drafts = ref<Record<string, ConfigForm[]>>({});
  const nodesText = ref("");
  const selected = ref("");
  const saving = ref(false);
  const saveError = ref("");
  // What to run after the last save or added cluster; empty when nothing is pending.
  const nextSteps = ref<string[]>([]);
  const lastSaved = ref("");

  const originals = computed<Record<string, ConfigForm[]>>(() => {
    const out: Record<string, ConfigForm[]> = {};
    for (const c of info.value?.clusters ?? []) out[c.name] = c.configs.map(toForm);
    return out;
  });

  function resetDrafts(): void {
    drafts.value = Object.fromEntries(
      Object.entries(originals.value).map(([name, forms]) => [
        name,
        forms.map((f) => ({ ...f, locked: [...f.locked], otherKeys: [...f.otherKeys] })),
      ]),
    );
    nodesText.value = formatCounts(info.value?.variables_nodes);
  }

  // The newest request wins; a slow answer to an older one is dropped.
  let loadRequest = 0;
  async function load(): Promise<void> {
    const mine = ++loadRequest;
    loading.value = true;
    try {
      const found = await api.configs.get();
      if (mine !== loadRequest) return;
      info.value = found;
      loadError.value = "";
      resetDrafts();
    } catch (e) {
      if (mine !== loadRequest) return;
      loadError.value = msg(e);
    } finally {
      if (mine === loadRequest) loading.value = false;
    }
  }

  // The node counts: parsed from the text, or why they cannot be.
  const counts = computed(() => parseCounts(nodesText.value));
  const hadNodes = computed(() => info.value?.variables_nodes != null);
  const nodesChanged = computed(
    () => nodesText.value.trim() !== formatCounts(info.value?.variables_nodes),
  );
  // Empty text is fine when the file has no `variables.nodes` either.
  const nodesProblem = computed(() => {
    if (!nodesChanged.value) return "";
    if (nodesText.value.trim() === "" && !hadNodes.value) return "";
    const c = counts.value;
    return c.ok ? "" : c.reason;
  });
  const hasNodesVariable = computed(
    () => hadNodes.value || (nodesChanged.value && counts.value.ok),
  );

  const dirtyClusters = computed(() =>
    Object.keys(drafts.value).filter((name) =>
      formsChanged(drafts.value[name], originals.value[name] ?? []),
    ),
  );
  const dirty = computed(() => dirtyClusters.value.length > 0 || nodesChanged.value);
  const problemCount = computed(
    () =>
      Object.keys(drafts.value).reduce(
        (sum, name) =>
          sum +
          countProblems(drafts.value[name], originals.value[name] ?? [], hasNodesVariable.value),
        0,
      ) + (nodesProblem.value ? 1 : 0),
  );
  const canSave = computed(
    () =>
      info.value?.exists === true &&
      !info.value.error &&
      dirty.value &&
      problemCount.value === 0 &&
      !saving.value,
  );

  function select(name: string): void {
    selected.value = name;
  }

  function addConfig(cluster: string): number {
    const list = (drafts.value[cluster] ??= []);
    list.push(newForm());
    return list.length - 1;
  }
  function removeConfig(cluster: string, at: number): void {
    drafts.value[cluster]?.splice(at, 1);
  }
  function discard(): void {
    saveError.value = "";
    resetDrafts();
  }

  const SYNC_STEPS = [
    "On this laptop, in the umbrella folder: `sbatchman sync`.",
    "On the cluster, in the umbrella folder: `./install.sh` (it refreshes `.local/configs.yaml`).",
  ];

  async function save(): Promise<boolean> {
    if (!canSave.value || !info.value) return false;
    const body: ConfigsUpdateBody = {
      revision: info.value.revision,
      variables_nodes: nodesChanged.value && counts.value.ok ? counts.value.values : null,
      clusters: dirtyClusters.value.map((name) => ({
        name,
        configs: drafts.value[name].map(toUpdate),
      })),
    };
    saving.value = true;
    saveError.value = "";
    try {
      const fresh = await api.configs.save(body);
      info.value = fresh;
      resetDrafts();
      lastSaved.value = fresh.path;
      nextSteps.value = SYNC_STEPS;
      // The jobs editor offers these config names: it must see the new ones.
      void useSbatchmanStore().loadUmbrella();
      return true;
    } catch (e) {
      saveError.value = e instanceof ApiError && e.status === 409 ? `${e.message}` : msg(e);
      return false;
    } finally {
      saving.value = false;
    }
  }

  // Appends a cluster block (the skeleton and `site/<name>.env`); it replaces the drafts with
  // the file's state, so the view asks only while nothing is edited.
  async function addCluster(name: string, partition: string, qos: string): Promise<boolean> {
    if (dirty.value || saving.value) return false;
    saving.value = true;
    saveError.value = "";
    try {
      const added = await api.configs.addCluster(name.trim(), partition.trim(), qos.trim());
      info.value = added.configs;
      resetDrafts();
      selected.value = name.trim();
      lastSaved.value = added.configs.path;
      nextSteps.value = [
        `Add the configs of ${name.trim()} here (\`${added.site_env}\` holds its partition and QOS).`,
        ...SYNC_STEPS.slice(0, 1),
        `On the cluster, in the umbrella folder: \`./install.sh --cluster ${name.trim()}\`.`,
      ];
      void useSbatchmanStore().loadUmbrella();
      return true;
    } catch (e) {
      saveError.value = msg(e);
      return false;
    } finally {
      saving.value = false;
    }
  }

  function dismissNextSteps(): void {
    nextSteps.value = [];
  }

  return {
    info,
    loading,
    loadError,
    drafts,
    originals,
    nodesText,
    nodesProblem,
    hasNodesVariable,
    selected,
    saving,
    saveError,
    nextSteps,
    lastSaved,
    dirty,
    dirtyClusters,
    problemCount,
    canSave,
    load,
    select,
    addConfig,
    removeConfig,
    discard,
    save,
    addCluster,
    dismissNextSteps,
  };
});
