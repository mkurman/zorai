import { describe, expect, it, vi } from "vitest";
import { useAgentStore, type AgentThread } from "@/lib/agentStore";
import { LAST_SESSION_STORAGE_KEY, readSavedSession, restoredSplitFor, restoreSavedLayout, savedSessionFor, whenThreadsLoaded } from "./sessionRestore";
import { splitGroups, splitIsParked, splitLayoutTree, splitPaneIds, useThreadSplitStore, type ThreadSplitNode } from "./threadSplitModel";

const thread = (id: string, daemonThreadId: string | null) => ({ id, daemonThreadId }) as AgentThread;

describe("session restore", () => {
  it("saves daemon thread ids, because local ids are regenerated on every launch", () => {
    const threads = [thread("local-1", "thread-a"), thread("local-2", null), thread("local-3", "thread-c")];
    expect(savedSessionFor(threads, ["local-1", "local-2", "thread-c", "local-3"], "local-3")).toEqual({
      tabs: ["thread-a", "thread-c"],
      active: "thread-c",
    });
    expect(savedSessionFor(threads, [], "local-2").active).toBeNull();
  });

  it("ignores missing or corrupt saved state instead of breaking startup", () => {
    const storage = (value: string | null) => ({ getItem: () => value, setItem: () => {} });
    expect(readSavedSession(storage(null))).toEqual({ tabs: [], active: null });
    expect(readSavedSession(storage("{oops"))).toEqual({ tabs: [], active: null });
    expect(readSavedSession(storage(JSON.stringify({ tabs: ["thread-a", 4, ""], active: "thread-a" })))).toEqual({ tabs: ["thread-a"], active: "thread-a" });
    expect(LAST_SESSION_STORAGE_KEY).toBe("zorai-last-session");
  });

  it("brings back the split layout across launches, dropping threads that no longer exist", () => {
    const before = [thread("local-1", "thread-a"), thread("local-2", "thread-b"), thread("local-3", "thread-c")];
    const saved = savedSessionFor(before, [], "local-1", splitLayoutTree("main-bottom", ["local-1", "local-2", "local-3"]));
    expect(splitPaneIds(saved.split ?? null)).toEqual(["thread-a", "thread-b", "thread-c"]);
    const storage = { getItem: () => JSON.stringify(saved), setItem: () => {} };
    const restored = readSavedSession(storage).split;
    const afterRelaunch = [thread("new-1", "thread-a"), thread("new-3", "thread-c")];
    expect(restoredSplitFor(afterRelaunch, restored)).toEqual({
      kind: "split", direction: "column", children: [{ kind: "pane", id: "new-1" }, { kind: "pane", id: "new-3" }],
    });
    expect(restoredSplitFor([thread("new-1", "thread-a")], restored)).toBeNull();
    expect(readSavedSession({ getItem: () => JSON.stringify({ tabs: [], active: null, split: { kind: "split", children: "x" } }), setItem: () => {} }).split).toBeUndefined();
  });

  it("reopens a locked group still locked and parked behind the thread that was on screen", () => {
    const threads = [thread("l-a", "a"), thread("l-b", "b"), thread("l-x", "x")];
    const saved = savedSessionFor(threads, [], "l-x", splitLayoutTree("columns", ["l-a", "l-b"]), true);
    useThreadSplitStore.getState().clear();
    useAgentStore.setState({ threads });
    restoreSavedLayout(readSavedSession({ getItem: () => JSON.stringify(saved), setItem: () => {} }));
    const state = useThreadSplitStore.getState();
    expect(state.locked).toBe(true);
    expect(splitIsParked({ ...state, locked: false }, "l-x")).toBe(true);
    useThreadSplitStore.getState().clear();
  });

  it("brings back every group with its own lock, not just the one on screen", () => {
    const threads = ["a", "b", "x", "y"].map((id) => thread(`l-${id}`, id));
    const pair = (first: string, second: string) => splitLayoutTree("columns", [first, second]) as ThreadSplitNode;
    const saved = savedSessionFor(threads, [], "l-x", pair("l-x", "l-y"), false, [{ root: pair("l-a", "l-b"), focusedId: null, locked: true }]);
    useThreadSplitStore.getState().clear();
    useAgentStore.setState({ threads });
    restoreSavedLayout(readSavedSession({ getItem: () => JSON.stringify(saved), setItem: () => {} }));
    expect(splitGroups(useThreadSplitStore.getState()).map((group) => [splitPaneIds(group.root), group.locked])).toEqual([[["l-x", "l-y"], false], [["l-a", "l-b"], true]]);
    useThreadSplitStore.getState().clear();
  });

  it("waits for the thread list before restoring, so a launch without a daemon connection does not throw the saved layout away", () => {
    useAgentStore.setState({ threads: [] });
    const restore = vi.fn();
    whenThreadsLoaded(restore, 60_000);
    expect(restore).not.toHaveBeenCalled();
    useAgentStore.setState({ threads: [thread("local-1", "thread-a")] });
    expect(restore).toHaveBeenCalledTimes(1);
    useAgentStore.setState({ threads: [thread("local-1", "thread-a"), thread("local-2", "thread-b")] });
    expect(restore).toHaveBeenCalledTimes(1);
  });
});
