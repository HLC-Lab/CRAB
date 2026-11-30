import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// E2E against a real `crab web` started on throwaway data dirs, so the
// developer's actual library/profiles are never touched. The committed static
// build is what gets served — run `npm run build` first (make verify-full does).
const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const scratch = mkdtempSync(join(tmpdir(), "crab-e2e-"));
const PORT = 8878;

// The SbatchMan page works on the umbrella clone this server runs in (ADR-048). A throwaway one:
// two benchmark folders and a configs template with one cluster block, so no spec touches a real
// clone. Specs read what they wrote through the saved path the page shows (its title attribute).
const umbrella = join(scratch, "umbrella");
mkdirSync(join(umbrella, "benchmarks", "blink"), { recursive: true });
mkdirSync(join(umbrella, "benchmarks", "qe"), { recursive: true });
mkdirSync(join(umbrella, "configs"), { recursive: true });
writeFileSync(
  join(umbrella, "configs", "clusters.yaml"),
  [
    "variables:",
    "  nodes: [1, 2]",
    "",
    "leonardo:",
    "  scheduler: slurm",
    "  default_conf:",
    '    account: "<YOUR_ACCOUNT>"',
    "  configs:",
    '    - name: "crab_run_{nodes}"',
    '      nodes: "{nodes}"',
    '    - name: "crab_qe_{nodes}"',
    '      nodes: "{nodes}"',
    "",
  ].join("\n"),
);

// Jobs files for the Open dialog: a shipped example (the editor reads it), a copy to replace, and
// a hand-written file the editor refuses with a reason.
const smoke = readFileSync(join(repoRoot, "examples/sbatchman/smoke.yaml"), "utf8");
writeFileSync(join(umbrella, "benchmarks", "blink", "smoke.yaml"), smoke);
writeFileSync(join(umbrella, "benchmarks", "blink", "taken.yaml"), smoke);
writeFileSync(
  join(umbrella, "benchmarks", "blink", "hand-written.yaml"),
  "configs: ../../.local/configs.yaml\njobs:\n  - config: crab_run_1\n    tag: by-hand\n    command: srun hostname\n",
);

export default defineConfig({
  testDir: "tests/e2e",
  // The Remotes page and everything that drives a cluster through it are unhooked on this line
  // (ADR-048); the specs stay in the tree. partner_path.spec.ts is rewritten for the local
  // umbrella in plan 154 S17.
  testIgnore: ["**/remotes*.spec.ts", "**/progress.spec.ts", "**/partner_path.spec.ts"],
  timeout: 30_000,
  retries: 0,
  // One server and one profile store serve every spec, and some specs add remotes: run
  // the specs one after another so they cannot see each other's state.
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: `${repoRoot}/.venv/bin/crab web --no-browser --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    env: {
      CRAB_WEB_CONFIG_DIR: join(scratch, "config"),
      CRAB_WEB_DATA_DIR: join(scratch, "data"),
      // Local-scheduler job records live under $XDG_STATE_HOME/crab, never ~/.local/state.
      XDG_STATE_HOME: join(scratch, "state"),
      // The Wrappers spec reads a fixed, offline wrappers folder instead of the developer's
      // clone (whose status would ask GitHub).
      CRAB_PATH_WRAPPERS: join(repoRoot, "tests/fixtures/wrappers"),
      CRAB_UMBRELLA_ROOT: umbrella,
    },
  },
});
