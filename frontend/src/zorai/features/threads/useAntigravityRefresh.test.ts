import { afterEach, describe, expect, it, vi } from "vitest";
import { ZORAI_THREAD_FORCE_RELOAD_EVENT } from "@/zorai/shell/zoraiNavigationEvents";
import { reloadThreadAfterAntigravityChange } from "./useAntigravityRefresh";

function listenForReloads(): string[] {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const reloaded: string[] = [];
  target.addEventListener(ZORAI_THREAD_FORCE_RELOAD_EVENT, (event) => {
    reloaded.push((event as CustomEvent<{ daemonThreadId: string }>).detail.daemonThreadId);
  });
  return reloaded;
}

describe("reload after an Antigravity refresh", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("forces a reload once the daemon applied missing messages, so they show without sending another prompt", () => {
    const reloaded = listenForReloads();
    expect(reloadThreadAfterAntigravityChange("daemon-1", { status: "stale", new_count: 2, applied: true })).toBe(true);
    expect(reloadThreadAfterAntigravityChange("daemon-2", { status: "replaced", new_count: 0, applied: false })).toBe(true);
    expect(reloaded).toEqual(["daemon-1", "daemon-2"]);
  });

  it("leaves the thread alone when nothing changed, so a running turn is not disturbed", () => {
    const reloaded = listenForReloads();
    for (const status of ["up_to_date", "busy", "diverged", "unavailable"] as const) {
      expect(reloadThreadAfterAntigravityChange("daemon-1", { status, new_count: 0, applied: false })).toBe(false);
    }
    expect(reloaded).toEqual([]);
  });
});
