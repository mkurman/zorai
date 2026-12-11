import { useEffect } from "react";
import { create } from "zustand";
import { useAgentStore, type AgentThread } from "@/lib/agentStore";
import { getBridge } from "@/lib/bridge";
import { ZORAI_THREAD_FORCE_RELOAD_EVENT } from "@/zorai/shell/zoraiNavigationEvents";
import {
  ANTIGRAVITY_CHECKING_DELAY_MS,
  ANTIGRAVITY_CHECKING_NOTE,
  ANTIGRAVITY_REPLACE_CONFIRMATION,
  antigravityActionNoteFor,
  antigravityNoteFor,
  antigravityThreadId,
  claimAutoRefresh,
  releaseAutoRefresh,
  type AntigravityNote,
  type AntigravityRefreshResult,
} from "./antigravityRefresh";

type AntigravityNotesState = {
  notes: Record<string, AntigravityNote>;
  setNote: (threadId: string, note: AntigravityNote | null) => void;
};

const useAntigravityNotes = create<AntigravityNotesState>((set) => ({
  notes: {},
  setNote: (threadId, note) => set((state) => {
    const notes = { ...state.notes };
    if (note) notes[threadId] = note;
    else delete notes[threadId];
    return { notes };
  }),
}));

export function reloadThreadAfterAntigravityChange(threadId: string, result: AntigravityRefreshResult): boolean {
  if (!result.applied && result.status !== "replaced") return false;
  window.dispatchEvent(new CustomEvent(ZORAI_THREAD_FORCE_RELOAD_EVENT, { detail: { daemonThreadId: threadId } }));
  return true;
}

const fadeTimers = new Map<string, ReturnType<typeof setTimeout>>();

function showNote(threadId: string, note: AntigravityNote | null) {
  clearTimeout(fadeTimers.get(threadId));
  fadeTimers.delete(threadId);
  useAntigravityNotes.getState().setNote(threadId, note);
  if (note?.fadeAfterMs != null) {
    fadeTimers.set(threadId, setTimeout(() => showNote(threadId, null), note.fadeAfterMs));
  }
}

export async function runAntigravityRefresh(threadId: string, manual: boolean): Promise<void> {
  const refresh = getBridge()?.agentRefreshAntigravityThread;
  if (!refresh) {
    if (!manual) releaseAutoRefresh(threadId);
    return;
  }
  let settled = false;
  const checking = setTimeout(() => {
    if (!settled) showNote(threadId, ANTIGRAVITY_CHECKING_NOTE);
  }, ANTIGRAVITY_CHECKING_DELAY_MS);
  const result: AntigravityRefreshResult = await refresh(threadId, "apply").catch((error: unknown) => ({
    status: "unavailable" as const,
    new_count: 0,
    applied: false,
    error: error instanceof Error ? error.message : String(error),
  }));
  settled = true;
  clearTimeout(checking);
  if (!manual && result.status === "busy") releaseAutoRefresh(threadId);
  reloadThreadAfterAntigravityChange(threadId, result);
  showNote(threadId, antigravityNoteFor(result, manual));
}

export function refreshAntigravityNow(threadId: string): void {
  void runAntigravityRefresh(threadId, true);
}

type ThreadOpener = {
  refreshThreadList: () => Promise<void>;
  openThread: (threadId: string) => void;
};

async function runAntigravityAction(threadId: string, mode: "import_copy" | "replace"): Promise<AntigravityRefreshResult> {
  const refresh = getBridge()?.agentRefreshAntigravityThread;
  if (!refresh) return { status: "unavailable", new_count: 0, applied: false, error: "Not available in this build." };
  showNote(threadId, { ...ANTIGRAVITY_CHECKING_NOTE, text: mode === "replace" ? "Replacing with Antigravity's copy…" : "Opening Antigravity's copy…" });
  const result: AntigravityRefreshResult = await refresh(threadId, mode).catch((error: unknown) => ({
    status: "unavailable" as const,
    new_count: 0,
    applied: false,
    error: error instanceof Error ? error.message : String(error),
  }));
  reloadThreadAfterAntigravityChange(threadId, result);
  showNote(threadId, antigravityActionNoteFor(mode, result));
  return result;
}

async function openDaemonThread(daemonThreadId: string, opener: ThreadOpener): Promise<void> {
  await opener.refreshThreadList();
  const store = useAgentStore.getState();
  let localId = store.threads.find((thread) => thread.daemonThreadId === daemonThreadId)?.id ?? null;
  if (!localId) {
    localId = store.createThread({ title: "Antigravity copy" });
    store.setThreadDaemonId(localId, daemonThreadId);
  }
  opener.openThread(localId);
}

export async function openAntigravityCopy(threadId: string, opener: ThreadOpener): Promise<void> {
  const result = await runAntigravityAction(threadId, "import_copy");
  if (result.status === "imported" && result.target_thread_id) await openDaemonThread(result.target_thread_id, opener);
}

export async function replaceWithAntigravityCopy(threadId: string, opener: ThreadOpener): Promise<void> {
  if (!window.confirm(ANTIGRAVITY_REPLACE_CONFIRMATION)) return;
  const result = await runAntigravityAction(threadId, "replace");
  if (result.status === "replaced") await opener.refreshThreadList();
}

export function useAntigravityRefresh(thread: AgentThread | null | undefined, streaming: boolean, opener: ThreadOpener) {
  const threadId = antigravityThreadId(thread);
  const note = useAntigravityNotes((state) => (threadId ? state.notes[threadId] ?? null : null));

  useEffect(() => {
    if (!threadId || streaming || !claimAutoRefresh(threadId)) return;
    void runAntigravityRefresh(threadId, false);
  }, [threadId, streaming]);

  return {
    note,
    dismiss: () => { if (threadId) showNote(threadId, null); },
    refreshNow: threadId ? () => refreshAntigravityNow(threadId) : null,
    openCopy: () => { if (threadId) void openAntigravityCopy(threadId, opener); },
    replace: () => { if (threadId && !streaming) void replaceWithAntigravityCopy(threadId, opener); },
  };
}

export function AntigravityRefreshNote({ note, onDismiss, onOpenCopy, onReplace }: {
  note: AntigravityNote | null;
  onDismiss: () => void;
  onOpenCopy: () => void;
  onReplace: () => void;
}) {
  if (!note) return null;
  return (
    <div className={`zorai-thread-upstream-note zorai-thread-upstream-note--${note.kind}`} role="status">
      <span>{note.text}</span>
      {note.kind === "diverged" ? (
        <>
          <button type="button" onClick={onOpenCopy}>Open Antigravity's copy</button>
          <button type="button" onClick={onReplace}>Replace with Antigravity's copy…</button>
        </>
      ) : null}
      {note.dismissible ? <button type="button" onClick={onDismiss}>Dismiss</button> : null}
    </div>
  );
}
