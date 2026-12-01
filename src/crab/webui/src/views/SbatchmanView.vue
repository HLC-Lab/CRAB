<script setup lang="ts">
// SbatchMan campaign authoring: a rail with the Jobs file settings entry and the
// job groups, the selected group as three plain sections (Group, Variables,
// Experiment: the CRAB experiment template via the now-decoupled
// ExperimentPane/AllocationEditor), a live YAML preview, and writing it to
// the local umbrella clone (ADR-048). Launching is SbatchMan's job (ADR-026): this view never
// triggers `sbatchman launch`.
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { VARIABLES_COPY, campaignFileName, variableRows } from "@/lib/sbatchman";
import { useSbatchmanStore } from "@/stores/sbatchman";
import ConfirmModal from "@/components/ConfirmModal.vue";
import JobsFileBar from "@/components/sbatchman/JobsFileBar.vue";
import CampaignBar from "@/components/sbatchman/CampaignBar.vue";
import GroupRail from "@/components/sbatchman/GroupRail.vue";
import GroupBasics from "@/components/sbatchman/GroupBasics.vue";
import SectionCard from "@/components/sbatchman/SectionCard.vue";
import VariablesCard from "@/components/sbatchman/VariablesCard.vue";
import CampaignPreview from "@/components/sbatchman/CampaignPreview.vue";
import WriteTarget from "@/components/sbatchman/WriteTarget.vue";
import ExperimentPane from "@/components/author/ExperimentPane.vue";

const store = useSbatchmanStore();

type View = { kind: "campaign" | "group" };
const view = ref<View>({ kind: "campaign" });
function selectCampaign() {
  view.value = { kind: "campaign" };
}
function selectGroup(i: number) {
  store.selected = i;
  view.value = { kind: "group" };
}

const group = computed(() => store.groups[store.selected]);
const experiment = computed(() => group.value?.draft.experiments[0]);
const varRows = computed(() =>
  variableRows(store.campaign, store.campaign.groups[store.selected] ?? store.campaign.groups[0]),
);

// The selected group's job count (the same number the rail shows), as the Variables aside.
const jobsLabel = computed(() => {
  const n = store.jobsForGroup(store.selected);
  return `${n} job${n === 1 ? "" : "s"}`;
});

const showPreview = ref(true);

// While the bar shows the result of a write (or asks to replace a file) it is several lines
// tall: it scrolls with the page instead of sticking, and is brought into view so the result
// is seen even when the page was scrolled down. The first edit clears the notice (the store
// resets it) and the bar sticks again.
const actionbar = ref<HTMLElement | null>(null);
const hasNotice = computed(() => store.lastWrite !== null || store.needsOverwrite);
watch(hasNotice, async (on) => {
  if (!on) return;
  await nextTick();
  actionbar.value?.scrollIntoView({ block: "start", behavior: "smooth" });
});

onMounted(() => {
  void store.loadUmbrella();
  if (store.groups.length) view.value = { kind: "group" };
});

function afterNew(): void {
  view.value = { kind: "campaign" };
}
function afterOpened(): void {
  view.value = store.groups.length ? { kind: "group" } : { kind: "campaign" };
}

const removeGroupTarget = ref<number | null>(null);
function requestRemoveGroup(i: number): void {
  removeGroupTarget.value = i;
}
function confirmRemoveGroup(): void {
  if (removeGroupTarget.value !== null) store.removeGroup(removeGroupTarget.value);
  removeGroupTarget.value = null;
}
</script>

