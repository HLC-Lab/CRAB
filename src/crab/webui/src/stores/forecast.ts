// "Where would it land?" for the fabric page's Jobs mode: the answer of `/api/remotes/{name}/forecast`
// for one job shape (Slurm's `sbatch --test-only`, nothing is submitted). One request is out at a
// time, the answer stays until it is cleared or another remote is shown, and Slurm's refusal is an
// answer, not an error.

import { defineStore } from "pinia";
import { markRaw, ref, shallowRef } from "vue";
import { api, ApiError } from "@/api/client";
import type { ForecastAnswer } from "@/api/types";
import type { ForecastQuery } from "@/lib/fabricForecast";

function msg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : "Something went wrong in the dashboard. Reload the page and try again.";
}

export const useForecastStore = defineStore("forecast", () => {
  const remote = ref<string | null>(null);
  const answer = shallowRef<ForecastAnswer | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(false);

  /** Ask for a shape; ignored while a request is out. */
  async function run(name: string, query: ForecastQuery) {
    if (loading.value) return;
    loading.value = true;
    error.value = null;
    try {
      const fresh = await api.remotes.forecast(name, query);
      remote.value = name;
      answer.value = markRaw(fresh);
    } catch (e) {
      answer.value = null;
      error.value = msg(e);
    } finally {
      loading.value = false;
    }
  }

  function clear() {
    answer.value = null;
    error.value = null;
  }

  /** Another remote is shown: its map has nothing to do with the old answer. */
  function forget(name: string) {
    if (remote.value !== null && remote.value !== name) clear();
  }

  return { remote, answer, error, loading, run, clear, forget };
});
