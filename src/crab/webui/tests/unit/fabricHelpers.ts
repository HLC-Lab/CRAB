/** A fabric answer built into the index and layout the map draws (not a spec itself). */
import type { Fabric } from "@/api/types";
import { buildFabricIndex } from "@/lib/fabricIndex";
import { layoutFabric } from "@/lib/fabricLayout";
import { layoutInputOf } from "@/lib/fabricMapCard";

export function physicalLayout(fabric: Fabric) {
  const index = buildFabricIndex(fabric);
  return { fabric, index, layout: layoutFabric(layoutInputOf(fabric, index)) };
}