<template>
  <section class="sbatchman">
    <div class="page">
      <div ref="actionbar" class="actionbar" :class="{ loose: hasNotice }">
        <JobsFileBar @new="afterNew" @opened="afterOpened" />
        <WriteTarget
          :umbrella-ok="store.isUmbrella"
          :no-umbrella-reason="store.umbrella?.reason ?? ''"
          :target-path="store.targetPath"
          :busy="store.busy"
          :problem-count="store.issues.length"
          :issues="store.issues"
          :can-write="store.canWrite"
          :benchmark="store.benchmark"
          :default-benchmark="store.effectiveBenchmark"
          :benchmarks="store.umbrella?.benchmarks ?? []"
          :benchmark-problem="store.benchmarkProblem"
          :last-write="store.lastWrite"
          :next-step="store.nextStepNotice ?? ''"
          :needs-overwrite="store.needsOverwrite"
          @update:benchmark="store.benchmark = $event"
          @write="store.write"
          @replace="store.write({ overwrite: true })"
        />
      </div>

      <!-- Page-level so they show even with the YAML preview hidden. -->
      <p v-if="store.error" class="banner err" role="alert">{{ store.error }}</p>
      <p v-if="store.notice" class="banner info" role="status">{{ store.notice }}</p>

      <div class="layout">
        <GroupRail
          :groups="store.groups"
          :selected="view.kind === 'group' ? store.selected : -1"
          :campaign-active="view.kind === 'campaign'"
          :jobs-for-group="store.jobsForGroup"
          @select="selectGroup"
          @select-campaign="selectCampaign"
          @add="store.addGroup"
          @request-remove="requestRemoveGroup"
        />

        <section class="pane">
          <SectionCard v-if="view.kind === 'campaign'" :title="VARIABLES_COPY.settingsName">
            <CampaignBar />
          </SectionCard>

          <template v-else-if="group">
            <SectionCard title="Group" headless>
              <GroupBasics
                :tag="group.tag"
                :config-name="group.configName"
                :config-names="store.configNames"
                :clusters="store.umbrella?.clusters"
                :draft="group.draft"
                :samples="store.tagSamples(store.selected)"
                @update:tag="group.tag = $event"
                @update:configName="group.configName = $event"
              />
            </SectionCard>
            <SectionCard title="Variables" :aside="jobsLabel">
              <VariablesCard
                :group-variables="group.variables"
                :shared="varRows.shared"
                :own="varRows.own"
                @replace="store.replaceForGroup"
              />
            </SectionCard>
            <SectionCard v-if="experiment" title="Experiment">
              <ExperimentPane
                :experiment="experiment"
                :exp-index="0"
                :global-allocation="group.draft.allocation"
                :global-numnodes="group.draft.numnodes"
                source-cluster=""
                hide-remove
                hide-cluster-select
                compact
                :used-wrappers="store.usedWrappers"
              />
            </SectionCard>
          </template>
        </section>

        <CampaignPreview
          v-model:open="showPreview"
          :yaml="store.yaml"
          :file-name="campaignFileName(store.name)"
          :total-jobs="store.totalJobs"
        />
      </div>

      <ConfirmModal
        v-if="removeGroupTarget !== null"
        title="Remove this group?"
        :message="`Remove ${store.groups[removeGroupTarget]?.tag ? '“' + store.groups[removeGroupTarget]!.tag + '”' : 'this group'}? This cannot be undone.`"
        confirm-label="Remove"
        @confirm="confirmRemoveGroup"
        @cancel="removeGroupTarget = null"
      />
    </div>
  </section>
</template>

<style scoped>
/* The page scrolls inside itself (app header 48px + status bar above and below):
   App's content wrapper is itself an overflow container that never scrolls, so a
   sticky bar could not stick to the window. The scroll container spans the window so
   its scrollbar sits at the right edge; the content column keeps its width in the middle. */
.sbatchman {
  height: calc(100vh - 48px - 2.4rem);
  overflow: auto;
}
.page {
  padding: 0 1.5rem 1.25rem;
  max-width: 98rem;
  margin-inline: auto;
}
/* The write controls never scroll away, except while they show a write result (see hasNotice). */
.actionbar {
  position: sticky;
  top: 0;
  z-index: 50;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem 1.25rem;
  background: var(--bg);
  /* extend over the page's side padding so scrolled content cannot peek out there */
  margin: 0 -1.5rem 0.25rem;
  padding: 1rem 1.5rem 0.75rem;
}
.actionbar.loose {
  position: static;
}
/* The library buttons keep their width; the folder and Save (WriteTarget's .main) sit at the right
   end of the row, and what follows a write (the Saved block) takes the rows below. */
.actionbar > :first-child {
  flex: none;
}
/* A narrow window: the bar stops being sticky and wraps. */
@media (max-width: 900px) {
  .actionbar {
    position: static;
  }
}
.banner {
  padding: 0.5rem 0.75rem;
  border-radius: var(--r);
  margin: 0 0 1rem;
}
.banner.err {
  background: rgba(245, 101, 101, 0.12);
  color: var(--danger);
  border: 1px solid var(--danger);
}
/* A notice is information, not a problem: a muted line, no box and no accent tint (the accent is
   the same red family as an error). Errors above keep the red box. */
.banner.info {
  padding: 0 0.1rem;
  margin: 0 0 0.75rem;
  color: var(--text2);
  font-size: var(--t-sm);
}
/* Rail and pane side by side, the YAML preview under the pane. From 1280 px it is a third
   column (narrow rail and preview, so 1440x900 shows it without scrolling); from 1500 px the
   columns get their full widths. Below 1280 px it stays under the pane. */
.layout {
  display: grid;
  grid-template-columns: 15rem minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
  min-width: 60rem;
}
.layout > :deep(.yamlpane) {
  grid-column: 2;
  width: auto;
}
@media (min-width: 1280px) {
  .layout {
    grid-template-columns: 14rem minmax(0, 1fr) auto;
  }
  .layout > :deep(.yamlpane) {
    grid-column: auto;
  }
  .layout > :deep(.yamlpane:not(.closed)) {
    width: 22rem;
  }
}
@media (min-width: 1500px) {
  .layout {
    grid-template-columns: 15rem minmax(45rem, 1fr) auto;
  }
  .layout > :deep(.yamlpane:not(.closed)) {
    width: 26rem;
  }
}
.pane {
  min-width: 0;
}
</style>
