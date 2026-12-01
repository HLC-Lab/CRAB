// Wording of the SbatchMan editor (ADR-045): the thing a group runs with is a SbatchMan
// config, never a CRAB preset, and problems are called "problems". Reads the sources as
// text, so a user-visible string that says "preset" fails here.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONFIG_HINT,
  CONFIG_PLACEHOLDER,
  VARIABLES_COPY,
  campaignFileName,
  firstSentence,
  validateCampaign,
} from "@/lib/sbatchman";

const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const componentDir = join(src, "components/sbatchman");

/** The text of a .vue file's <template> block. */
function template(path: string): string {
  const text = readFileSync(path, "utf8");
  const start = text.indexOf("<template>");
  const end = text.lastIndexOf("</template>");
  return text.slice(start, end);
}

const vueFiles = [
  ...readdirSync(componentDir)
    .filter((f) => f.endsWith(".vue"))
    .map((f) => join(componentDir, f)),
  join(src, "views/SbatchmanView.vue"),
];

describe("SbatchMan editor copy", () => {
  it("has the files to check", () => {
    expect(vueFiles.length).toBeGreaterThan(5);
  });

  for (const file of vueFiles) {
    it(`${file.slice(src.length + 1)}: no template text says preset`, () => {
      // Code is not text: drop {{ expressions }} and bound attributes (:config-name="group.configName"); the
      // placeholder and hint constants are checked as strings below.
      const text = template(file)
        .replace(/\{\{[\s\S]*?\}\}/g, "")
        .replace(/\s(?:[:@]|v-)[\w.:-]*="[^"]*"/g, "");
      expect(text).not.toMatch(/preset/i);
    });
  }

  it("lib exports and validation messages do not say preset", () => {
    const config = {
      global_options: {},
      experiments: {
        e: { apps: { "0": { path: "x/y.py", args: "", collect: true, start: "0", end: "" } } },
      },
    };
    const broken = {
      variables: [{ name: "v", values: [1, 1] }],
      groups: [
        { tag: "", configName: "", variables: [], config },
        { tag: "t", configName: "", variables: [], config },
        { tag: "t", configName: "", variables: [], config },
      ],
    };
    const messages = validateCampaign(broken);
    expect(messages.length).toBeGreaterThan(0);
    for (const text of [CONFIG_HINT, CONFIG_PLACEHOLDER, ...messages]) {
      expect(text).not.toMatch(/preset/i);
    }
  });

  it("the hint says where the config names come from", () => {
    expect(CONFIG_HINT).not.toContain("docs/using");
    expect(CONFIG_HINT).toContain("configs file");
  });

  // ADR-048: the user-facing word is "Jobs file". Identifiers keep their names, so the check
  // drops component tags, bound attributes and {{ expressions }} (code, not text).
  for (const file of vueFiles) {
    it(`${file.slice(src.length + 1)}: no template text says campaign`, () => {
      const text = template(file)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<\/?[A-Z][\w]*/g, "")
        .replace(/\{\{[\s\S]*?\}\}/g, "")
        .replace(/\s(?:[:@]|v-)[\w.:-]*="[^"]*"/g, "");
      expect(text).not.toMatch(/campaign/i);
    });
  }

  it("lib text and messages do not say campaign", () => {
    expect(campaignFileName("")).toBe("jobs.yaml");
    const config = {
      global_options: {},
      experiments: {
        e: { apps: { "0": { path: "x/y.py", args: "", collect: true, start: "0", end: "" } } },
      },
    };
    const messages = validateCampaign({
      variables: [{ name: "", values: [] }],
      groups: [{ tag: "", configName: "", variables: [], config }],
    } as never);
    expect(messages.length).toBeGreaterThan(0);
    for (const text of [CONFIG_HINT, ...messages, ...Object.values(VARIABLES_COPY)]) {
      expect(String(text)).not.toMatch(/campaign/i);
    }
  });

  it("the group label and the settings card say config", () => {
    expect(template(join(componentDir, "GroupBasics.vue"))).toContain("SbatchMan config");
    expect(template(join(componentDir, "CampaignBar.vue"))).toContain("Configs file");
  });

  it("WriteTarget counts problems, not things", () => {
    const text = template(join(componentDir, "WriteTarget.vue"));
    expect(text).toContain("problem");
    expect(text).not.toMatch(/things? to fix|thing\{\{/);
  });

  it("OptionsFields drops the preset wording in the campaign editor", () => {
    const text = readFileSync(join(src, "components/OptionsFields.vue"), "utf8");
    expect(text).toContain("isSbatchmanMode()");
    expect(text).toContain('noPreset ? "(default)" : "(preset default)"');
    // Every "preset" left in the template sits behind the flag.
    expect(template(join(src, "components/OptionsFields.vue"))).not.toMatch(/preset/i);
  });
});

describe("firstSentence (the visible part of a long reason, the rest goes in a tooltip)", () => {
  it("cuts a reason after its first sentence, dots inside a path do not end it", () => {
    const reason =
      "SbatchMan has no sync settings yet: /home/u/.config/sbatchman/remotes-config.toml does not exist. Run `./install.sh --role laptop` in the umbrella folder (add `--sync-host HOST` when the cluster has no block yet).";
    expect(firstSentence(reason)).toBe(
      "SbatchMan has no sync settings yet: /home/u/.config/sbatchman/remotes-config.toml does not exist.",
    );
  });

  it("keeps a single sentence whole, with or without its final dot", () => {
    expect(firstSentence("Sync is not set up for this umbrella.")).toBe(
      "Sync is not set up for this umbrella.",
    );
    expect(firstSentence("Checking the sync setup…")).toBe("Checking the sync setup…");
    expect(firstSentence("  A sync is already running  ")).toBe("A sync is already running");
  });

  it("is empty for an empty reason", () => {
    expect(firstSentence("")).toBe("");
  });
});
