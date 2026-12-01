/**
 * "Sync now": the shared store behind the three buttons (top bar, Saved block, Configs line)
 * and its pure helpers. Mocks the API client, the true I/O boundary.
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => {
  class ApiError extends Error {
    code: string;
    status: number;
    detail?: string;
    constructor(env: { code: string; message: string; detail?: string }, status: number) {
      super(env.message);
      this.code = env.code;
      this.detail = env.detail;
      this.status = status;
    }
  }
  return { api: { umbrella: { syncStatus: vi.fn(), sync: vi.fn() } }, ApiError };
});

import { api, ApiError } from "@/api/client";
import type { SyncResult, SyncStatus } from "@/api/types";
import { cleanSyncOutput, summarizeSync, syncButtonState, syncErrorText } from "@/lib/umbrellaSync";
import { useUmbrellaSyncStore } from "@/stores/umbrellaSync";

const statusMock = vi.mocked(api.umbrella.syncStatus);
const syncMock = vi.mocked(api.umbrella.sync);

function status(over: Partial<SyncStatus> = {}): SyncStatus {
  return {
    ready: true,
    reason: "",
    config_file: "/home/me/.config/sbatchman/remotes-config.toml",
    blocks: [{ cluster: "cluster-a", alias: "a", remote: "~/umbrella" }],
    running: false,
    ...over,
  };
}

function result(over: Partial<SyncResult> = {}): SyncResult {
  return {
    ok: true,
    message: "Synced 1 cluster",
    blocks: [{ alias: "a", cluster: "cluster-a", ok: true, detail: "" }],
    exit_code: 0,
    output_tail: ["✓ a done"],
    seconds: 4.2,
    ...over,
  };
}

const NOT_READY =
  "No sync block for this umbrella in /home/me/.config/sbatchman/remotes-config.toml. Run `./install.sh --role laptop --sync-cluster NAME --sync-remote PATH`.";

beforeEach(() => {
  setActivePinia(createPinia());
  statusMock.mockReset();
  syncMock.mockReset();
});

describe("status and the button state", () => {
  it("loadStatus fills ready and reason; the button is disabled with the backend's reason", async () => {
    statusMock.mockResolvedValue(status({ ready: false, reason: NOT_READY, blocks: [] }));
    const s = useUmbrellaSyncStore();
    await s.loadStatus();
    expect(s.status?.ready).toBe(false);
    expect(s.status?.reason).toBe(NOT_READY);
    expect(s.button).toEqual({ disabled: true, label: "Sync now", reason: NOT_READY });
  });

  it("a ready status enables the button", async () => {
    statusMock.mockResolvedValue(status());
    const s = useUmbrellaSyncStore();
    await s.loadStatus();
    expect(s.button).toEqual({ disabled: false, label: "Sync now", reason: "" });
  });

  it("a status that cannot be read disables the button with that message", async () => {
    statusMock.mockRejectedValue(
      new ApiError({ code: "input_error", message: "No umbrella here." }, 422),
    );
    const s = useUmbrellaSyncStore();
    await s.loadStatus();
    expect(s.status).toBeNull();
    expect(s.button.disabled).toBe(true);
    expect(s.button.reason).toBe("No umbrella here.");
  });

  it("before the first answer the button is disabled and says it is checking", () => {
    const b = syncButtonState(null, "", false);
    expect(b.disabled).toBe(true);
    expect(b.reason).toBe("Checking the sync setup…");
  });

  it("a sync running elsewhere (status.running) disables the button too", () => {
    const b = syncButtonState(status({ running: true }), "", false);
    expect(b).toEqual({ disabled: true, label: "Syncing…", reason: "A sync is already running" });
  });
});

describe("run", () => {
  it("sets running, calls POST once, stores the result; a second run meanwhile does nothing", async () => {
    statusMock.mockResolvedValue(status());
    let finish: (r: SyncResult) => void = () => undefined;
    syncMock.mockReturnValue(new Promise<SyncResult>((res) => (finish = res)));
    const s = useUmbrellaSyncStore();
    await s.loadStatus();

    const first = s.run();
    expect(s.running).toBe(true);
    expect(s.button).toEqual({ disabled: true, label: "Syncing…", reason: "" });
    await s.run();
    expect(syncMock).toHaveBeenCalledTimes(1);

    finish(result());
    await first;
    expect(s.running).toBe(false);
    expect(s.result?.seconds).toBe(4.2);
    expect(syncMock).toHaveBeenCalledTimes(1);
  });

  it("reloads the status after a run", async () => {
    statusMock.mockResolvedValue(status());
    syncMock.mockResolvedValue(result());
    const s = useUmbrellaSyncStore();
    await s.loadStatus();
    expect(statusMock).toHaveBeenCalledTimes(1);
    await s.run();
    expect(statusMock).toHaveBeenCalledTimes(2);
  });

  it("reloads the status after a failed run too", async () => {
    statusMock.mockResolvedValue(status());
    syncMock.mockRejectedValue(new ApiError({ code: "conflict", message: "busy" }, 409));
    const s = useUmbrellaSyncStore();
    await s.run();
    expect(statusMock).toHaveBeenCalledTimes(1);
  });

  it("a new run clears the previous result", async () => {
    statusMock.mockResolvedValue(status());
    syncMock.mockResolvedValueOnce(result({ ok: false, seconds: 1 }));
    const s = useUmbrellaSyncStore();
    await s.run();
    expect(s.summary?.ok).toBe(false);
    let finish: (r: SyncResult) => void = () => undefined;
    syncMock.mockReturnValueOnce(new Promise<SyncResult>((res) => (finish = res)));
    const second = s.run();
    expect(s.summary).toBeNull();
    finish(result());
    await second;
    expect(s.summary?.ok).toBe(true);
  });

  it("the three buttons share one store and so one running state", async () => {
    statusMock.mockResolvedValue(status());
    let finish: (r: SyncResult) => void = () => undefined;
    syncMock.mockReturnValue(new Promise<SyncResult>((res) => (finish = res)));
    const topBar = useUmbrellaSyncStore();
    const savedBlock = useUmbrellaSyncStore();
    const configsLine = useUmbrellaSyncStore();
    expect(savedBlock).toBe(topBar);
    expect(configsLine).toBe(topBar);
    await topBar.loadStatus();
    const pending = topBar.run();
    expect(savedBlock.button.label).toBe("Syncing…");
    expect(configsLine.button.disabled).toBe(true);
    finish(result());
    await pending;
    expect(configsLine.button.label).toBe("Sync now");
  });
});

describe("what the result says", () => {
  it("an ok result is Synced with the seconds", async () => {
    statusMock.mockResolvedValue(status());
    syncMock.mockResolvedValue(result({ seconds: 4.2 }));
    const s = useUmbrellaSyncStore();
    await s.run();
    expect(s.summary).toEqual({ ok: true, text: "Synced (4.2 s)" });
  });

  it("a failed block names its alias and detail", () => {
    const r = result({
      ok: false,
      blocks: [
        { alias: "a", cluster: "cluster-a", ok: true, detail: "" },
        { alias: "lab", cluster: "lab", ok: false, detail: "rsync exit 255" },
      ],
    });
    expect(summarizeSync(r)).toEqual({ ok: false, text: "lab failed: rsync exit 255" });
  });

  it("two failed blocks are both named", () => {
    const r = result({
      ok: false,
      blocks: [
        { alias: "a", cluster: "cluster-a", ok: false, detail: "no result line" },
        { alias: "lab", cluster: "lab", ok: false, detail: "" },
      ],
    });
    expect(summarizeSync(r).text).toBe("a failed: no result line; lab failed");
  });

  it("a failure with no failed block (a timeout) shows the backend message", () => {
    const r = result({ ok: false, blocks: [], message: "Stopped after 300 s", exit_code: null });
    expect(summarizeSync(r)).toEqual({ ok: false, text: "Stopped after 300 s" });
  });

  it("409 conflict says a sync is already running", async () => {
    syncMock.mockRejectedValue(new ApiError({ code: "conflict", message: "Sync busy." }, 409));
    statusMock.mockResolvedValue(status());
    const s = useUmbrellaSyncStore();
    await s.run();
    expect(s.summary).toEqual({ ok: false, text: "A sync is already running" });
    expect(s.result).toBeNull();
  });

  it("sbatchman_missing and input_error show the backend message", async () => {
    statusMock.mockResolvedValue(status());
    const s = useUmbrellaSyncStore();
    syncMock.mockRejectedValueOnce(
      new ApiError({ code: "sbatchman_missing", message: "sbatchman is not installed." }, 409),
    );
    await s.run();
    expect(s.summary).toEqual({ ok: false, text: "sbatchman is not installed." });
    syncMock.mockRejectedValueOnce(new ApiError({ code: "input_error", message: NOT_READY }, 422));
    await s.run();
    expect(s.summary).toEqual({ ok: false, text: NOT_READY });
  });

  it("syncErrorText keeps only the conflict special", () => {
    expect(syncErrorText("conflict", "x")).toBe("A sync is already running");
    expect(syncErrorText("sbatchman_missing", "no sbatchman")).toBe("no sbatchman");
    expect(syncErrorText("network_error", "Cannot reach the dashboard backend.")).toBe(
      "Cannot reach the dashboard backend.",
    );
  });
});

describe("after a save", () => {
  it("clearResult drops the old result, which no longer describes the saved files", async () => {
    statusMock.mockResolvedValue(status());
    syncMock.mockResolvedValue(result());
    const s = useUmbrellaSyncStore();
    await s.run();
    expect(s.summary?.ok).toBe(true);
    s.clearResult();
    expect(s.summary).toBeNull();
    expect(s.result).toBeNull();
  });

  it("clearResult leaves a run in progress alone", async () => {
    statusMock.mockResolvedValue(status());
    let finish: (r: SyncResult) => void = () => undefined;
    syncMock.mockReturnValue(new Promise<SyncResult>((res) => (finish = res)));
    const s = useUmbrellaSyncStore();
    const pending = s.run();
    s.clearResult();
    expect(s.running).toBe(true);
    finish(result());
    await pending;
    expect(s.summary?.ok).toBe(true);
  });
});

describe("cleanSyncOutput", () => {
  const blocks = [{ alias: "a", cluster: "cluster-a" }];
  const two = [
    { alias: "a", cluster: "cluster-a" },
    { alias: "b", cluster: "cluster-b" },
  ];
  const RULE = "─".repeat(70);

  it("empty input gives no lines", () => {
    expect(cleanSyncOutput([], blocks)).toEqual([]);
    expect(cleanSyncOutput([], [])).toEqual([]);
  });

  it("drops lines made only of rule characters and spaces", () => {
    const lines = [
      RULE,
      "building file list",
      "  " + "━".repeat(12) + "  ",
      "═".repeat(10),
      "-".repeat(10),
    ];
    expect(cleanSyncOutput(lines, blocks)).toEqual(["building file list"]);
  });

  it("keeps the text of a header line and drops its rules", () => {
    expect(cleanSyncOutput(["── leonardo ──", `── a ${RULE}`, `b ${RULE}`], blocks)).toEqual([
      "leonardo",
      "a",
      "b",
    ]);
  });

  it("leaves short dashes in ordinary text alone", () => {
    const lines = ["--- not a rule", "sent 12 bytes -- received 3", "a-b-c"];
    expect(cleanSyncOutput(lines, blocks)).toEqual(lines);
  });

  it("masks user@host: with the cluster name when there is one block", () => {
    expect(cleanSyncOutput(["sending to name@login.example.org:~/umbrella"], blocks)).toEqual([
      "sending to cluster-a:~/umbrella",
    ]);
  });

  it("masks with the cluster of the header section above when there are several blocks", () => {
    const lines = [
      `── b ${RULE}`,
      "rsync x me@host-b.example.org:~/u",
      `── a ${RULE}`,
      "rsync y me@host-a.example.org:~/u",
    ];
    expect(cleanSyncOutput(lines, two)).toEqual([
      "b",
      "rsync x cluster-b:~/u",
      "a",
      "rsync y cluster-a:~/u",
    ]);
  });

  it("masks with remote: when the cluster is not known", () => {
    expect(cleanSyncOutput(["to me@login.example.org:~/x"], two)).toEqual(["to remote:~/x"]);
    expect(cleanSyncOutput(["to me@login.example.org:~/x"], [])).toEqual(["to remote:~/x"]);
  });

  it("leaves the done and failed lines untouched", () => {
    const lines = ["✓ umbrella done", "✗ a failed: me@login.example.org: denied"];
    expect(cleanSyncOutput(lines, blocks)).toEqual(lines);
  });
});
