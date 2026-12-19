import { LoadingState } from "@/components/LoadingState";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, type UIEvent } from "react";
import { threadTint, threadTintKey, tintMenuItem, tintStyle, useTintStore } from "@/zorai/features/tints/tintStore";
import { shortcutCombo, shortcutMatches } from "@/zorai/features/shortcuts/appShortcuts";
import { useSettingsStore } from "@/lib/settingsStore";
import { MemoizedToolEventRow } from "@/components/agent-chat-panel/chat-view/ToolEventRow";
import { ToolEventList } from "@/components/agent-chat-panel/chat-view/ToolEventList";
import { buildDisplayItems } from "@/components/agent-chat-panel/chat-view/helpers";
import { useAgentChatPanelRuntime } from "@/components/agent-chat-panel/runtime/context";
import {
  beginProgrammaticThreadHistoryScroll,
  consumeThreadHistoryScroll,
  endProgrammaticThreadHistoryScroll,
  fillThreadHistoryIfUnscrollable,
  resetThreadHistoryPagination,
  setFollowThreadHistoryBottom,
  shouldFollowThreadHistoryBottom,
  threadHasOlderHistory,
} from "@/components/agent-chat-panel/runtime/threadHistoryScroll";
import { useAgentStore, type AgentMessage, type AgentThread } from "@/lib/agentStore";
import { fetchAgentTasksFiltered, type AgentQueueTask } from "@/lib/agentTaskQueue";
import { ThreadFilePreviewOverlay } from "./ThreadFilePreviewOverlay";
import { ThreadComposer } from "./ThreadComposer";
import { ThreadCompactSessionBar } from "./ThreadCompactSessionBar";
import { ThreadActivityRow } from "./ThreadActivityRow";
import { ThreadTurnActivityList } from "./ThreadTurnActivityList";
import { groupTurnActivity, liveModelThinking } from "./threadTurnActivity";
import { classifySystemNotice, classifyThreadActivityMessage } from "./threadActivityModel";
import { endThreadCompaction, messageTimeMs, useThreadCompaction } from "./threadCompactionStatus";
import { isCompactionArtifactMessage } from "@/components/agent-chat-panel/chat-view/compactionArtifact";
import { ThreadHandoffControl } from "./ThreadHandoffControl";
import { ThreadGatewayControl } from "./ThreadGatewayControl";
import { ThreadOperationsControl } from "./ThreadOperationsControl";
import { ZoraiBrandMark } from "../../shell/ZoraiIcons";
import { ThreadParticipantsDrawer } from "./ThreadParticipantsDrawer";
import { buildThreadAgentOptions, builtinThreadAgentOptions } from "./threadHandoffModel";
import { useThreadSpeech } from "./useThreadSpeech";
import {
  NativeThreadMessageBubble,
  ThreadMessageActionsProvider,
  shouldOfferMessageRetry,
  type ThreadMessageActions,
} from "./NativeThreadMessageBubble";
import { ThreadRetryStatusBanner } from "./ThreadRetryStatusBanner";
import { useThreadRetryStatus } from "./threadRetryStatus";
import { resolveThreadOwnerRuntimeProfile } from "./threadOwnerRuntime";
import { navigateZorai, requestThreadRename, type ZoraiReturnTarget } from "../../shell/zoraiNavigationEvents";
import { isThreadLoading, shouldShowConversationSkeleton, useThreadLoadingStore } from "./threadLoadingStore";
import { threadReadKey, useThreadReadStateStore } from "./threadReadStateStore";
import { useThreadRailTabStore } from "./threadRailTabStore";
import { useAgentDisplayName } from "@/lib/useAgentDisplayName";
import { resolveThreadCreationAgent } from "./threadFilterModel";
import { DelegatedSessionSlot } from "./DelegatedSessionBar";
import { ThreadFindBar } from "./ThreadFindBar";
import { ThreadSessionTabs } from "./SessionTabStrip";
import { threadMessageItemKey } from "./threadMessageWindow";
import { ThreadMessageMeasure, useThreadMessageWindow } from "./useThreadMessageWindow";
import { ThreadOverviewMap, ThreadOverviewMapToggle, useThreadOverviewMapToggle } from "./ThreadOverviewMap";
import { useThreadPanelStore } from "./threadSidePanel";
import { Presence } from "@/components/Presence";
import { getBridge } from "@/lib/bridge";
import { CodeContextMenu } from "@/zorai/features/code/CodeToolbarMenu";
import { handleZoraiAppCommand } from "../../shell/zoraiAppCommands";
import { useShellLayoutStore } from "../../shell/shellLayoutStore";
import { threadDeletionTarget } from "./threadFilterModel";
import { quoteForComposer, threadHeaderMenuItems, wantsNativeContextMenu, WHOLE_THREAD } from "./threadContextMenus";
import { createPortal } from "react-dom";
import { CooperationPanel } from "@/zorai/features/cooperation/CooperationPanel";
import { cooperationMatchesThread, useCooperationStore } from "@/zorai/features/cooperation/cooperationStore";
import { threadPinMenuItems } from "./pinnedThreads";
import { readComposerDraftInput, writeComposerDraftInput } from "./composerDraftStore";
import { splitMessageAttachments } from "./messageAttachments";
import { messagesFromRewindPoint, rewindIsUndoable, useThreadRewindStore } from "./threadRewind";
import { loadCheckpointPlan, restoreCheckpoint, toMillis } from "./threadCheckpoint";
import { pushToast } from "@/lib/toastStore";
import { splitCandidateFor } from "./openThreadTarget";
import { AntigravityRefreshNote, useAntigravityRefresh } from "./useAntigravityRefresh";

export { ThreadsRail } from "./ThreadsRail";

