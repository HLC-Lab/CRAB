import { defineStore } from "pinia";
import { computed, reactive, ref, toRaw } from "vue";
import { api, ApiError } from "@/api/client";
import type { CrabConfig, LibraryEntry } from "@/api/types";
import { type Draft, type LayoutGroupDraft, emptyDraft, fromConfig, toConfig } from "@/lib/config";
import type { FabricIndex } from "@/lib/fabricIndex";
import type { Form } from "@/lib/layoutFromSelection";
import { PickMemory, applyPick, previewLayout } from "@/lib/layoutPicks";

function msg(e: unknown): string {
  return e instanceof ApiError ? e.message : "Unexpected error";
}

export const useAuthorStore = defineStore("author", () => {
  const library = ref<LibraryEntry[]>([]);
  // The config currently being edited. `entryId` is null until it is saved.
  const entryId = ref<string | null>(null);
  const draft = reactive<Draft>(emptyDraft());
  const error = ref<string | null>(null);
  // Non-error informational note (e.g. a legacy config was converted on import).
  const notice = ref<string | null>(null);
  const busy = ref(false);

  // Live engine config + its JSON rendering (for the JSON view / copy).
  const config = computed(() => toConfig(draft));
  const configJson = computed(() => JSON.stringify(config.value, null, 2));

  // Snapshot of `configJson` as of the last save/open/new-draft. `isDirty`
  // compares the live config against it, so New/Open only need to warn when
  // there is something that would actually be lost, not merely "the draft
  // has content" (a saved, unedited draft has content but nothing unsaved).
  const savedSnapshot = ref<string>(JSON.stringify(toConfig(emptyDraft()), null, 2));
  const isDirty = computed(() => configJson.value !== savedSnapshot.value);

  function _load(d: Draft) {
    Object.assign(draft, emptyDraft(), d);
    savedSnapshot.value = configJson.value;
  }

  async function loadLibrary() {
    try {
      library.value = await api.experiments.list();
    } catch (e) {
      error.value = msg(e);
    }
  }

  function newConfig() {
    entryId.value = null;
    _load(emptyDraft());
    error.value = null;
    notice.value = null;
  }

  async function open(id: string) {
    error.value = null;
    notice.value = null;
    busy.value = true;
    try {
      const entry = await api.experiments.get(id);
      entryId.value = entry.id;
      _load(fromConfig(entry.config));
    } catch (e) {
      error.value = msg(e);
    } finally {
      busy.value = false;
    }
  }

  function flashNotice(text: string, ms = 3000): void {
    notice.value = text;
    setTimeout(() => {
      if (notice.value === text) notice.value = null;
    }, ms);
  }

  async function save() {
    error.value = null;
    if (!draft.name.trim()) {
      error.value = "Name the use case before saving.";
      return false;
    }
    busy.value = true;
    try {
      const name = draft.name.trim();
      const entry = entryId.value
        ? await api.experiments.update(entryId.value, name, config.value)
        : await api.experiments.create(name, config.value);
      entryId.value = entry.id;
      await loadLibrary();
      savedSnapshot.value = configJson.value;
      if (entry.warnings.length) {
        // Advisory only: the save succeeded, but the engine may not accept
        // this shape. Show the first problem; the rest repeat the pattern.
        flashNotice(`Saved "${name}" with a shape warning: ${entry.warnings[0]}`, 6000);
      } else {
        flashNotice(`Saved "${name}".`);
      }
      return true;
    } catch (e) {
      error.value = msg(e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function duplicate(id: string) {
    try {
      const entry = await api.experiments.duplicate(id);
      await loadLibrary();
      await open(entry.id); // clears `notice` as part of opening; flash after
      flashNotice(`Duplicated as "${entry.name}".`);
    } catch (e) {
      error.value = msg(e);
    }
  }

  async function remove(id: string) {
    try {
      await api.experiments.remove(id);
      if (entryId.value === id) newConfig();
      await loadLibrary();
    } catch (e) {
      error.value = msg(e);
    }
  }

  /** Parse pasted JSON into the editor as a new (unsaved) config. */
  function importJson(text: string): boolean {
    error.value = null;
    notice.value = null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      error.value = "That isn't valid JSON.";
      return false;
    }
    if (!parsed || typeof parsed !== "object") {
      error.value = "Expected a JSON object with global_options and experiments.";
      return false;
    }
    const obj = parsed as Record<string, unknown>;
    if (!obj.experiments && obj.applications) {
      notice.value = 'Loaded a legacy single-experiment config as experiment "default_ex".';
    }
    entryId.value = null;
    _load(fromConfig(parsed as never));
    savedSnapshot.value = ""; // imported content is never "clean" until saved
    return true;
  }

  // Picks made on a cluster's fabric map for the groups of the global layout. The memory lives in
  // this session only and never reaches the config; `pickTick` tells the notes to redraw.
  const picks = new PickMemory(toRaw);
  const pickTick = ref(0);

  /** The config the draft would be with these nodes picked for a group (nothing is changed). */
  function pickConfig(
    index: FabricIndex,
    remote: string,
    group: number,
    nodes: string[],
    form: Form,
  ): CrabConfig {
    const layout = previewLayout({
      index,
      remote,
      layout: draft.layout,
      memory: picks,
      target: group,
      nodes,
      form,
    });
    return toConfig({ ...toRaw(draft), layout });
  }

  /** Write the pick into the group's fields. Throws, changing nothing, when it cannot be written. */
  function applyGroupPick(
    index: FabricIndex,
    remote: string,
    group: number,
    nodes: string[],
    form: Form,
  ): void {
    applyPick({ index, remote, layout: draft.layout, memory: picks, target: group, nodes, form });
    pickTick.value += 1;
  }

  /** What the picker wants the author to know about a group it wrote, until the group is edited. */
  function pickNotes(group: LayoutGroupDraft): string[] {
    void pickTick.value;
    return picks.notesOf(group);
  }

  return {
    library,
    entryId,
    draft,
    error,
    notice,
    busy,
    config,
    configJson,
    isDirty,
    loadLibrary,
    newConfig,
    open,
    save,
    duplicate,
    remove,
    importJson,
    pickConfig,
    applyGroupPick,
    pickNotes,
  };
});
