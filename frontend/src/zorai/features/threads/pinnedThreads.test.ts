import { describe, expect, it, vi } from "vitest";
import { splitPinnedThreads, threadPinMenuItems, usePinnedThreadStore } from "./pinnedThreads";
import { threadRowMenuItems } from "./ThreadsRail";

const row = (id: string, daemonThreadId: string | null = id) => ({ id, daemonThreadId });

describe("pinned threads", () => {
  it("lifts a pinned thread above the list even when the date filter would hide it", () => {
    const old = row("old");
    const recent = row("recent");
    const { pinned, rest } = splitPinnedThreads([old, recent], [recent], ["old"]);
    expect(pinned).toEqual([old]);
    expect(rest).toEqual([recent]);
  });

  it("shows a pinned thread only once, in the pinned section, in pin order", () => {
    const a = row("local-a", "a");
    const b = row("local-b", "b");
    const { pinned, rest } = splitPinnedThreads([a, b], [a, b], ["b", "a"]);
    expect(pinned).toEqual([b, a]);
    expect(rest).toEqual([]);
  });

  it("keeps another agent's pinned thread out of a specific agent's tab", () => {
    const mine = row("mine");
    const { pinned } = splitPinnedThreads([mine], [mine], ["other-agent-thread"]);
    expect(pinned).toEqual([]);
  });

  it("offers Pin and Unpin from the right-click menu only for threads the daemon can store", () => {
    const base = { active: false, unread: false, daemonThreadId: "d1", tintItem: { key: "tint", label: "Tint", children: [] }, onOpen: vi.fn(), onOpenSplit: vi.fn(), onMarkUnread: vi.fn(), onStartRename: vi.fn(), onDelete: vi.fn() };
    const onTogglePin = vi.fn();
    expect(threadRowMenuItems({ ...base, pinned: false, onTogglePin }).find((item) => item.key === "pin")?.label).toBe("Pin");
    const unpin = threadRowMenuItems({ ...base, pinned: true, onTogglePin }).find((item) => item.key === "pin");
    expect(unpin?.label).toBe("Unpin");
    unpin?.onSelect?.();
    expect(onTogglePin).toHaveBeenCalledOnce();
    expect(threadRowMenuItems({ ...base, onTogglePin: null }).some((item) => item.key === "pin")).toBe(false);
  });

  it("lets tab and title menus pin a thread so it can be pinned from wherever it is open", () => {
    usePinnedThreadStore.getState().apply([]);
    const [pin] = threadPinMenuItems(row("local", "daemon-1"));
    expect(pin.label).toBe("Pin");
    pin.onSelect?.();
    expect(usePinnedThreadStore.getState().ids).toEqual(["daemon-1"]);
    const [unpin] = threadPinMenuItems(row("local", "daemon-1"));
    expect(unpin.label).toBe("Unpin");
    unpin.onSelect?.();
    expect(usePinnedThreadStore.getState().ids).toEqual([]);
    expect(threadPinMenuItems(row("draft", null))).toEqual([]);
  });
});
