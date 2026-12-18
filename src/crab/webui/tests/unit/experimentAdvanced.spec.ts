/** The "Advanced" section of the Experiment card opens on load only when it holds something. */
import { describe, expect, it } from "vitest";

import { emptyExperiment, emptyLayoutGroup } from "@/lib/config";
import { advancedOpenOnLoad } from "@/lib/experimentAdvanced";

describe("advancedOpenOnLoad", () => {
  it("is closed for a fresh experiment", () => {
    expect(advancedOpenOnLoad(emptyExperiment("exp1"))).toBe(false);
  });

  it("is closed when the experiment only inherits the global layout", () => {
    const e = emptyExperiment("exp1");
    e.layout.groups.push(emptyLayoutGroup("victim"));
    expect(advancedOpenOnLoad(e)).toBe(false);
  });

  it("opens when the experiment has its own layout", () => {
    const e = emptyExperiment("exp1");
    e.overrideLayout = true;
    e.layout.groups.push(emptyLayoutGroup("victim"));
    expect(advancedOpenOnLoad(e)).toBe(true);
  });

  it("opens when processes per node is overridden", () => {
    const e = emptyExperiment("exp1");
    e.ppn = "2";
    expect(advancedOpenOnLoad(e)).toBe(true);
  });

  it("opens when a launcher option is overridden", () => {
    const e = emptyExperiment("exp1");
    e.options.launcher = "srun";
    expect(advancedOpenOnLoad(e)).toBe(true);
  });
});
