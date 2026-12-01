<script setup lang="ts">
// What on the Wrappers page needs a look, and nothing when all is fine: a red row for each wrapper
// that cannot load (the only problem, ADR-047), and one warning box when the open jobs file uses
// a wrapper that is not registered here, with its Import binary action. Wrappers that are not
// registered but unused are normal and not mentioned (the tree dims them).
import { computed, ref } from "vue";
import type { WrapperEntry, WrapperTarget } from "@/api/types";
import { canImport, missingReason, needsAttention, statusAttention } from "@/lib/wrappers";
import ImportBinaryForm from "./ImportBinaryForm.vue";

const props = defineProps<{
  target: WrapperTarget;
  /** The target's loaded list, if any. */
  wrappers: WrapperEntry[] | undefined;
  /** The wrapper paths the open jobs file uses. */
  usedWrappers: string[];
}>();

const broken = computed(() => needsAttention(props.wrappers ?? []).broken);
const used = computed(() => statusAttention(props.wrappers ?? [], props.usedWrappers).used);
const lead = computed(() => `${used.value.length} used by your jobs file, not registered:`);

// One Import binary form open at a time.
const openRelpath = ref("");

/** The first line of a wrapper's load error: the full text is in the wrapper's summary. */
function firstLine(text: string | null): string {
  return (text ?? "").split("\n")[0];
}

function why(w: WrapperEntry): string {
  return canImport(w)
    ? "no binary registered"
    : "no benchmark id: set the app's binary in the experiment config";
}
</script>

<template>
  <section v-if="broken.length || used.length" class="attn">
    <div v-for="w in broken" :key="w.relpath" class="row bad" role="alert">
      <span class="lead">Cannot load:</span>
      <code class="rel">{{ w.relpath }}</code>
      <span class="why ellip" :title="w.error ?? ''">{{ firstLine(w.error) }}</span>
      <router-link class="link" :to="{ path: '/wrappers', query: { wrapper: w.relpath } }"
        >Open</router-link
      >
    </div>

    <div v-if="used.length" class="box" data-testid="used-unregistered">
      <p v-if="used.length > 1" class="lead">{{ lead }}</p>
      <template v-for="w in used" :key="w.relpath">
        <div class="row">
          <span v-if="used.length === 1" class="lead">{{ lead }}</span>
          <code class="rel">{{ w.relpath }}</code>
          <span class="why" :title="missingReason(w)">{{ why(w) }}</span>
          <button
            v-if="canImport(w) && openRelpath !== w.relpath"
            class="btn"
            :title="`Tell CRAB where this app's program is on ${target.label}`"
            @click="openRelpath = w.relpath"
          >
            Import binary
          </button>
        </div>
        <ImportBinaryForm
          v-if="openRelpath === w.relpath"
          :target="target.id"
          :target-label="target.label"
          :wrapper="w"
          @done="openRelpath = ''"
          @cancel="openRelpath = ''"
        />
      </template>
    </div>
  </section>
</template>

<style scoped>
.attn {
  margin-bottom: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 1rem;
  padding: 0.4rem 0;
}
.row.bad {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--danger);
  border-radius: var(--r);
  background: rgba(245, 101, 101, 0.08);
}
.row.bad .lead {
  color: var(--danger);
}
.box {
  padding: 0.3rem 0.75rem;
  border: 1px solid var(--border);
  border-left: 3px solid var(--warn);
  border-radius: var(--r);
  background: var(--bg1);
}
.lead {
  font-weight: 700;
}
p.lead {
  padding-top: 0.4rem;
}
.rel {
  font-family: var(--mono);
}
.why {
  color: var(--text2);
}
.ellip {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row > .btn {
  margin-left: auto;
}
.btn {
  border: 1px solid var(--border);
  background: var(--bg2);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.3rem 0.8rem;
  cursor: pointer;
  font-family: var(--mono);
  white-space: nowrap;
}
.btn:hover {
  border-color: var(--border2);
}
.link {
  color: var(--text2);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: var(--border2);
}
.link:hover {
  color: var(--text);
}
</style>
