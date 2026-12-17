import { create } from "zustand";
import { useAgentStore } from "@/lib/agentStore";

type CooperationState = {
  threadKeys: string[];
  filePath: string | null;
  open: (threadKeys: Array<string | null | undefined>, filePath?: string | null) => void;
  showFile: (filePath: string | null) => void;
  close: () => void;
};

export const useCooperationStore = create<CooperationState>((set) => ({
  threadKeys: [],
  filePath: null,
  open: (threadKeys, filePath = null) => set({ threadKeys: threadKeys.filter((key): key is string => Boolean(key)), filePath }),
  showFile: (filePath) => set({ filePath }),
  close: () => set({ threadKeys: [], filePath: null }),
}));

export function cooperationMatchesThread(threadKeys: readonly string[], thread: { id: string; daemonThreadId?: string | null }): boolean {
  return threadKeys.includes(thread.id) || Boolean(thread.daemonThreadId && threadKeys.includes(thread.daemonThreadId));
}

function activeThread() {
  const { threads, activeThreadId } = useAgentStore.getState();
  return activeThreadId ? threads.find((thread) => thread.id === activeThreadId) ?? null : null;
}

export function openActiveThreadCooperation(filePath: string): boolean {
  const thread = activeThread();
  if (!thread) return false;
  useCooperationStore.getState().open([thread.id, thread.daemonThreadId], filePath);
  return true;
}