function ThreadConversationSkeleton({ embedded = false }: { embedded?: boolean }) {
  return (
    <div className={["zorai-thread-conversation-loader", embedded ? "zorai-thread-conversation-loader--embedded" : ""].filter(Boolean).join(" ")} role="status" aria-label="Loading conversation">
      <LoadingState size={16} label="Loading conversation" />
      <div className="zorai-thread-conversation-loader__messages" aria-hidden="true">
        <div className="zorai-thread-message-skeleton zorai-thread-message-skeleton--assistant"><LoadingState variant="skeleton" lines={3} /></div>
        <div className="zorai-thread-message-skeleton zorai-thread-message-skeleton--user"><LoadingState variant="skeleton" lines={2} /></div>
        <div className="zorai-thread-message-skeleton zorai-thread-message-skeleton--assistant zorai-thread-message-skeleton--short"><LoadingState variant="skeleton" lines={2} /></div>
      </div>
    </div>
  );
}

export function ThreadsView({
  returnTarget = null,
  onReturnTarget,
  variant = "full",
  compactHeaderActions = null,
  sessionTabFilter,
  onLastSessionClosed,
  onNewSession,
  splitPane,
}: {
  returnTarget?: ZoraiReturnTarget | null;
  onReturnTarget?: () => void;
  variant?: "full" | "compact";
  compactHeaderActions?: ReactNode;
  sessionTabFilter?: (id: string, thread: AgentThread | undefined) => boolean;
  onLastSessionClosed?: () => void;
  onNewSession?: () => void;
  splitPane?: { actions: ReactNode; focused: boolean; onHeaderDragStart?: (event: DragEvent<HTMLElement>) => void };
} = {}) {
  const threadLoadingPending = useThreadLoadingStore((state) => state.pending);
  const threadLoadingByThreadId = useThreadLoadingStore((state) => state.byThreadId);
  const runtime = useAgentChatPanelRuntime();
  const [pinLimitResult, setPinLimitResult] = useState<ZoraiThreadMessagePinResult | null>(null);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  const [attachmentSlot, setAttachmentSlot] = useState<HTMLDivElement | null>(null);
  const closeHeaderMenu = useCallback(() => setHeaderMenu(null), []);
  const participantsOpen = useThreadPanelStore((state) => state.open === "participants");
  const closeThreadPanel = useThreadPanelStore((state) => state.close);
  const activeThreadKey = runtime.activeThread?.id ?? null;
  useEffect(() => () => useThreadPanelStore.getState().close(), [activeThreadKey]);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [readTasks, setReadTasks] = useState<AgentQueueTask[]>([]);
  const subAgents = useAgentStore((state) => state.subAgents);
  const railTab = useThreadRailTabStore((state) => state.tab);
  const agentDisplayName = useAgentDisplayName();
  const messageActionsRef = useRef<ThreadMessageActions | null>(null);
  const viewMountedAtRef = useRef(Date.now());
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const retryStatus = useThreadRetryStatus(
    runtime.activeThread?.daemonThreadId,
    runtime.activeThread?.id,
  );
  const compactionStatus = useThreadCompaction(runtime.activeThread?.daemonThreadId ?? runtime.activeThread?.id);
  const antigravityRefresh = useAntigravityRefresh(runtime.activeThread, runtime.isStreamingResponse, runtime);
  const liveThinking = runtime.isStreamingResponse && !retryStatus && !compactionStatus
    ? liveModelThinking(runtime.messages)
    : null;
  const liveThinkingStartedAt = liveThinking && !liveThinking.reasoning ? liveThinking.startedAt : null;
  const displayItems = useMemo(
    () => groupTurnActivity(
      buildDisplayItems(runtime.messages),
      (message) => Boolean(classifyThreadActivityMessage(message) ?? classifySystemNotice(message)),
      liveThinkingStartedAt,
    ),
    [runtime.messages, liveThinkingStartedAt],
  );
  const threadEnds = useMemo(() => latestThreadEnds(runtime.messages), [runtime.messages]);
  const latestUserMessage = threadEnds.latestUserMessage;
  const latestAssistantMessageId = threadEnds.latestAssistantMessageId;
  const regenerateAssistantMessage = useCallback((messageId: string) => {
    const index = runtime.messages.findIndex((entry) => entry.id === messageId);
    if (index < 0) return;
    const previousUserMessage = runtime.messages
      .slice(0, index + 1)
      .reverse()
      .find((entry) => entry.role === "user" && entry.content.trim());
    if (!previousUserMessage) return;
    runtime.sendMessage({
      text: previousUserMessage.content,
      localContentBlocks: previousUserMessage.contentBlocks,
    });
  }, [runtime.messages, runtime.sendMessage]);
  const retryLastMessage = useCallback(() => {
    if (!latestUserMessage) return;
    runtime.retryStreamNow(runtime.activeThreadId);
  }, [latestUserMessage, runtime.retryStreamNow, runtime.activeThreadId]);
  const speech = useThreadSpeech(runtime.messages);
  useEffect(() => {
    if (!compactionStatus) return;
    const arrived = runtime.messages.some((message) => (
      isCompactionArtifactMessage(message)
      && messageTimeMs(message.createdAt) >= compactionStatus.startedAt - 5_000
    ));
    if (arrived) endThreadCompaction(compactionStatus.daemonThreadId);
  }, [compactionStatus, runtime.messages]);

  const [findNonce, setFindNonce] = useState(0);
  const [focusMode, setFocusMode] = useState(false);
  const cooperationKeys = useCooperationStore((state) => state.threadKeys);
  const cooperation = runtime.activeThread ? cooperationMatchesThread(cooperationKeys, runtime.activeThread) : false;
  useEffect(() => {
    if (!cooperation) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as Element | null)?.closest?.(".monaco-editor")) return;
      if (document.querySelector(".zorai-thread-side-panel, .zorai-thread-header__more-bar, .zorai-thread-find, .zorai-file-preview-overlay, [role=\"menu\"], [role=\"dialog\"], [role=\"listbox\"]")) return;
      const store = useCooperationStore.getState();
      if (store.filePath) store.showFile(null);
      else store.close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cooperation]);
  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(".zorai-thread-side-panel, .zorai-thread-header__more-bar, .zorai-thread-find, [role=\"menu\"], [role=\"dialog\"], [role=\"listbox\"]")) return;
      setFocusMode(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode]);
  const findPaneFocused = splitPane ? splitPane.focused : true;
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!findPaneFocused || !shortcutMatches("thread.find", event)) return;
      if ((event.target as Element | null)?.closest?.(".monaco-editor, .xterm")) return;
      event.preventDefault();
      setFindNonce((value) => value + 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findPaneFocused]);

  // Global shortcuts for the thread surface:
  //   Ctrl+L — speak/stop the latest assistant message
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!shortcutMatches("thread.speakLatest", event)) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) {
        return;
      }
      if (!speech.ttsEnabled) return;
      event.preventDefault();
      speech.speakLatestAssistantMessage();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [speech]);

  const activeThreadId = runtime.activeThread?.id ?? null;
  const activeReadThread = runtime.activeThread;
  const activeReadThreadId = activeReadThread?.id ?? null;
  const activeReadDaemonThreadId = activeReadThread?.daemonThreadId ?? null;
  const activeReadMessages = runtime.messages;

  useEffect(() => {
    if (!activeReadThreadId || !activeReadDaemonThreadId) {
      setReadTasks([]);
      return;
    }
    let active = true;
    void fetchAgentTasksFiltered({ relatedThreadIds: [activeReadDaemonThreadId], limit: 50 }).then((tasks) => {
      if (active) setReadTasks(tasks);
    });
    return () => { active = false; };
  }, [activeReadDaemonThreadId, activeReadThreadId]);

  useEffect(() => {
    if (!activeReadThread) return;
    const store = useThreadReadStateStore.getState();
    const localKey = `local:${activeReadThread.id}`;
    const daemonKey = activeReadThread.daemonThreadId?.trim()
      ? `daemon:${activeReadThread.daemonThreadId.trim()}`
      : null;
    if (daemonKey) store.migrateThreadKey(localKey, daemonKey);
    const key = threadReadKey(activeReadThread);
    const newestDisplayedAt = activeReadMessages.reduce(
      (latest, message) => Math.max(latest, message.createdAt ?? 0),
      0,
    );
    const identities = new Set([activeReadThread.id, activeReadThread.daemonThreadId].filter(Boolean));
    const newestTaskCompletionAt = readTasks.reduce((latest, task) => {
      const matches = [task.thread_id, task.parent_thread_id].some((id) => id && identities.has(id));
      const terminal = ["completed", "failed", "cancelled", "budget_exceeded"].includes(task.status);
      return matches && terminal ? Math.max(latest, task.completed_at ?? 0) : latest;
    }, 0);
    const newestGoalCompletionAt = runtime.goalRunsForTrace.reduce((latest, goal) => {
      const goalThreads = [goal.thread_id, goal.root_thread_id, goal.active_thread_id, ...(goal.execution_thread_ids ?? [])];
      const matches = goalThreads.some((id) => id && identities.has(id));
      const terminal = ["completed", "failed", "cancelled"].includes(goal.status);
      return matches && terminal ? Math.max(latest, goal.completed_at ?? 0) : latest;
    }, 0);
    const newestReadAt = Math.max(newestDisplayedAt, newestTaskCompletionAt, newestGoalCompletionAt);
    if (!key || newestReadAt <= 0) return;
    const frame = requestAnimationFrame(() => {
      useThreadReadStateStore.getState().markRead(key, newestReadAt);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeReadMessages, activeReadThread, readTasks, runtime.goalRunsForTrace]);

  useEffect(() => {
    resetThreadHistoryPagination();
    setFollowThreadHistoryBottom(true);
    setPinnedToBottom(true);
  }, [activeThreadId]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !activeThreadId || !shouldFollowThreadHistoryBottom()) return;

    beginProgrammaticThreadHistoryScroll();
    scroller.scrollTop = scroller.scrollHeight;
    endProgrammaticThreadHistoryScroll();
  }, [activeThreadId, runtime.messages]);

  const activeThreadLoading = runtime.activeThread
    ? isThreadLoading(threadLoadingByThreadId, runtime.activeThread.id, runtime.activeThread.daemonThreadId)
    : false;
  const rewind = useThreadRewindStore((state) => state.rewind);
  const rewoundToStart = Boolean(
    runtime.activeThread
    && rewind?.anchorId === null
    && rewindIsUndoable(rewind, runtime.activeThread.id, runtime.messages),
  );
  const showConversationSkeleton = shouldShowConversationSkeleton({
    pending: threadLoadingPending,
    activeThreadLoading,
    hasActiveThread: Boolean(runtime.activeThread),
    loadedMessageCount: runtime.messages.length,
    knownHistory: Boolean(
      runtime.activeThread
      && !rewoundToStart
      && (runtime.activeThread.messageCount > 0 || runtime.activeThread.lastMessagePreview),
    ),
  });

  useEffect(() => {
    if (showConversationSkeleton || threadLoadingPending > 0) return;
    const frame = requestAnimationFrame(() => {
      fillThreadHistoryIfUnscrollable({
        scroller: scrollerRef.current,
        loadOlder: runtime.loadOlderThreadMessages,
        hasOlderHistory: threadHasOlderHistory(runtime.activeThread, runtime.messages.length),
        lacksReadableMessage: !displayItems.some((item) => item.type === "message"),
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    showConversationSkeleton,
    threadLoadingPending,
    runtime.activeThread,
    runtime.loadOlderThreadMessages,
    displayItems,
  ]);

  const paneAtBottomRef = useRef(true);
  const paneFocused = splitPane?.focused;
  useLayoutEffect(() => {
    if (paneFocused === undefined || !paneAtBottomRef.current) return;
    const pin = () => {
      const scroller = scrollerRef.current;
      if (!scroller || !paneAtBottomRef.current) return;
      beginProgrammaticThreadHistoryScroll();
      scroller.scrollTop = scroller.scrollHeight;
      endProgrammaticThreadHistoryScroll();
    };
    pin();
    const frame = requestAnimationFrame(pin);
    const timer = window.setTimeout(pin, 400);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [paneFocused]);

  const messageWindow = useThreadMessageWindow({
    scrollerRef,
    items: displayItems,
    followBottom: pinnedToBottom,
    threadId: activeThreadId,
    onReleaseFollow: () => setPinnedToBottom(false),
  });
  const [overviewMapOpen, toggleOverviewMap] = useThreadOverviewMapToggle(activeThreadId);

  const activeTint = useTintStore((state) => (runtime.activeThread ? threadTint(state.threads, runtime.activeThread) : undefined));
  const [checkpointMenu, setCheckpointMenu] = useState<{ messageId: string; x: number; y: number } | null>(null);

  if (showConversationSkeleton && !runtime.activeThread) {
    return <ThreadConversationSkeleton />;
  }

  if (!runtime.activeThread) {
    return (
      <div className="zorai-empty-main zorai-empty-main--thread">
        <ZoraiBrandMark className="zorai-empty-main__brand-mark zorai-brand-mark--accent" />
        <h1>What are we working on today?</h1>
        <div className="zorai-empty-main__composer">
          <ThreadComposer
            onStartThread={(firstMessage) => {
              const agent = resolveThreadCreationAgent(railTab, subAgents);
              runtime.createThread({
                workspaceId: runtime.activeWorkspace?.id ?? null,
                agentId: agent?.id ?? null,
                agentName: agent?.name ?? null,
                title: firstMessage.trim().slice(0, 50) || undefined,
              });
            }}
          />
        </div>
      </div>
    );
  }

  const activeThread = runtime.activeThread;
  const activeHandoffAgentId = activeThread.threadHandoffState?.activeAgentId
    ?? activeThread.agent_name;
  const agentOptions = buildThreadAgentOptions(
    builtinThreadAgentOptions(agentDisplayName),
    subAgents.filter((agent) => agent.enabled).map((agent) => ({ id: agent.id, name: agent.name })),
    activeHandoffAgentId,
  );

  const handleThreadScroll = (event: UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    paneAtBottomRef.current = target.scrollHeight - target.scrollTop - target.clientHeight <= 2;
    consumeThreadHistoryScroll({
      scroller: event.currentTarget,
      loadOlder: runtime.loadOlderThreadMessages,
      hasOlderHistory: threadHasOlderHistory(runtime.activeThread, runtime.messages.length),
      onFollowBottomChange: setPinnedToBottom,
    });
  };
  const scrollThreadToLatest = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setFollowThreadHistoryBottom(true);
    setPinnedToBottom(true);
    beginProgrammaticThreadHistoryScroll();
    scroller.scrollTop = scroller.scrollHeight;
    endProgrammaticThreadHistoryScroll();
  };
  const activeThreadIdForActions = runtime.activeThread?.id;
  const canUndoRewind = rewindIsUndoable(rewind, activeThreadIdForActions, runtime.messages);
  const undoRewind = () => {
    if (!rewind) return;
    runtime.restoreMessages(rewind.threadId, rewind.messages);
    writeComposerDraftInput(rewind.draftBefore);
    useThreadRewindStore.getState().setRewind(null);
  };
  const rewindConversation = (messageId: string) => {
      if (!activeThreadIdForActions || runtime.isStreamingResponse) return;
      const removed = messagesFromRewindPoint(runtime.messages, messageId);
      const first = removed[0];
      if (!first) return;
      useThreadRewindStore.getState().setRewind({
        threadId: activeThreadIdForActions,
        anchorId: runtime.messages[runtime.messages.indexOf(first) - 1]?.id ?? null,
        messages: removed,
        draftBefore: readComposerDraftInput(),
      });
      runtime.rewindMessages(activeThreadIdForActions, removed.map((message) => message.id));
      if (first.role === "user") writeComposerDraftInput(splitMessageAttachments(first.content, first.contentBlocks).displayText);
      runtime.inputRef.current?.focus();
      };
  const restoreCodeCheckpoint = async (messageId: string, alsoConversation: boolean) => {
    const daemonThreadId = runtime.activeThread?.daemonThreadId;
    const message = runtime.messages.find((entry) => entry.id === messageId);
    if (!daemonThreadId || !message) return;
    const steps = await loadCheckpointPlan(daemonThreadId, toMillis(message.createdAt)).catch(() => []);
    if (steps.length === 0) {
      pushToast("The agent changed no files after this message, so there is no code to restore.", "info");
      if (alsoConversation) rewindConversation(messageId);
      return;
    }
    const preview = steps.slice(0, 15).map((step) => `• ${step.path}`).join("\n") + (steps.length > 15 ? `\n… and ${steps.length - 15} more` : "");
    if (!window.confirm(`Restore ${steps.length} file(s) to how they were before this message?\nFiles the agent created will be deleted. Your own later edits to these files are lost.\n\n${preview}`)) return;
    const { restored, failed } = await restoreCheckpoint(steps);
    if (failed.length > 0) pushToast(`Restored ${restored.length} file(s); could not restore ${failed.join(", ")}.`, "error");
    else pushToast(`Restored ${restored.length} file(s) to this checkpoint.`, "success");
    if (alsoConversation) rewindConversation(messageId);
  };
  messageActionsRef.current = {
    speak: (message) => { void speech.speakMessage(message); },
    feedback: (threadId, messageId, reaction) => runtime.submitMessageFeedback(activeThreadIdForActions ?? threadId, messageId, reaction),
    regenerate: regenerateAssistantMessage,
    fork: (messageId) => runtime.forkThread(messageId),
    rewind: (messageId, anchor) => {
      if (!activeThreadIdForActions || runtime.isStreamingResponse) return;
      if (anchor && runtime.activeThread?.daemonThreadId) setCheckpointMenu({ messageId, ...anchor });
      else rewindConversation(messageId);
    },
    deleteMessage: (threadId, messageId) => runtime.deleteMessage(activeThreadIdForActions ?? threadId, messageId),
    retry: retryLastMessage,
    pin: async (threadId, messageId) => {
      const result = await runtime.pinMessageForCompaction(activeThreadIdForActions ?? threadId, messageId);
      if (result && result.ok === false && result.error === "pinned_budget_exceeded") setPinLimitResult(result);
    },
    unpin: (threadId, messageId) => { void runtime.unpinMessageForCompaction(activeThreadIdForActions ?? threadId, messageId); },
    quote: (text) => {
      writeComposerDraftInput((current) => quoteForComposer(current, text));
      runtime.inputRef.current?.focus();
    },
  };
  const latestMessageId = runtime.messages[runtime.messages.length - 1]?.id ?? null;
  const headerMenuItems = () => threadHeaderMenuItems({
    daemonThreadId: activeThread.daemonThreadId ?? null,
    hasMessages: Boolean(latestMessageId),
    inSplit: Boolean(splitPane),
    canSplit: Boolean(splitCandidateFor(runtime)),
    tintItem: tintMenuItem(activeTint, (next) => useTintStore.getState().setThreadTint(threadTintKey(activeThread), next)),
    onRename: () => {
      useShellLayoutStore.getState().setRailOpen(true);
      requestThreadRename([activeThread.id, activeThread.daemonThreadId]);
    },
    onFork: () => { if (latestMessageId) void runtime.forkThread(WHOLE_THREAD); },
    onExport: () => { if (latestMessageId) void runtime.exportThread(WHOLE_THREAD); },
    onRefreshAntigravity: antigravityRefresh.refreshNow,
    onPanel: (panel) => useThreadPanelStore.getState().toggle(panel),
    onToggleContext: () => navigateZorai({ toggleContext: true }),
    onSplit: (direction) => handleZoraiAppCommand(direction === "right" ? "split-right" : "split-down"),
    onClosePane: () => handleZoraiAppCommand("split-close-pane"),
    onDelete: () => {
      if (!window.confirm(`Delete “${activeThread.title}”?`)) return;
      const target = threadDeletionTarget(activeThread, useAgentStore.getState().threads);
      if (target.storeThreadId) runtime.deleteThread(target.storeThreadId);
      if (activeThread.daemonThreadId) void getBridge()?.agentDeleteThread?.(activeThread.daemonThreadId);
    },
  });
  return (
    <section
      className={["zorai-thread-surface", "zorai-native-thread-surface", variant === "compact" ? "zorai-thread-surface--compact" : "", activeTint ? "zorai-tinted-surface" : "", focusMode ? "is-focus-mode" : "", cooperation ? "is-cooperation" : ""].filter(Boolean).join(" ")}
      style={tintStyle(activeTint) as CSSProperties | undefined}
    >
      {splitPane ? null : <ThreadSessionTabs includeSession={sessionTabFilter} onLastSessionClosed={onLastSessionClosed} onNewSession={onNewSession} />}
      <ThreadHeader
        thread={runtime.activeThread}
        messageCount={runtime.messages.length}
        agentOptions={agentOptions}
        hideDuplicateTitle={!splitPane}
        compactTools={variant === "compact" || Boolean(splitPane)}
        returnTarget={variant === "compact"
          ? (runtime.canGoBackThread ? { view: "code", label: runtime.backThreadTitle ? `Back to ${runtime.backThreadTitle}` : "Back to parent" } : null)
          : returnTarget}
        onReturnTarget={variant === "compact" ? runtime.goBackThread : onReturnTarget}
        onPushHandoff={runtime.pushHandoff}
        onReturnHandoff={runtime.returnHandoff}
        onOpenParticipants={() => useThreadPanelStore.getState().toggle("participants")}
        focusMode={focusMode}
        onToggleFocus={() => setFocusMode((value) => !value)}
        cooperation={cooperation}
        onToggleCooperation={() => {
          const store = useCooperationStore.getState();
          if (cooperation) store.close();
          else store.open([activeThread.id, activeThread.daemonThreadId]);
        }}
        findOpen={findNonce > 0}
        onFind={() => setFindNonce((value) => (value > 0 ? 0 : 1))}
        messages={runtime.messages}
        extraActions={variant === "compact" ? compactHeaderActions : splitPane?.actions ?? null}
        onDragStart={splitPane?.onHeaderDragStart}
        onContextMenu={(event) => {
          if (wantsNativeContextMenu(event.target as Element, window.getSelection()?.toString() ?? "")) return;
          event.preventDefault();
          setHeaderMenu({ x: event.clientX, y: event.clientY });
        }}
      />
      {checkpointMenu ? (
        <CodeContextMenu
          x={checkpointMenu.x}
          y={checkpointMenu.y}
          label="Rewind or restore checkpoint"
          onClose={() => setCheckpointMenu(null)}
          items={[
            { key: "conversation", label: "Rewind conversation to here", onSelect: () => rewindConversation(checkpointMenu.messageId) },
            { key: "code", label: "Restore code to before this message…", onSelect: () => void restoreCodeCheckpoint(checkpointMenu.messageId, false) },
            { key: "both", label: "Rewind conversation and restore code…", onSelect: () => void restoreCodeCheckpoint(checkpointMenu.messageId, true) },
          ]}
        />
      ) : null}
      {headerMenu ? <CodeContextMenu x={headerMenu.x} y={headerMenu.y} label={`Actions for ${activeThread.title}`} onClose={closeHeaderMenu} items={[...threadPinMenuItems(activeThread), ...headerMenuItems()]} /> : null}
      {variant === "full" ? <ParticipantStrip thread={runtime.activeThread} onOpen={() => useThreadPanelStore.getState().toggle("participants")} /> : null}

      <div className="zorai-thread-chat">
        <DelegatedSessionSlot />
        {findNonce > 0 ? (
          <ThreadFindBar key={findNonce} messages={runtime.messages} scrollerRef={scrollerRef} reveal={messageWindow.reveal} onClose={() => setFindNonce(0)} />
        ) : null}
        <div ref={scrollerRef} className="zorai-thread-chat-scroll" onScroll={(event) => void handleThreadScroll(event)}>
        {showConversationSkeleton ? (
          <ThreadConversationSkeleton embedded />
        ) : runtime.messages.length === 0 ? (
          <div className="zorai-thread-empty-state">
            <ZoraiBrandMark className="zorai-brand-mark--accent" />
            <strong>What are we building today?</strong>
            <span>Ask for a plan, delegate work, or turn a request into a goal. Or just chat.</span>
          </div>
        ) : (
        <ThreadMessageActionsProvider actionsRef={messageActionsRef}>
        {messageWindow.topSpacer > 0 ? (
          <div aria-hidden="true" className="zorai-thread-message-spacer" style={{ height: messageWindow.topSpacer }} />
        ) : null}
        {displayItems.slice(messageWindow.start, messageWindow.end).map((item, offset) => {
          const itemKey = threadMessageItemKey(item);
          let row: ReactNode;
          if (item.type === "turnActivity") {
            const position = messageWindow.start + offset;
            const before = displayItems[position - 1];
            const after = displayItems[position + 1];
            row = (
              <ThreadTurnActivityList
                entries={item.entries}
                startedAfter={before?.type === "message" ? before.message.createdAt : undefined}
                endedBefore={after?.type === "message" ? after.message.createdAt : undefined}
                live={runtime.isStreamingResponse && item === displayItems[displayItems.length - 1]}
                onRefreshOperation={runtime.getOperationStatus}
                onCancelOperation={runtime.cancelOperation}
              />
            );
          } else if (item.type === "toolList") {
            row = (
              <ToolEventList
                groups={item.groups}
                attribution={item.attribution}
                fallbackAuthorName={agentDisplayName(runtime.activeThread?.agent_name)}
              />
            );
          } else if (item.type === "tool") {
            row = <MemoizedToolEventRow group={item.group} />;
          } else {
            const message = item.message;
            const activity = classifyThreadActivityMessage(message) ?? classifySystemNotice(message);
            row = activity ? (
              <ThreadActivityRow
                activity={activity}
                createdAt={message.createdAt}
                onRefreshOperation={runtime.getOperationStatus}
                onCancelOperation={runtime.cancelOperation}
              />
            ) : (
              <NativeThreadMessageBubble
                message={message}
                threadAgentName={agentDisplayName(runtime.activeThread?.agent_name)}
                ttsEnabled={speech.ttsEnabled}
                speaking={speech.speakingMessageId === message.id}
                speechLoading={speech.loadingMessageId === message.id}
                speechQueued={speech.queuedMessageIds.includes(message.id)}
                canRewind={message.role === "user" && !runtime.isStreamingResponse}
                offerRetry={shouldOfferMessageRetry(
                  message,
                  latestAssistantMessageId,
                  viewMountedAtRef.current,
                  Boolean(latestUserMessage),
                )}
              />
            );
          }
          return (
            <ThreadMessageMeasure key={itemKey} itemKey={itemKey} onHeight={messageWindow.reportHeight}>
              {row}
            </ThreadMessageMeasure>
          );
        })}
        {messageWindow.bottomSpacer > 0 ? (
          <div aria-hidden="true" className="zorai-thread-message-spacer" style={{ height: messageWindow.bottomSpacer }} />
        ) : null}
        </ThreadMessageActionsProvider>
        )}
        {canUndoRewind ? (
          <div className="zorai-thread-rewind-marker">
            <span>Rewound here</span>
            <button type="button" onClick={undoRewind}>Undo rewind</button>
          </div>
        ) : null}
        <AntigravityRefreshNote note={antigravityRefresh.note} onDismiss={antigravityRefresh.dismiss} onOpenCopy={antigravityRefresh.openCopy} onReplace={antigravityRefresh.replace} />
        {retryStatus ? (
          <ThreadRetryStatusBanner
            status={retryStatus}
            onRetryNow={() => runtime.retryStreamNow(runtime.activeThreadId)}
            onStop={() => runtime.stopStreaming(runtime.activeThreadId, retryStatus.daemonThreadId)}
          />
        ) : null}
        {compactionStatus ? (
          <ThinkingIndicator label="Compaction" />
        ) : null}
        <div ref={runtime.messagesEndRef} />
        </div>
        <ThreadScrollToBottomButton hidden={pinnedToBottom} onClick={scrollThreadToLatest} />
        <ThreadUserMessageJump
          previous={messageWindow.userJump.previous}
          next={messageWindow.userJump.next}
          onJump={messageWindow.jumpToUserMessage}
        >
          <ThreadOverviewMapToggle open={overviewMapOpen} onToggle={toggleOverviewMap} />
        </ThreadUserMessageJump>
        {overviewMapOpen ? (
          <ThreadOverviewMap overview={messageWindow.overview} onScrollTo={messageWindow.scrollToOverviewTop} />
        ) : null}
      </div>

      <div className="zorai-thread-composer-stack">
        <div ref={setAttachmentSlot} className="zorai-composer-attachment-slot" />
        <ThreadCompactSessionBar reviewActions={variant === "compact"} />
        <ThreadComposer showTargetSelector={variant === "compact"} compact={variant === "compact"} attachmentSlot={attachmentSlot} />
      </div>

      <Presence value={variant === "full" && pinLimitResult}>
        {(result) => <PinLimitModal result={result} onClose={() => setPinLimitResult(null)} />}
      </Presence>
      <Presence value={participantsOpen && (!splitPane || splitPane.focused) && runtime.activeThread}>{(thread) => (
        <ThreadParticipantsDrawer
          thread={thread}
          agentOptions={agentOptions}
          onClose={() => closeThreadPanel("participants")}
          onUpsert={runtime.upsertParticipant}
          onDeactivate={runtime.deactivateParticipant}
          onSendSuggestion={runtime.sendParticipantSuggestion}
          onDismissSuggestion={runtime.dismissParticipantSuggestion}
        />
      )}</Presence>
      {splitPane ? null : <ThreadFilePreviewOverlay />}
      {cooperation ? createPortal(
        <CooperationPanel threadId={activeThread.id} daemonThreadId={activeThread.daemonThreadId ?? null} focusComposer={() => runtime.inputRef.current?.focus()} />,
        document.body,
      ) : null}
    </section>
  );
}

function latestThreadEnds(messages: AgentMessage[]): {
  latestUserMessage: AgentMessage | undefined;
  latestAssistantMessageId: string | undefined;
} {
  let latestUserMessage: AgentMessage | undefined;
  let latestAssistantMessageId: string | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!latestAssistantMessageId && message.role === "assistant") {
      latestAssistantMessageId = message.id;
    }
    if (!latestUserMessage && message.role === "user" && message.content.trim()) {
      latestUserMessage = message;
    }
    if (latestUserMessage && latestAssistantMessageId) break;
  }
  return { latestUserMessage, latestAssistantMessageId };
}

function ThreadHeader({
  thread,
  messageCount,
  agentOptions,
  hideDuplicateTitle = false,
  compactTools = false,
  returnTarget,
  onReturnTarget,
  onPushHandoff,
  onReturnHandoff,
  onOpenParticipants,
  focusMode,
  onToggleFocus,
  cooperation,
  onToggleCooperation,
  findOpen,
  onFind,
  messages,
  extraActions = null,
  onDragStart,
  onContextMenu,
}: {
  thread: AgentThread;
  messageCount: number;
  agentOptions: ReturnType<typeof buildThreadAgentOptions>;
  hideDuplicateTitle?: boolean;
  compactTools?: boolean;
  returnTarget?: ZoraiReturnTarget | null;
  onReturnTarget?: () => void;
  onPushHandoff: ReturnType<typeof useAgentChatPanelRuntime>["pushHandoff"];
  onReturnHandoff: ReturnType<typeof useAgentChatPanelRuntime>["returnHandoff"];
  onOpenParticipants: () => void;
  focusMode: boolean;
  onToggleFocus: () => void;
  cooperation: boolean;
  onToggleCooperation: () => void;
  findOpen: boolean;
  onFind: () => void;
  messages: AgentMessage[];
  extraActions?: ReactNode;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (moreRef.current?.contains(event.target as Node) || (event.target instanceof Element && event.target.closest(".zorai-thread-side-panel, .zorai-code-dialog-backdrop"))) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const participants = thread.threadParticipants ?? [];
  const activeParticipants = participants.filter((participant) => participant.status === "active");
  const responderStack = thread.threadHandoffState?.responderStack ?? [];
  const agentDisplayName = useAgentDisplayName();
  const activeResponder = agentDisplayName(responderStack[responderStack.length - 1]?.agentName
    ?? thread.agent_name);

  const agentSettings = useAgentStore((state) => state.agentSettings);
  const conciergeConfig = useAgentStore((state) => state.conciergeConfig);
  const coderConfig = useAgentStore((state) => state.coderConfig);
  const subAgents = useAgentStore((state) => state.subAgents);
  const profile = resolveThreadOwnerRuntimeProfile(thread, subAgents, agentSettings, conciergeConfig, coderConfig);
  const provider = profile.provider || "default provider";
  const model = profile.model || "default model";
  const effort = profile.effort || "default effort";
  const context = profile.contextWindowTokens.toLocaleString();
  const runtimeInfo = [
    ["Messages", String(messageCount)],
    ["Responder", activeResponder],
    ["Provider", provider],
    ["Model", model],
    ["Effort", effort],
    ["Context", `${context} tokens`],
  ];
  const secondaryTools = (
    <>
      <button type="button" className="zorai-thread-header__icon" title={`Participants (${activeParticipants.length} active)`} aria-label={`Participants, ${activeParticipants.length} active`} onClick={onOpenParticipants}>
        <ThreadHeaderIcon kind="participants" />
        {activeParticipants.length > 0 ? <span className="zorai-thread-header__badge">{activeParticipants.length}</span> : null}
      </button>
      <ThreadHandoffControl
        daemonLinked={Boolean(thread.daemonThreadId)}
        handoffState={thread.threadHandoffState}
        options={agentOptions}
        onPush={onPushHandoff}
        onReturn={onReturnHandoff}
        icon={<ThreadHeaderIcon kind="handoff" />}
      />
      <ThreadGatewayControl daemonThreadId={thread.daemonThreadId} icon={<ThreadHeaderIcon kind="gateway" />} />
      <ThreadOperationsControl daemonThreadId={thread.daemonThreadId} messages={messages} icon={<ThreadHeaderIcon kind="operations" />} />
    </>
  );
  return (
    <header className="zorai-thread-header zorai-thread-header--slim" draggable={Boolean(onDragStart)} onDragStart={onDragStart} onContextMenu={onContextMenu}>
      <div className="zorai-thread-header__identity">
        {hideDuplicateTitle ? null : <h3 title={thread.title}>{thread.title}</h3>}
      </div>
      <div className="zorai-thread-header__actions">
        {extraActions}
        {returnTarget && onReturnTarget ? (
          <button type="button" className="zorai-ghost-button zorai-ghost-button--compact" onClick={onReturnTarget}>
            {returnTarget.label}
          </button>
        ) : null}
        {!hideDuplicateTitle ? (
          <div className="zorai-thread-header__info" tabIndex={0} aria-label="Thread details">
            <ThreadHeaderIcon kind="info" />
            <div className="zorai-thread-header__info-card" role="tooltip">
              {runtimeInfo.map(([label, value]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <button type="button" className="zorai-thread-header__icon" title={`Find in thread (${shortcutCombo(useSettingsStore.getState().settings.shortcuts, "thread.find")})`} aria-label="Find in thread" aria-expanded={findOpen} data-thread-find-toggle onClick={onFind}>
          <ThreadHeaderIcon kind="find" />
        </button>
        <button type="button" className={["zorai-thread-header__icon", focusMode ? "is-active" : ""].filter(Boolean).join(" ")} title={focusMode ? "Exit focus mode (Esc)" : "Focus mode"} aria-label={focusMode ? "Exit focus mode" : "Focus mode"} aria-pressed={focusMode} onClick={onToggleFocus}>
          <ThreadHeaderIcon kind={focusMode ? "unfocus" : "focus"} />
        </button>
        <button type="button" className={["zorai-thread-header__icon", cooperation ? "is-active" : ""].filter(Boolean).join(" ")} title={cooperation ? "Leave cooperation mode" : "Cooperation mode: write files together with the agent"} aria-label={cooperation ? "Leave cooperation mode" : "Cooperation mode"} aria-pressed={cooperation} onClick={onToggleCooperation}>
          <ThreadHeaderIcon kind="cooperation" />
        </button>
        {compactTools ? (
          <div ref={moreRef} className="zorai-thread-header__more-wrap">
            <button
              type="button"
              className={["zorai-thread-header__icon", moreOpen ? "is-active" : ""].filter(Boolean).join(" ")}
              title="More thread tools (Participants, Handoff, Gateway, Operations)"
              aria-label="More thread tools"
              aria-expanded={moreOpen}
              onClick={() => {
                if (!moreOpen) useThreadPanelStore.getState().close();
                setMoreOpen(!moreOpen);
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {moreOpen ? (
              <div className="zorai-thread-header__more-bar" role="toolbar" aria-label="Secondary thread tools">
                {secondaryTools}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <span className="zorai-thread-header__sep" aria-hidden="true" />
            {secondaryTools}
          </>
        )}
        <button type="button" className="zorai-thread-header__icon" title="Toggle context panel" aria-label="Toggle context panel" onClick={() => navigateZorai({ toggleContext: true })}>
          <ThreadHeaderIcon kind="context" />
        </button>
      </div>
    </header>
  );
}

function ThreadHeaderIcon({ kind }: { kind: "info" | "find" | "handoff" | "gateway" | "participants" | "operations" | "context" | "focus" | "unfocus" | "cooperation" }) {
  const common = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (kind === "info") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></svg>;
  if (kind === "find") return <svg {...common}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;
  if (kind === "handoff") return <svg {...common}><path d="M17 3l4 4-4 4" /><path d="M21 7H9" /><path d="M7 21l-4-4 4-4" /><path d="M3 17h12" /></svg>;
  if (kind === "gateway") return <svg {...common}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>;
  if (kind === "participants") return <svg {...common}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7" /><path d="M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></svg>;
  if (kind === "focus") return <svg {...common}><path d="M4 9V4h5" /><path d="M20 9V4h-5" /><path d="M4 15v5h5" /><path d="M20 15v5h-5" /></svg>;
  if (kind === "unfocus") return <svg {...common}><path d="M9 4v5H4" /><path d="M15 4v5h5" /><path d="M9 20v-5H4" /><path d="M15 20v-5h5" /></svg>;
  if (kind === "cooperation") return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /><path d="M15 9h3" /><path d="M15 13h3" /><path d="M6 9h3" /></svg>;
  if (kind === "operations") return <svg {...common}><path d="M22 12h-4l-3 8-6-16-3 8H2" /></svg>;
  return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></svg>;
}

function ThinkingIndicator({ label }: { label: string }) {
  return (
    <div
      className="zorai-thinking"
      role="status"
      aria-live="polite"
      aria-label={`${label} in progress`}
    >
      <div className="zorai-thinking__body">
        <div className="zorai-thinking__label">
          <strong>{label}</strong>
          <span className="zorai-thinking__dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </div>
      </div>
    </div>
  );
}

function ThreadScrollToBottomButton({ hidden, onClick }: { hidden: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={["zorai-thread-scroll-bottom", hidden ? "is-hidden" : ""].filter(Boolean).join(" ")}
      aria-hidden={hidden}
      aria-label="Scroll to latest messages"
      tabIndex={hidden ? -1 : 0}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M6 10l6 6 6-6" />
      </svg>
    </button>
  );
}

function ThreadUserMessageJump({
  previous,
  next,
  onJump,
  children,
}: {
  previous: boolean;
  next: boolean;
  onJump: (direction: "previous" | "next") => void;
  children?: ReactNode;
}) {
  if (!previous && !next && !children) return null;
  return (
    <div className="zorai-thread-user-jump">
      {previous || next ? (
        <>
          <button type="button" aria-label="Previous user message" title="Previous user message" disabled={!previous} onClick={() => onJump("previous")}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 15l6-6 6 6" /></svg>
          </button>
          <button type="button" aria-label="Next user message" title="Next user message" disabled={!next} onClick={() => onJump("next")}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 9l6 6 6-6" /></svg>
          </button>
        </>
      ) : null}
      {children}
    </div>
  );
}

function ParticipantStrip({ thread, onOpen }: { thread: AgentThread; onOpen: () => void }) {
  const agentDisplayName = useAgentDisplayName();
  const participants = thread.threadParticipants ?? [];
  const queued = thread.queuedParticipantSuggestions ?? [];
  if (participants.length === 0 && queued.length === 0) return null;

  return (
    <button type="button" className="zorai-thread-participants" onClick={onOpen}>
      {participants.map((participant) => (
        <span key={participant.agentId} className="zorai-status-pill">
          {agentDisplayName(participant.agentName)} / {participant.status}
        </span>
      ))}
      {queued.map((suggestion) => (
        <span key={suggestion.id} className="zorai-status-pill">
          queued: {suggestion.targetAgentName}
        </span>
      ))}
      <span className="zorai-thread-participants__action">Manage</span>
    </button>
  );
}

function PinLimitModal({
  result,
  onClose,
}: {
  result: ZoraiThreadMessagePinResult;
  onClose: () => void;
}) {
  const attempted = Math.max(0, (result.candidate_pinned_chars ?? 0) - result.current_pinned_chars);

  return (
    <div className="zorai-pin-limit-overlay" role="presentation">
      <section className="zorai-pin-limit-dialog" role="dialog" aria-modal="true" aria-labelledby="zorai-pin-limit-title">
        <div className="zorai-section-label">Pin Limit Reached</div>
        <h2 id="zorai-pin-limit-title">This message cannot be pinned for compaction.</h2>
        <p>
          Pinned messages are injected after the owner compaction artifact and are capped
          at 25% of the active model context window.
        </p>
        <div className="zorai-pin-limit-stats">
          <span>Current pinned chars: {result.current_pinned_chars.toLocaleString()}</span>
          <span>Pinned budget chars: {result.pinned_budget_chars.toLocaleString()}</span>
          <span>Attempted total chars: {(result.candidate_pinned_chars ?? 0).toLocaleString()}</span>
          <span>Attempted message size: {attempted.toLocaleString()}</span>
        </div>
        <div className="zorai-card-actions">
          <button type="button" className="zorai-primary-button" onClick={onClose}>Close</button>
        </div>
      </section>
    </div>
  );
}
