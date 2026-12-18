import { hasLocalOverrides, type ExperimentDraft } from "@/lib/config";

/**
 * Whether the experiment's "Advanced" section opens on load: when the
 * experiment carries its own placement or any run-setting override, so
 * loaded work is never hidden behind a closed section.
 */
export function advancedOpenOnLoad(e: ExperimentDraft): boolean {
  return e.overrideLayout || hasLocalOverrides(e);
}
