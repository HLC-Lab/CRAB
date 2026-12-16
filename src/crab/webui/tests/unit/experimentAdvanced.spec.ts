/** The "Advanced" section of the Experiment card opens on load only when it holds something. */
import { describe, expect, it } from "vitest";

import { emptyExperiment } from "@/lib/config";
import { advancedOpenOnLoad } from "@/lib/experimentAdvanced";

describe("advancedOpenOnLoad", () => {
  it("is closed for a fresh experiment", () => {
    expect(advancedOpenOnLoad(emptyExperiment("exp1"))).toBe(false);
  });

  it("is closed when the experiment only inherits the global allocation", () => {
    const e = emptyExperiment("exp1");
    e.allocation.partitions.push({ name: "victim", share: "", rest: {} });
    expect(advancedOpenOnLoad(e)).toBe(false);
  });

  it("opens when the experiment has its own placement", () => {
    const e = emptyExperiment("exp1");
    e.overrideAlloc = true;
    e.allocation.partitions.push({ name: "victim", share: "", rest: {} });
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
