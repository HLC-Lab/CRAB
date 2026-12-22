<script setup lang="ts" generic="T">
// A list that keeps only the rows near the view in the page, inside whatever scrolls around it.
// Row heights are known in advance, so the list has its full height and each row its place; a
// screen reader is told the size of the whole list and each row's position in it.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { rowOffsets, rowsToRender } from "@/lib/virtualRows";

const props = defineProps<{
  items: ReadonlyArray<T>;
  heightOf: (item: T) => number;
  keyOf: (item: T) => string;
}>();
defineSlots<{ default(props: { item: T }): unknown }>();

/** Rows kept ready above and below the view. */
const MARGIN = 8;

const list = ref<HTMLElement | null>(null);
// What is assumed until the list is in a page.
const view = ref({ top: 0, height: 800 });
const focusedKey = ref<string | null>(null);

const offsets = computed(() => rowOffsets(props.items.map(props.heightOf)));
const shown = computed(() => {
  const focused =
    focusedKey.value === null
      ? -1
      : props.items.findIndex((item) => props.keyOf(item) === focusedKey.value);
  const { top, height } = view.value;
  return rowsToRender(offsets.value, top, height, MARGIN, focused).map((index) => ({
    index,
    item: props.items[index],
  }));
});

let scroller: HTMLElement | null = null;
let observer: ResizeObserver | null = null;

function scrollParent(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p !== null; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.documentElement;
}

function measure() {
  const el = list.value;
  if (el === null || scroller === null) return;
  const top = scroller.getBoundingClientRect().top - el.getBoundingClientRect().top;
  const height = scroller.clientHeight;
  if (top !== view.value.top || height !== view.value.height) view.value = { top, height };
}

function onFocusOut(event: FocusEvent) {
  if (!list.value?.contains(event.relatedTarget as Node | null)) focusedKey.value = null;
}

onMounted(() => {
  if (list.value === null) return;
  scroller = scrollParent(list.value);
  scroller.addEventListener("scroll", measure, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    // What sits above the list moves it, so the scroller's blocks are watched too.
    observer = new ResizeObserver(measure);
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
  }
  measure();
});
onBeforeUnmount(() => {
  scroller?.removeEventListener("scroll", measure);
  observer?.disconnect();
});
watch(offsets, measure, { flush: "post" });
</script>

<template>
  <ul
    ref="list"
    class="virtual-rows"
    :style="{ height: `${offsets[offsets.length - 1]}px` }"
    @focusout="onFocusOut"
  >
    <li
      v-for="row in shown"
      :key="keyOf(row.item)"
      :style="{
        top: `${offsets[row.index]}px`,
        height: `${offsets[row.index + 1] - offsets[row.index]}px`,
      }"
      :aria-setsize="items.length"
      :aria-posinset="row.index + 1"
      @focusin="focusedKey = keyOf(row.item)"
    >
      <slot :item="row.item" />
    </li>
  </ul>
</template>

<style scoped>
.virtual-rows {
  position: relative;
  margin: 0;
  padding: 0;
  list-style: none;
}
.virtual-rows li {
  position: absolute;
  left: 0;
  right: 0;
}
</style>
