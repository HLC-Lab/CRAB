import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// E2E against a real `crab web` started on throwaway data dirs, so the
// developer's actual library/profiles are never touched. The committed static
// build is what gets served — run `npm run build` first (make verify-full does).
const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const scratch = mkdtempSync(join(tmpdir(), "crab-e2e-"));
// Another port lets two halves of the suite (`--shard`) run side by side, each with its own server.
const PORT = Number(process.env.CRAB_E2E_PORT ?? 8878);

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  retries: 0,
  // One server and one profile store serve every spec, and some specs add remotes: run
  // the specs one after another so they cannot see each other's state.
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
    // The map is drawn with WebGL 2, which a headless browser does not give by itself: ANGLE over
    // EGL where there is a GPU, software GL where there is none.
    launchOptions: {
      args: ["--use-angle=gl-egl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
    },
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
    },
  },
});
