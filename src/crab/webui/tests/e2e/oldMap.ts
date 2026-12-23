import type { Fabric } from "../../src/api/types";
import { withGlobalLinks } from "../unit/globalLinks";

/**
 * A dragonfly is drawn by the scene map. For what only the old map shows (the ring, its canvas text,
 * the diagram in the drawer), a layout hint the scene map does not know keeps it on the old one, and
 * the global links keep the old one a ring.
 */
export function onOldMap<T>(name: string, answer: T): T {
  if (name !== "dfly") return answer;
  const { fabric } = answer as { fabric: Fabric };
  return { ...answer, fabric: { ...withGlobalLinks(fabric), layout_hint: "old-map" } };
}
