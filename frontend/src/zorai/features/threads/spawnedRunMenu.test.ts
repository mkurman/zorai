import { describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@/lib/agentRuns";
import { spawnedRunMenuItems, type SpawnedRunMenuActions } from "./spawnedRunMenu";

function run(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run-1", task_id: "task-1", kind: "subagent", classification: "coding", title: "[Researcher] dig into logs",
    description: "", status: "in_progress", priority: "normal", progress: 0, created_at: 1, source: "agent",
    thread_id: "thread-1", session_id: "session-1", model: "gpt-6-luna", ...overrides,
  };
}

function actions(overrides: Partial<SpawnedRunMenuActions> = {}): SpawnedRunMenuActions {
  return { canOpen: true, open: vi.fn(), stop: vi.fn(), copy: vi.fn(), copyFull: vi.fn(), ...overrides };
}

const keys = (items: ReturnType<typeof spawnedRunMenuItems>) => items.map((item) => item.key);

describe("spawnedRunMenuItems", () => {
  it("stops a running agent by its task id, because the daemon cancels tasks, not runs", () => {
    const spy = actions();
    spawnedRunMenuItems(run(), spy).find((item) => item.key === "stop")?.onSelect?.();
    expect(spy.stop).toHaveBeenCalledWith("task-1");
  });

  it("offers no Stop for a finished agent or when the bridge cannot cancel", () => {
    expect(keys(spawnedRunMenuItems(run({ status: "completed" }), actions()))).not.toContain("stop");
    expect(keys(spawnedRunMenuItems(run(), actions({ stop: null })))).not.toContain("stop");
  });

  it("keeps Open Thread visible but disabled when the agent has no thread to open", () => {
    const open = spawnedRunMenuItems(run(), actions({ canOpen: false })).find((item) => item.key === "open");
    expect(open?.disabled).toBe(true);
  });

  it("only offers copies for values the run actually has, and falls back to last_error", () => {
    const spy = actions();
    const items = spawnedRunMenuItems(run({ status: "failed", session_id: null, result: "  ", error: null, last_error: "budget exceeded" }), spy);
    expect(keys(items)).not.toContain("copy-session");
    expect(keys(items)).not.toContain("copy-result");
    items.find((item) => item.key === "copy-error")?.onSelect?.();
    expect(spy.copyFull).toHaveBeenCalledWith("error", "budget exceeded");
  });

  it("asks for the full result instead of copying the run-list text, which the daemon cuts to a short preview", () => {
    const spy = actions();
    spawnedRunMenuItems(run({ status: "completed", result: "first 500 chars…" }), spy).find((item) => item.key === "copy-result")?.onSelect?.();
    expect(spy.copyFull).toHaveBeenCalledWith("result", "first 500 chars…");
    expect(spy.copy).not.toHaveBeenCalled();
  });
});
