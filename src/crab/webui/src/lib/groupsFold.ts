// Whether the group list under the Jobs rail and the Traffic panel is open. Open until the user
// folds it; the choice is kept for the page session, across mode changes and remounts.

import { ref } from "vue";

export const groupsFoldOpen = ref(true);

/** Record what the user did to the fold (the `toggle` event of its `<details>`). */
export function setGroupsFold(open: boolean): void {
  groupsFoldOpen.value = open;
}
