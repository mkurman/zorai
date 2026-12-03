import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANTIGRAVITY_REPLACE_CONFIRMATION,
  antigravityActionNoteFor,
  antigravityNoteFor,
  antigravityRefreshMenuItems,
  antigravityThreadId,
  claimAutoRefresh,
  releaseAutoRefresh,
  resetAutoRefreshCache,
} from "./antigravityRefresh";

describe("Antigravity background refresh", () => {
  beforeEach(() => resetAutoRefreshCache());

  it("checks each thread once per session so reopening a thread does not respawn agy every time", () => {
    expect(claimAutoRefresh("t1")).toBe(true);
    expect(claimAutoRefresh("t1")).toBe(false);
    expect(claimAutoRefresh("t2")).toBe(true);
  });

  it("lets a thread that was busy be checked again once its turn is over", () => {
    expect(claimAutoRefresh("t1")).toBe(true);
    releaseAutoRefresh("t1");
    expect(claimAutoRefresh("t1")).toBe(true);
  });

  it("only treats saved threads linked to an Antigravity session as refreshable", () => {
    expect(antigravityThreadId({ daemonThreadId: "d1", upstreamProvider: "antigravity-cli", upstreamThreadId: "s1" })).toBe("d1");
    expect(antigravityThreadId({ daemonThreadId: "d1", upstreamProvider: "antigravity-cli", upstreamThreadId: " " })).toBeNull();
    expect(antigravityThreadId({ daemonThreadId: "d1", upstreamProvider: "claude-code-cli", upstreamThreadId: "s1" })).toBeNull();
    expect(antigravityThreadId({ daemonThreadId: null, upstreamProvider: "antigravity-cli", upstreamThreadId: "s1" })).toBeNull();
  });
});

describe("Antigravity refresh note", () => {
  it("tells the user how many messages arrived and fades away on its own", () => {
    const note = antigravityNoteFor({ status: "stale", new_count: 3, applied: true }, false);
    expect(note?.text).toBe("Updated from Antigravity · 3 new messages");
    expect(note?.dismissible).toBe(true);
    expect(note?.fadeAfterMs).toBeGreaterThan(0);
    expect(antigravityNoteFor({ status: "stale", new_count: 1, applied: true }, false)?.text).toBe("Updated from Antigravity · 1 new message");
  });

  it("keeps a divergence note until dismissed and offers no destructive action", () => {
    const note = antigravityNoteFor({ status: "diverged", new_count: 0, applied: false }, false);
    expect(note?.text).toBe("Antigravity's copy of this thread differs from Zorai's.");
    expect(note?.dismissible).toBe(true);
    expect(note?.fadeAfterMs).toBeNull();
  });

  it("stays silent on background checks that found nothing or could not reach agy", () => {
    for (const status of ["up_to_date", "busy", "unavailable"] as const) {
      expect(antigravityNoteFor({ status, new_count: 0, applied: false, error: "agy missing" }, false), status).toBeNull();
    }
  });

  it("answers a manual refresh quietly even when nothing changed", () => {
    for (const status of ["up_to_date", "busy", "unavailable"] as const) {
      const note = antigravityNoteFor({ status, new_count: 0, applied: false }, true);
      expect(note?.kind, status).toBe("quiet");
      expect(note?.fadeAfterMs, status).toBeGreaterThan(0);
    }
  });
});

describe("Antigravity refresh menu entry", () => {
  it("is shared by every menu and hidden when the thread is not run by Antigravity", () => {
    expect(antigravityRefreshMenuItems(null)).toEqual([]);
    const refresh = vi.fn();
    const [item] = antigravityRefreshMenuItems(refresh);
    expect(item).toMatchObject({ key: "refresh-antigravity", label: "Refresh from Antigravity" });
    item.onSelect?.();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("Antigravity divergence actions", () => {
  it("warns before replacing that a backup fork is made and the session link is kept", () => {
    expect(ANTIGRAVITY_REPLACE_CONFIRMATION).toMatch(/backup fork/);
    expect(ANTIGRAVITY_REPLACE_CONFIRMATION).toMatch(/same Antigravity session/);
  });

  it("confirms a replacement and points at the saved fork", () => {
    const note = antigravityActionNoteFor("replace", { status: "replaced", new_count: 4, applied: true, target_thread_id: "fork-1" });
    expect(note?.text).toMatch(/saved as a fork/);
  });

  it("navigates instead of leaving a note after opening the copy", () => {
    expect(antigravityActionNoteFor("import_copy", { status: "imported", new_count: 4, applied: true, target_thread_id: "c1" })).toBeNull();
  });

  it("keeps a failed action visible with the daemon's reason until dismissed", () => {
    const note = antigravityActionNoteFor("replace", { status: "unavailable", new_count: 0, applied: false, error: "agy timed out" });
    expect(note?.text).toBe("Couldn't replace this thread: agy timed out");
    expect(note?.fadeAfterMs).toBeNull();
    expect(note?.dismissible).toBe(true);
  });

  it("asks to wait while a turn runs instead of replacing mid-turn", () => {
    expect(antigravityActionNoteFor("replace", { status: "busy", new_count: 0, applied: false })?.text).toMatch(/turn is running/);
  });
});
