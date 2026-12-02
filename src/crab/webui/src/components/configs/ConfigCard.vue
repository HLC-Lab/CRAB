<script setup lang="ts">
// One config of a cluster block: the form fields SbatchMan's config takes that CRAB manages.
// A value that holds a site placeholder (`{account}`, `{crab_dir}`) is shown but locked; keys the
// form does not manage are named in the tooltip of a small mark next to the title. A flat block
// with a hairline: no helper lines (a label's title holds the hint) and Remove shows on hover or
// focus. Checks live in lib/configs.ts; this component only shows them.
import { computed } from "vue";
import ConfirmButton from "@/components/ConfirmButton.vue";
import type { ConfigField, ConfigForm, FieldProblems } from "@/lib/configs";

const props = defineProps<{
  form: ConfigForm;
  problems: FieldProblems;
  /** Whether SbatchMan's scheduler has these keys (true when it could not be checked). */
  hasPartition: boolean;
  hasQos: boolean;
  /** The card the link from a jobs file group points at. */
  highlight?: boolean;
}>();
const emit = defineEmits<{ remove: [] }>();

const f = computed(() => props.form);
const exclusive = computed({
  get: () => props.form.exclusive === true,
  set: (v: boolean) => {
    f.value.exclusive = v ? true : null;
  },
});
const isNew = computed(() => props.form.index === null);
const title = computed(() => props.form.name.trim() || "New config");
function locked(field: ConfigField | "exclusive"): boolean {
  return props.form.locked.includes(field);
}
const lockedFields = computed(() => props.form.locked.join(", "));
// What the old notes said, now the tooltip of the mark next to the title: the locked fields and the keys left to the file.
const titleNote = computed(() => {
  const notes: string[] = [];
  if (lockedFields.value)
    notes.push(
      `${lockedFields.value}: holds a site placeholder that install.sh fills from .local/site.yaml, so it is shown but not edited here.`,
    );
  if (props.form.otherKeys.length)
    notes.push(`Also sets ${props.form.otherKeys.join(", ")}: edit those in the file.`);
  return notes.join(" ");
});
</script>

<template>
  <article class="config" :class="{ highlight }" :aria-label="`Config ${title}`">
    <header class="head">
      <h3>{{ title }}</h3>
      <span v-if="isNew" class="new">new</span>
      <span v-if="titleNote" class="more" role="img" :aria-label="titleNote" :title="titleNote"
        >ⓘ</span
      >
      <span class="acts">
        <ConfirmButton :label="title" @confirm="emit('remove')">
          <template #default="{ trigger }">
            <button type="button" class="link" :title="`Remove ${title}`" @click="trigger">
              Remove
            </button>
          </template>
        </ConfirmButton>
      </span>
    </header>

    <div class="grid">
      <label class="w2" title="The name a jobs file uses. {nodes} is replaced by each node count."
        >Name
        <input v-model="f.name" :disabled="locked('name')" autocomplete="off" spellcheck="false" />
        <small v-if="problems.name" class="err">{{ problems.name }}</small>
      </label>
      <label
        >Nodes
        <input v-model="f.nodes" :disabled="locked('nodes')" placeholder="{nodes}" />
        <small v-if="problems.nodes" class="err">{{ problems.nodes }}</small>
      </label>
      <label title="GPUs per node"
        >GPUs
        <input v-model="f.gpus" :disabled="locked('gpus')" placeholder="none" />
        <small v-if="problems.gpus" class="err">{{ problems.gpus }}</small>
      </label>
      <label
        >Time
        <input v-model="f.time" :disabled="locked('time')" placeholder="from the block" />
        <small v-if="problems.time" class="err">{{ problems.time }}</small>
      </label>
      <label v-if="hasPartition || f.partition" class="w2"
        >Partition
        <input v-model="f.partition" :disabled="locked('partition')" placeholder="from the block" />
        <small v-if="problems.partition" class="err">{{ problems.partition }}</small>
      </label>
      <label v-if="hasQos || f.qos" class="w2"
        >QoS
        <input v-model="f.qos" :disabled="locked('qos')" placeholder="from the block" />
        <small v-if="problems.qos" class="err">{{ problems.qos }}</small>
      </label>
      <label class="check">
        <input v-model="exclusive" type="checkbox" :disabled="locked('exclusive')" />
        Exclusive
      </label>
      <label class="half" title="One per line"
        >Modules
        <textarea
          v-model="f.modules"
          rows="2"
          :disabled="locked('modules')"
          spellcheck="false"
        ></textarea>
        <small v-if="problems.modules" class="err">{{ problems.modules }}</small>
      </label>
      <label class="half" title="One per line, NAME=value"
        >Environment
        <textarea v-model="f.env" rows="2" :disabled="locked('env')" spellcheck="false"></textarea>
        <small v-if="problems.env" class="err">{{ problems.env }}</small>
      </label>
    </div>
  </article>
</template>

<style scoped>
/* A flat block: the fields, then a hairline. */
.config {
  max-width: 62rem;
  padding: 0 0 1.3rem;
  border-bottom: 1px solid var(--border);
  scroll-margin-top: 4rem;
}
/* The link target: an accent outline around the block. */
.config.highlight {
  outline: 1px solid var(--accent);
  outline-offset: 0.5rem;
  border-radius: var(--r);
}
.head {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  margin-bottom: 0.6rem;
}
h3 {
  font-size: var(--t-md);
  font-weight: 600;
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new {
  font-size: var(--t-sm);
  color: var(--accent);
}
/* Shows when the config has a note (a locked field, keys left to the file); the note is its tooltip. */
.more {
  color: var(--text3);
  font-size: var(--t-sm);
}
/* Remove shows on hover or focus; a touch screen has no hover, so it stays visible there. */
.acts {
  margin-left: auto;
  opacity: 0;
}
.config:hover .acts,
.config:focus-within .acts {
  opacity: 1;
}
@media (hover: none) {
  .acts {
    opacity: 1;
  }
}
.link {
  background: none;
  border: none;
  padding: 0;
  color: var(--text3);
  cursor: pointer;
  font: inherit;
  font-size: var(--t-sm);
}
.link:hover {
  color: var(--danger);
}
.grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 0.75rem 0.9rem;
  align-items: end;
}
.grid label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  grid-column: span 1;
  color: var(--text2);
  font-size: var(--t-sm);
}
.grid .w2 {
  grid-column: span 2;
}
.grid .half {
  grid-column: span 3;
}
.check {
  flex-direction: row !important;
  align-items: center;
  gap: 0.5rem !important;
  color: var(--text) !important;
}
input:not([type="checkbox"]),
textarea {
  width: 100%;
  background: var(--bg2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: var(--r);
  padding: 0.35rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--t-md);
}
textarea {
  resize: vertical;
}
input:focus,
textarea:focus {
  outline: none;
  border-color: var(--accent);
}
input:disabled,
textarea:disabled {
  opacity: 0.6;
  border-style: dashed;
  cursor: not-allowed;
}
small {
  color: var(--text3);
  font-size: var(--t-sm);
}
small.err {
  color: var(--danger);
}
@media (max-width: 900px) {
  .grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .grid .w2,
  .grid .half {
    grid-column: 1 / -1;
  }
}
</style>
