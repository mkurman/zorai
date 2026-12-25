import type { AgentChatPanelRuntimeValue } from "@/components/agent-chat-panel/runtime/types";
import { normalizeBridgePayload } from "@/components/agent-chat-panel/runtime/daemonHelpers";
import { findThreadByAuthoritativeIdentity } from "@/components/agent-chat-panel/runtime/threadListQueries";
import { getAgentBridge } from "@/lib/agentDaemonConfig";
import { PRIMARY_AGENT_NAME } from "@/lib/agentNames";
import { buildHydratedRemoteThread, useAgentStore, type AgentThread, type RemoteAgentThreadRecord } from "@/lib/agentStore";
import { beginThreadLoading } from "./threadLoadingStore";
import { resolveReactChatHistoryMessageLimit } from "@/lib/chatHistoryPageSize";
import { nextSplitCandidate, splitGroupIdsWith, splitGroups, splitIsParked, splitPaneIds, useThreadSplitStore, type ThreadSplitDropZone } from "./threadSplitModel";
import { useOpenSessionTabs } from "./openSessionTabs";

export function openListedThread(runtime: AgentChatPanelRuntimeValue, listed: AgentThread): Promise<boolean> {
  const localId = ensureListedThread(listed);
  return openThreadTarget(runtime, localId);
}

export function splitCandidateFor(runtime: AgentChatPanelRuntimeValue): string | null {
  const threads = useAgentStore.getState().threads;
  const localId = (id: string) => findThreadByAuthoritativeIdentity(threads, id)?.id ?? null;
  const activeId = runtime.activeThread?.id ?? null;
  const split = useThreadSplitStore.getState();
  const parked = splitIsParked(split, activeId);
  const groupedIds = splitGroups(split).flatMap((group) => splitPaneIds(group.root));
  return nextSplitCandidate({
    activeId,
    shownIds: parked ? [] : splitPaneIds(split.root),
    openTabIds: useOpenSessionTabs.getState().ids.map(localId).filter((id): id is string => id !== null && !groupedIds.includes(id)),
    recentIds: [...runtime.filteredThreads].sort((left, right) => right.updatedAt - left.updatedAt).map((thread) => thread.id).filter((id) => !groupedIds.includes(id)),
  });
}

export function openListedThreadInSplit(runtime: AgentChatPanelRuntimeValue, listed: AgentThread, zone: ThreadSplitDropZone): void {
  const anchorId = runtime.activeThread?.id ?? null;
  const localId = ensureListedThread(listed);
  if (anchorId && anchorId !== localId) useThreadSplitStore.getState().insert(anchorId, localId, zone);
  runtime.openThread(localId, { reuseLoaded: true });
}

export function openListedThreadOutsideGroup(runtime: AgentChatPanelRuntimeValue, listed: AgentThread): Promise<string | null> {
  return openThreadOutsideGroup(runtime, ensureListedThread(listed));
}

export async function openThreadOutsideGroup(runtime: AgentChatPanelRuntimeValue, targetThreadId: string): Promise<string | null> {
  const localId = () => findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, targetThreadId)?.id ?? null;
  const known = localId();
  const { detached, setDetached } = useThreadSplitStore.getState();
  if (!known || splitGroupIdsWith(useThreadSplitStore.getState(), known).length === 0) setDetached(true);
  if (await openThreadTarget(runtime, targetThreadId, { reuseLoaded: true })) return localId();
  setDetached(detached);
  return null;
}

export async function appendThreadToGroup(runtime: AgentChatPanelRuntimeValue, targetThreadId: string, memberId: string): Promise<void> {
  const known = findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, targetThreadId)?.id;
  const localId = known ?? await openThreadOutsideGroup(runtime, targetThreadId);
  const localMemberId = findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, memberId)?.id;
  if (!localId || !localMemberId) return;
  if (!splitGroupIdsWith(useThreadSplitStore.getState(), localMemberId).includes(localId)) {
    useThreadSplitStore.getState().activate(localMemberId);
    useThreadSplitStore.getState().insertAtEdge(localId, "right");
  }
  runtime.openThread(localId, { reuseLoaded: true });
}

function ensureListedThread(listed: AgentThread): string {
  const daemonThreadId = listed.daemonThreadId?.trim() || listed.id;
  const existing = findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, daemonThreadId)
    ?? findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, listed.id);
  if (existing) return existing.id;

  const thread: AgentThread = {
    ...listed,
    daemonThreadId,
  };
  useAgentStore.setState((state) => {
    if (state.threads.some((entry) => entry.id === thread.id || entry.daemonThreadId === daemonThreadId)) {
      return {};
    }
    return {
      threads: [thread, ...state.threads],
      messages: {
        ...state.messages,
        [thread.id]: state.messages[thread.id] ?? [],
      },
      todos: {
        ...state.todos,
        [thread.id]: state.todos[thread.id] ?? [],
      },
    };
  });
  return thread.id;
}

export async function openThreadTarget(runtime: AgentChatPanelRuntimeValue, targetThreadId: string, options?: { reuseLoaded?: boolean }): Promise<boolean> {
  const target = targetThreadId.trim();
  if (!target) return false;

  const local = findThreadByAuthoritativeIdentity(runtime.threads, target)
    ?? findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, target);
  if (local) {
    runtime.openThread(local.id, options);
    return true;
  }

  const finishLoading = beginThreadLoading(target);
  try {
    const remoteThread = await fetchDaemonThread(target);
    const raced = findThreadByAuthoritativeIdentity(useAgentStore.getState().threads, target);
    if (raced) {
      runtime.openThread(raced.id);
      return true;
    }
    if (!remoteThread) return false;

    const hydrated = buildHydratedRemoteThread(
      remoteThread,
      useAgentStore.getState().agentSettings.agent_name || PRIMARY_AGENT_NAME,
    );
    if (!hydrated?.thread.daemonThreadId) return false;

    insertHydratedThread(hydrated);
    runtime.openThread(hydrated.thread.id);
    return true;
  } finally {
    finishLoading();
  }
}

async function fetchDaemonThread(daemonThreadId: string): Promise<RemoteAgentThreadRecord | null> {
  const zorai = getAgentBridge();
  if (!zorai?.agentGetThread) return null;

  const remotePayload = await zorai.agentGetThread(daemonThreadId, {
    messageLimit: resolveReactChatHistoryMessageLimit(
      useAgentStore.getState().agentSettings.react_chat_history_page_size,
    ),
    messageOffset: 0,
  }).catch(() => null);
  const remoteThread = normalizeBridgePayload(remotePayload);
  if (!remoteThread || typeof remoteThread !== "object") return null;
  const id = (remoteThread as { id?: unknown }).id;
  return typeof id === "string" && id.trim() ? remoteThread as RemoteAgentThreadRecord : null;
}

function insertHydratedThread(hydrated: ReturnType<typeof buildHydratedRemoteThread>): void {
  if (!hydrated) return;
  const daemonThreadId = hydrated.thread.daemonThreadId;
  if (!daemonThreadId) return;

  useAgentStore.setState((state) => {
    if (state.threads.some((thread) => thread.daemonThreadId === daemonThreadId)) {
      return {};
    }
    return {
      threads: [...state.threads, hydrated.thread].sort((left, right) => right.updatedAt - left.updatedAt),
      messages: {
        ...state.messages,
        [hydrated.thread.id]: hydrated.messages,
      },
      todos: {
        ...state.todos,
        [hydrated.thread.id]: state.todos[hydrated.thread.id] ?? [],
      },
    };
  });
}
