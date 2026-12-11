import { create } from "zustand";
import { getBridge } from "@/lib/bridge";
import type { CodeToolbarMenuItem } from "@/zorai/features/code/CodeToolbarMenu";

type PinnedThreadState = {
  ids: string[];
  apply: (ids: string[]) => void;
};

export const usePinnedThreadStore = create<PinnedThreadState>()((set) => ({
  ids: [],
  apply: (ids) => set({ ids }),
}));

export function pinnedThreadKey(thread: { id: string; daemonThreadId?: string | null }): string | null {
  return thread.daemonThreadId?.trim() || null;
}

function applyDaemonPins(result: unknown): void {
  if (!Array.isArray(result)) return;
  usePinnedThreadStore.getState().apply(result.filter((id): id is string => typeof id === "string" && id.length > 0));
}

export async function syncPinnedThreads(): Promise<void> {
  const result = await getBridge()?.agentListUserPinnedThreads?.().catch(() => null);
  applyDaemonPins(result);
}

export function setThreadPinned(threadId: string, pinned: boolean): void {
  const store = usePinnedThreadStore.getState();
  const rest = store.ids.filter((id) => id !== threadId);
  store.apply(pinned ? [threadId, ...rest] : rest);
  void getBridge()?.agentSetThreadUserPinned?.(threadId, pinned).then(applyDaemonPins).catch(() => undefined);
}

export function threadPinMenuItems(thread: { id: string; daemonThreadId?: string | null }): CodeToolbarMenuItem[] {
  const key = pinnedThreadKey(thread);
  if (!key) return [];
  const pinned = usePinnedThreadStore.getState().ids.includes(key);
  return [{ key: "pin", label: pinned ? "Unpin" : "Pin", onSelect: () => setThreadPinned(key, !pinned) }];
}

export function splitPinnedThreads<T extends { id: string; daemonThreadId?: string | null }>(
  tabThreads: T[],
  listedThreads: T[],
  pinnedIds: string[],
): { pinned: T[]; rest: T[] } {
  if (pinnedIds.length === 0) return { pinned: [], rest: listedThreads };
  const byKey = new Map<string, T>();
  for (const thread of tabThreads) {
    const key = pinnedThreadKey(thread);
    if (key) byKey.set(key, thread);
  }
  const pinned = pinnedIds.flatMap((id) => {
    const thread = byKey.get(id);
    return thread ? [thread] : [];
  });
  const pinnedKeys = new Set(pinned.map((thread) => pinnedThreadKey(thread)));
  return {
    pinned,
    rest: listedThreads.filter((thread) => !pinnedKeys.has(pinnedThreadKey(thread))),
  };
}
