<script setup lang="ts">
// One config of a cluster block: the form fields SbatchMan's config takes that CRAB manages.
// A value that holds an install.sh <TOKEN> is shown but locked; keys the form does not manage are
// named in a note. Checks live in lib/configs.ts; this component only shows them.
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
</script>

<template>
  <article class="config" :class="{ highlight }" :aria-label="`Config ${title}`">
    <header class="head">
      <h3>{{ title }}</h3>
      <span v-if="isNew" class="new">new</span>
      <ConfirmButton :label="title" @confirm="emit('remove')">
        <template #default="{ trigger }">
          <button type="button" class="link" :title="`Remove ${title}`" @click="trigger">
            Remove
          </button>
        </template>
      </ConfirmButton>
    </header>

    <div class="grid">
      <label class="wide"
        >Name
        <input v-model="f.name" :disabled="locked('name')" autocomplete="off" spellcheck="false" />
        <small v-if="problems.name" class="err">{{ problems.name }}</small>
        <small v-else>The name a jobs file uses. {nodes} is replaced by each node count.</small>
      </label>
      <label
        >Nodes
        <input v-model="f.nodes" :disabled="locked('nodes')" placeholder="{nodes}" />
        <small v-if="problems.nodes" class="err">{{ problems.nodes }}</small>
      </label>
      <label
        >GPUs per node
        <input v-model="f.gpus" :disabled="locked('gpus')" placeholder="none" />
        <small v-if="problems.gpus" class="err">{{ problems.gpus }}</small>
      </label>
      <label
        >Time
        <input v-model="f.time" :disabled="locked('time')" placeholder="from the block" />
        <small v-if="problems.time" class="err">{{ problems.time }}</small>
      </label>
      <label v-if="hasPartition || f.partition"
        >Partition
        <input v-model="f.partition" :disabled="locked('partition')" placeholder="from the block" />
        <small v-if="problems.partition" class="err">{{ problems.partition }}</small>
      </label>
      <label v-if="hasQos || f.qos"
        >QoS
        <input v-model="f.qos" :disabled="locked('qos')" placeholder="from the block" />
        <small v-if="problems.qos" class="err">{{ problems.qos }}</small>
      </label>
      <label class="check">
        <input v-model="exclusive" type="checkbox" :disabled="locked('exclusive')" />
        Exclusive nodes
      </label>
      <label class="wide"
        >Modules (one per line)
        <textarea
          v-model="f.modules"
          rows="3"
          :disabled="locked('modules')"
          spellcheck="false"
        ></textarea>
        <small v-if="problems.modules" class="err">{{ problems.modules }}</small>
      </label>
      <label class="wide"
        >Environment (one per line, NAME=value)
        <textarea v-model="f.env" rows="2" :disabled="locked('env')" spellcheck="false"></textarea>
        <small v-if="problems.env" class="err">{{ problems.env }}</small>
      </label>
    </div>

    <p v-if="lockedFields" class="note">
      {{ lockedFields }}: holds a token that install.sh fills, so it is shown but not edited here.
    </p>
    <p v-if="form.otherKeys.length" class="note">
      Also sets {{ form.otherKeys.join(", ") }}: edit those in the file.
    </p>
  </article>
</template>

<style scoped>
.config {
  border: 1px solid var(--border);
  border-radius: var(--r);
  padding: 0.75rem 0.9rem 0.9rem;
  background: var(--bg1);
  scroll-margin-top: 4rem;
}
.config.highlight {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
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
.link {
  margin-left: auto;
  background: none;
  border: none;
  color: var(--text2);
  cursor: pointer;
  font: inherit;
  font-size: var(--t-sm);
  text-decoration: underline;
}
.link:hover {
  color: var(--danger);
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem 0.9rem;
}
.grid label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  color: var(--text2);
  font-size: var(--t-md);
}
.wide {
  grid-column: 1 / -1;
}
.check {
  flex-direction: row !important;
  align-items: center;
  gap: 0.5rem !important;
}
input:not([type="checkbox"]),
textarea {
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
  cursor: not-allowed;
}
small {
  color: var(--text3);
  font-size: var(--t-sm);
}
small.err {
  color: var(--danger);
}
.note {
  margin-top: 0.6rem;
  color: var(--text3);
  font-size: var(--t-sm);
}
@media (max-width: 900px) {
  .grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
