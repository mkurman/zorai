import { useContext, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useAgentChatPanelRuntime } from "@/components/agent-chat-panel/runtime/context";
import {
  blobToBase64,
  buildAttachmentSendPayload,
  collectClipboardFiles,
  collectMediaRecorderBlob,
  mediaRecorderOptions,
  readComposerAttachment,
  readSpeechToTextContent,
  readSpeechToTextError,
  stopMediaTracks,
} from "@/components/agent-chat-panel/chat-view/composerMedia";
import type { ComposerAttachment } from "@/components/agent-chat-panel/chat-view/types";
import { useAgentStore } from "@/lib/agentStore";
import { useWorkspaceContextStore } from "@/lib/workspaceContextStore";
import { ComposerDraftOverrideContext, useComposerDraftStore } from "./composerDraftStore";
import { COMPOSER_TOOL_IDS } from "./composerToolLayout";
import { runPluginCommand, usePluginUiStore } from "@/zorai/features/plugins/pluginUiStore";
import { visibleItemIds } from "@/lib/itemLayout";
import { useSettingsStore } from "@/lib/settingsStore";
import { shortcutCombo, shortcutMatches } from "@/zorai/features/shortcuts/appShortcuts";
import { useComposerInputHistory } from "./composerInputHistory";
import { applyComposerTextareaSize } from "./composerTextareaSize";
import { useDragScroll } from "./useDragScroll";
import { ThreadComposerQueue } from "./ThreadComposerQueue";
import { queuedComposerDraft } from "./composerQueue";
import { OperatorQuestionDock } from "@/components/OperatorQuestionDock";
import { AgentApprovalOverlay } from "@/components/AgentApprovalOverlay";
import { VoiceConversationButton } from "@/zorai/features/voice/VoiceConversationButton";
import { CodeThreadRuntimeSwitcher } from "@/zorai/features/code/CodeThreadRuntimeSwitcher";
import { useDaemonPromptQueue } from "./useDaemonPromptQueue";
import { getBridge } from "@/lib/bridge";
import { pushToast } from "@/lib/toastStore";
import { activeThreadBudgetExceededNotice } from "./threadBudgetNotice";
import { ComposerFooter } from "./ComposerFooter";
import { ComposerPlusMenu, type ComposerPlusItem } from "./ComposerPlusMenu";
import { AttachmentTiles, composerAttachmentToTile } from "./attachmentTiles";
import { useComposerSlashCommands } from "./useComposerSlashCommands";
import { goalPromptFrom } from "./composerSlashCommands";
import { startGoalRun } from "@/lib/goalRuns";
import { useNotificationStore } from "@/lib/notificationStore";
import { useComposerMentions } from "./useComposerMentions";
import { CodeAgentModePicker } from "@/zorai/features/code/CodeAgentModePicker";
import { ProjectRulesPill } from "./ProjectRulesPill";
import { navigateZorai } from "@/zorai/shell/zoraiNavigationEvents";
import { describePickedElement, locatePickedElement, screenshotFile, type PickedElement } from "@/zorai/features/browser/domToCode";
import { requestCodeLocation } from "@/zorai/features/code/codeLocationRequests";
import { useComposerSketch } from "./useComposerSketch";
import { ComposerBrowserPanel } from "../browser/ComposerBrowserPanel";
import { setBrowserPanelOpen, useThreadBrowserStore } from "../browser/threadBrowserStore";
import { ComposerTerminalPanel } from "../terminal/ComposerTerminalPanel";
import { setThreadTerminalOpen, useThreadTerminalStore } from "../terminal/threadTerminalStore";
import { buildHandoffDefaults, buildThreadAgentOptions } from "./threadHandoffModel";
import {
  canAssignComposerOwnerDirectly,
  composerTargetValue,
  parseComposerTarget,
  resolveComposerSendRoute,
  targetAfterAcceptedDispatch,
  type ComposerTarget,
} from "./composerTargetModel";
import { BUILTIN_WORKSPACE_PERSONAS } from "../workspaces/workspaceActorPicker";
import { isLeadOnlyPersona } from "./leadPersonas";
import { useAgentDisplayName } from "@/lib/useAgentDisplayName";
import { useNextReplyStore } from "@/lib/nextReplyStore";
import { ComposerVoiceWaveform } from "./ComposerVoiceWaveform";
import { joinVoiceTranscript } from "./voiceTranscript";

export function ThreadComposer({
  showTargetSelector = false,
  compact = false,
  onStartThread,
  onSendNewThread,
  placeholder,
  attachmentSlot,
}: {
  attachmentSlot?: HTMLElement | null;
  showTargetSelector?: boolean;
  compact?: boolean;
  onStartThread?: (firstMessage: string) => void;
  onSendNewThread?: (payload: { text: string; contentBlocksJson?: string | null }) => void;
  placeholder?: string;
} = {}) {
  const runtime = useAgentChatPanelRuntime();
  const composerLayout = useSettingsStore((state) => state.settings.composerLayout);
  const pluginUi = usePluginUiStore((state) => state.plugins);
  const pluginComposerCommands = useMemo(() => pluginUi.flatMap((plugin) => plugin.commands
    .filter((command) => command.placement.includes("composer"))
    .map((command) => ({ plugin, command }))), [pluginUi]);
  const voiceShortcut = useSettingsStore((state) => shortcutCombo(state.settings.shortcuts, "thread.recordVoice"));
  const voiceShortcutHint = voiceShortcut ? ` (${voiceShortcut})` : "";
  const draftOverride = useContext(ComposerDraftOverrideContext);
  const storeInput = useComposerDraftStore((state) => state.input);
  const input = draftOverride ?? storeInput;
  const setInput = useComposerDraftStore((state) => state.setInput);
  const agentSettings = useAgentStore((state) => state.agentSettings);
  const activeThreadId = useAgentStore((state) => state.activeThreadId);
  const paneThreadId = runtime.activeThreadId ?? activeThreadId;
  const workspaceContext = useWorkspaceContextStore((state) => paneThreadId ? state.byThreadId[paneThreadId] : undefined);
  const toggleAttachedFile = useWorkspaceContextStore((state) => state.toggleAttachedFile);
  const setComposerMode = useWorkspaceContextStore((state) => state.setComposerMode);
  const setActiveFile = useWorkspaceContextStore((state) => state.setActiveFile);
  const attachPickedElement = async (picked: PickedElement) => {
    const root = workspaceContext?.root || null;
    const bridge = getBridge();
    const located = root && bridge?.workspaceSearch
      ? await locatePickedElement(root, picked, (query, options) => bridge.workspaceSearch!(root, query, { ...options, caseSensitive: true, wholeWord: false, useIgnoreFiles: true }))
      : { component: null, style: null };
    setInput((current) => `${current}${current.trim() ? "\n\n" : ""}${describePickedElement(picked, located)}`);
    const screenshot = screenshotFile(picked);
    if (screenshot) void appendFiles([screenshot]);
    for (const location of [located.style, located.component]) {
      if (!location) continue;
      if (paneThreadId && !workspaceContext?.attachedFiles.includes(location.path)) toggleAttachedFile(paneThreadId, location.path);
      requestCodeLocation({ path: location.path, line: location.line });
    }
    inputRef.current?.focus();
  };
  const subAgents = useAgentStore((state) => state.subAgents);
  const agentDisplayName = useAgentDisplayName();
  const activeResponderId = runtime.activeThread?.threadHandoffState?.activeAgentId
    ?? runtime.activeThread?.targetAgentId
    ?? runtime.activeThread?.agent_name
    ?? "swarog";
  const handoffAgents = useMemo(() => buildThreadAgentOptions(
    [
      { id: "swarog", name: agentDisplayName("Svarog") },
      { id: "rarog", name: agentDisplayName("Rarog") },
      { id: "leszy", name: "Leszy" },
      ...BUILTIN_WORKSPACE_PERSONAS.map((persona) => ({ id: persona.id, name: persona.label })),
    ],
    [],
    activeResponderId,
  ), [activeResponderId, agentDisplayName]);
  const composerTargets: ComposerTarget[] = useMemo(() => [
    { kind: "current", id: "current", label: agentDisplayName(runtime.activeThread?.agent_name) || "Current responder" },
    ...handoffAgents.map((agent) => ({ kind: "agent" as const, id: agent.id, label: agent.name })),
    ...subAgents
      .filter((agent) => agent.enabled && agent.id !== activeResponderId && !isLeadOnlyPersona(agent.id) && !isLeadOnlyPersona(agent.name))
      .map((agent) => ({ kind: "subagent" as const, id: agent.id, label: agent.name })),
  ], [activeResponderId, agentDisplayName, handoffAgents, runtime.activeThread?.agent_name, subAgents]);
  const [composerTarget, setComposerTarget] = useState<ComposerTarget>(composerTargets[0]);
  const [targetPending, setTargetPending] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  const inputRef = runtime.inputRef;
  const sendMessage = runtime.sendMessage;
  const isStreamingResponse = onSendNewThread ? false : runtime.isStreamingResponse;
  const activeRuntimeThreadId = runtime.activeThreadId;
  const nextReply = useNextReplyStore((state) => (activeRuntimeThreadId ? state.byThreadId[activeRuntimeThreadId] : undefined));
  const stopStreaming = runtime.stopStreaming;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [toolsElement, setToolsElement] = useState<HTMLDivElement | null>(null);
  useDragScroll(toolsElement);
  const sketch = useComposerSketch({ attachments, setAttachments, onClosed: () => inputRef.current?.focus() });
  const browserSessionKey = runtime.activeThread
    ? runtime.activeThread.daemonThreadId ?? `local:${runtime.activeThread.id}`
    : null;
  const browserSession = useThreadBrowserStore((state) => (browserSessionKey ? state.sessions[browserSessionKey] : undefined));
  const browserAvailable = agentSettings.enable_web_browsing_tool && Boolean(browserSessionKey);
  const terminalOpen = useThreadTerminalStore((state) => (browserSessionKey ? Boolean(state.open[browserSessionKey]) : false));
  const mentions = useComposerMentions({
    input,
    setInput,
    inputRef,
    root: workspaceContext?.root || null,
    anchorFile: workspaceContext?.activeFile ?? workspaceContext?.attachedFiles[0] ?? workspaceContext?.openFiles[0] ?? null,
    attachedFiles: workspaceContext?.attachedFiles ?? [],
    attachFile: (path) => { if (paneThreadId) toggleAttachedFile(paneThreadId, path); },
    addAttachment: (attachment) => setAttachments((current) => [...current, attachment]),
    onError: setTargetError,
    terminalSessionKey: browserSessionKey,
  });
  const slashCommands = useComposerSlashCommands({
    input,
    setInput,
    inputRef,
    daemonThreadId: runtime.activeThread?.daemonThreadId ?? null,
    addAttachment: (attachment) => setAttachments((current) => [...current, attachment]),
  });
  const terminalAvailable = Boolean(browserSessionKey) && typeof getBridge()?.startTerminalSession === "function";
  const showOnlyPanel = (panel: "sketch" | "browser" | "terminal") => {
    if (panel !== "sketch") sketch.hideSketch();
    if (panel !== "browser" && browserSessionKey && browserSession?.panelOpen) setBrowserPanelOpen(browserSessionKey, false);
    if (panel !== "terminal" && browserSessionKey && terminalOpen) setThreadTerminalOpen(browserSessionKey, false);
  };
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [plusMenu, setPlusMenu] = useState<DOMRect | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const discardCaptureRef = useRef(false);
  const [recordingStream, setRecordingStream] = useState<MediaStream | null>(null);
  const liveBaseRef = useRef("");
  const liveSessionRef = useRef(0);
  const liveInFlightRef = useRef(false);
  const liveTimerRef = useRef<number | null>(null);
  const history = useComposerInputHistory(input, setInput, runtime.inputRef);
  const budgetNotice = useMemo(() => onSendNewThread ? null : activeThreadBudgetExceededNotice(
    runtime.activeThread?.daemonThreadId,
    runtime.messages,
    runtime.spawnedAgentTree,
  ), [onSendNewThread, runtime.activeThread?.daemonThreadId, runtime.messages, runtime.spawnedAgentTree]);
  const queue = useDaemonPromptQueue(onSendNewThread ? undefined : runtime.activeThread?.daemonThreadId);
  const nextReplyOffer = !onSendNewThread && !isStreamingResponse && !queue.editingId && input === "" ? nextReply : undefined;
  const canSend = Boolean(input.trim() || attachments.length > 0);
  const assignOwnerDirectly = canAssignComposerOwnerDirectly(runtime.activeThread, runtime.messages.length);
  const ttsAvailable = agentSettings.audio_tts_enabled && Boolean(getBridge()?.agentTextToSpeech);
  const updateAgentSetting = useAgentStore((state) => state.updateAgentSetting);
  const voiceCaptureAvailable = agentSettings.audio_stt_enabled
    && typeof window !== "undefined"
    && typeof MediaRecorder !== "undefined"
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && Boolean(getBridge()?.agentSpeechToText);

  const previousTargetThreadRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!showTargetSelector || previousTargetThreadRef.current === activeThreadId) return;
    previousTargetThreadRef.current = activeThreadId;
    setComposerTarget(composerTargets[0]);
    setTargetError(null);
    setTargetPending(false);
  }, [activeThreadId, composerTargets, showTargetSelector]);

  const stopLiveTranscription = () => {
    liveSessionRef.current += 1;
    if (liveTimerRef.current !== null) window.clearInterval(liveTimerRef.current);
    liveTimerRef.current = null;
    setRecordingStream(null);
  };

  const transcribeLiveChunk = async (session: number) => {
    const chunks = recordedChunksRef.current;
    const bridge = getBridge();
    if (liveInFlightRef.current || session !== liveSessionRef.current || chunks.length === 0 || !bridge?.agentSpeechToText) return;
    liveInFlightRef.current = true;
    try {
      const blob = new Blob(chunks, { type: chunks[0].type || "audio/webm" });
      const result = await bridge.agentSpeechToText(await blobToBase64(blob), blob.type, {
        provider: agentSettings.audio_stt_provider,
        model: agentSettings.audio_stt_model,
        language: agentSettings.audio_stt_language || undefined,
      });
      const transcript = readSpeechToTextError(result) ? "" : readSpeechToTextContent(result);
      if (transcript && session === liveSessionRef.current && !discardCaptureRef.current) {
        setInput(joinVoiceTranscript(liveBaseRef.current, transcript));
      }
    } catch (error) {
      console.warn("live speech-to-text chunk failed", error);
    } finally {
      liveInFlightRef.current = false;
    }
  };

  useEffect(() => {
    return () => {
      discardCaptureRef.current = true;
      if (liveTimerRef.current !== null) window.clearInterval(liveTimerRef.current);
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
      stopMediaTracks(mediaStreamRef.current);
      mediaRecorderRef.current = null;
      mediaStreamRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = inputRef.current;
    if (el) applyComposerTextareaSize(el);
  }, [inputRef, input, nextReplyOffer]);

  const appendFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const loaded = await Promise.all(files.map((file) => readComposerAttachment(file)));
    const rejected = files.filter((_, index) => !loaded[index]).map((file) => file.name);
    setTargetError(rejected.length > 0 ? `Could not attach ${rejected.join(", ")}: no local file path is available.` : null);
    setAttachments((current) => [...current, ...loaded.filter((item): item is ComposerAttachment => Boolean(item))]);
  };

  const startThreadGoal = async (goal: string) => {
    const supervisionThreadId = onSendNewThread ? null : runtime.activeThread?.daemonThreadId ?? null;
    if (!goal) {
      setTargetError("Describe the goal after /goal.");
      return;
    }
    if (!supervisionThreadId) {
      setTargetError("/goal needs a thread that has already started. Send a message first, then run /goal.");
      return;
    }
    setTargetError(null);
    setTargetPending(true);
    const run = await startGoalRun({ goal, title: goal.slice(0, 72), priority: "normal", threadId: supervisionThreadId });
    setTargetPending(false);
    if (!run) {
      setTargetError("Could not start the goal. Check that the daemon is running.");
      return;
    }
    history.remember(input);
    setInput("");
    useNotificationStore.getState().addNotification({
      title: "Goal started",
      body: run.title,
      subtitle: "Supervised by this thread's owner.",
      icon: "sparkles",
      source: "system",
    });
  };

  const sendCurrentInput = async () => {
    const goalPrompt = goalPromptFrom(input);
    if (goalPrompt !== null) {
      if (!targetPending) await startThreadGoal(goalPrompt);
      return;
    }
    if (budgetNotice || isStreamingResponse || targetPending) return;
    const payload = buildAttachmentSendPayload(input, attachments);
    if (!payload.text && !payload.contentBlocksJson) return;
    setTargetError(null);
    if (activeRuntimeThreadId) useNextReplyStore.getState().clearSuggestion(activeRuntimeThreadId);

    if (onSendNewThread) {
      history.remember(payload.text);
      onSendNewThread(payload);
      setInput("");
      setAttachments([]);
      sketch.forgetAll();
      return;
    }

    const sendRoute = resolveComposerSendRoute(composerTarget, assignOwnerDirectly);
    if (sendRoute.action === "assign-owner" && runtime.activeThread) {
      useAgentStore.getState().setThreadOwner(runtime.activeThread.id, {
        agentId: sendRoute.agentId,
        agentName: sendRoute.agentName,
      });
      setComposerTarget({ kind: "current", id: "current", label: sendRoute.agentName });
    } else if (sendRoute.action === "spawn-subagent") {
      setTargetPending(true);
      const result = await runtime.spawnSubagent({
        title: composerTarget.label,
        description: payload.text,
        cwd: workspaceContext?.root || null,
      });
      setTargetPending(false);
      if (!result.ok) {
        setTargetError(result.error ?? "Subagent delegation failed.");
        return;
      }
      history.remember(payload.text);
      setInput("");
      setAttachments([]);
      sketch.forgetAll();
      setComposerTarget(targetAfterAcceptedDispatch(composerTarget));
      return;
    } else if (sendRoute.action === "handoff-agent") {
      setTargetPending(true);
      const defaults = buildHandoffDefaults(composerTarget.label);
      const result = await runtime.pushHandoff({
        targetAgentId: composerTarget.id,
        reason: defaults.reason,
        summary: defaults.summary,
      });
      setTargetPending(false);
      if (!result.ok) {
        setTargetError(result.error);
        return;
      }
    }

    if (!runtime.activeThread) onStartThread?.(payload.text);
    history.remember(payload.text);
    sendMessage(payload);
    setInput("");
    setAttachments([]);
    sketch.forgetAll();
  };

  const queueCurrentInput = () => {
    if (budgetNotice) return;
    const payload = buildAttachmentSendPayload(input, attachments);
    if (!payload.text && !payload.contentBlocksJson) return;
    history.remember(payload.text);
    void queue.enqueue(payload).then((ok) => {
      if (!ok) return;
      setInput("");
      setAttachments([]);
      sketch.forgetAll();
    });
  };

  const updateQueuedInput = () => {
    if (!queue.editingId) return;
    const payload = buildAttachmentSendPayload(input, attachments);
    if (!payload.text && !payload.contentBlocksJson) return;
    history.remember(payload.text);
    void queue.updateQueued(queue.editingId, payload).then((ok) => {
      if (!ok) return;
      setInput("");
      setAttachments([]);
      sketch.forgetAll();
    });
  };

  const startEditQueued = (item: (typeof queue.queuedMessages)[number]) => {
    const draft = queuedComposerDraft(item);
    queue.startEdit(item);
    setInput(draft.text);
    setAttachments(draft.attachments);
    sketch.forgetAll();
  };

  // The voice shortcut (Ctrl+M by default) toggles recording from anywhere in the thread surface
  // (including while typing in the textarea — that's where you want it most).
  const toggleRecordingRef = useRef<() => Promise<void>>(async () => {});
  const inactiveSplitPane = draftOverride !== null;
  useEffect(() => {
    if (inactiveSplitPane) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!shortcutMatches("thread.recordVoice", event)) return;
      if (!voiceCaptureAvailable) return;
      event.preventDefault();
      void toggleRecordingRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inactiveSplitPane, voiceCaptureAvailable]);

  const cancelRecording = () => {
    if (!isRecording && !isTranscribing) return;
    discardCaptureRef.current = true;
    stopLiveTranscription();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    stopMediaTracks(mediaStreamRef.current);
    mediaRecorderRef.current = null;
    mediaStreamRef.current = null;
    recordedChunksRef.current = [];
    setIsRecording(false);
    setIsTranscribing(false);
    setInput(liveBaseRef.current);
    runtime.inputRef.current?.focus();
  };
  const cancelRecordingRef = useRef(cancelRecording);
  cancelRecordingRef.current = cancelRecording;
  const captureActive = isRecording || isTranscribing;
  useEffect(() => {
    if (inactiveSplitPane || !captureActive) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelRecordingRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [captureActive, inactiveSplitPane]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentions.handleKeyDown(event)) return;
    if (slashCommands.handleKeyDown(event)) return;
    if (history.handleKeyDown(event)) return;
    if (event.key === "Tab" && !event.shiftKey && nextReplyOffer) {
      event.preventDefault();
      setInput(nextReplyOffer);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (queue.editingId) {
        updateQueuedInput();
      } else if (isStreamingResponse) {
        queueCurrentInput();
      } else {
        void sendCurrentInput();
      }
    }
  };

  const toggleRecording = async () => {
    if (isTranscribing) return;
    if (isRecording) {
      const recorder = mediaRecorderRef.current;
      stopLiveTranscription();
      setIsRecording(false);
      setIsTranscribing(true);
      try {
        const blob = recorder
          ? await collectMediaRecorderBlob(recorder, recordedChunksRef.current)
          : new Blob();
        stopMediaTracks(mediaStreamRef.current);
        mediaRecorderRef.current = null;
        mediaStreamRef.current = null;
        recordedChunksRef.current = [];
        if (discardCaptureRef.current) return;
        if (blob.size === 0) {
          pushToast("No audio captured. Hold Mic a moment longer, then stop.");
          return;
        }
        const bridge = getBridge();
        if (!bridge?.agentSpeechToText) {
          pushToast("Speech-to-text is unavailable.");
          return;
        }
        const mimeType = blob.type || "audio/webm";
        const base64Audio = await blobToBase64(blob);
        const result = await bridge.agentSpeechToText(base64Audio, mimeType, {
          provider: agentSettings.audio_stt_provider,
          model: agentSettings.audio_stt_model,
          language: agentSettings.audio_stt_language || undefined,
        });
        if (discardCaptureRef.current) return;
        const error = readSpeechToTextError(result);
        if (error) {
          pushToast(error);
          return;
        }
        const transcript = readSpeechToTextContent(result);
        if (!transcript) {
          pushToast("Transcription was empty.");
          return;
        }
        setInput(joinVoiceTranscript(liveBaseRef.current, transcript));
      } catch (error) {
        console.error("speech-to-text failed", error);
        if (!discardCaptureRef.current) {
          pushToast(error instanceof Error ? error.message : "Speech-to-text failed.");
        }
      } finally {
        if (!discardCaptureRef.current) {
          setIsTranscribing(false);
        }
      }
      return;
    }
    const bridge = getBridge();
    if (!bridge?.agentSpeechToText || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      return;
    }
    try {
      discardCaptureRef.current = false;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordedChunksRef.current = [];
      const recorder = new MediaRecorder(stream, mediaRecorderOptions());
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };
      recorder.start(200);
      liveBaseRef.current = input;
      setRecordingStream(stream);
      setIsRecording(true);
      if (agentSettings.audio_stt_mode === "live") {
        const session = liveSessionRef.current;
        const intervalMs = Math.min(30, Math.max(1, agentSettings.audio_stt_chunk_seconds)) * 1000;
        liveTimerRef.current = window.setInterval(() => void transcribeLiveChunk(session), intervalMs);
      }
    } catch (error) {
      console.error("microphone capture failed", error);
      stopLiveTranscription();
      stopMediaTracks(mediaStreamRef.current);
      mediaStreamRef.current = null;
      mediaRecorderRef.current = null;
      setIsRecording(false);
      pushToast(error instanceof Error ? error.message : "Microphone capture failed.");
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    void appendFiles(Array.from(event.dataTransfer.files ?? []));
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest(".zorai-sketchpad")) return;
    const files = collectClipboardFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    void appendFiles(files);
  };

  toggleRecordingRef.current = toggleRecording;

  const toggleSketchPanel = () => {
    if (!sketch.sketchOpen) showOnlyPanel("sketch");
    sketch.toggleSketch();
  };
  const toggleBrowserPanel = () => {
    if (!browserSessionKey) return;
    if (!browserSession?.panelOpen) showOnlyPanel("browser");
    setBrowserPanelOpen(browserSessionKey, !browserSession?.panelOpen);
  };
  const toggleTerminalPanel = () => {
    if (!browserSessionKey) return;
    if (!terminalOpen) showOnlyPanel("terminal");
    setThreadTerminalOpen(browserSessionKey, !terminalOpen);
  };
  const toggleAutoplay = () => {
    const next = !agentSettings.audio_tts_auto_speak;
    updateAgentSetting("audio_tts_auto_speak", next);
    pushToast(next ? "Auto-play enabled — new replies will be read aloud." : "Auto-play disabled.", "info");
  };
  const visibleTools = visibleItemIds(COMPOSER_TOOL_IDS, composerLayout);
  const plusMenuItems: ComposerPlusItem[] = [
    ...(visibleTools.includes("attach") ? [{ key: "attach", kind: "action" as const, label: "Attach files", icon: <ComposerIcon kind="attach" />, onSelect: () => fileInputRef.current?.click() }] : []),
    ...(visibleTools.includes("sketch") ? [{ key: "sketch", kind: "panel" as const, label: sketch.hasDraft && !sketch.sketchOpen ? "Sketch · draft" : "Sketch", icon: <ComposerIcon kind="sketch" />, active: sketch.sketchOpen, disabled: sketch.annotating, hint: sketch.annotating ? "Finish the image annotation first" : undefined, onSelect: toggleSketchPanel }] : []),
    ...(visibleTools.includes("browser") && browserAvailable && browserSessionKey ? [{ key: "browser", kind: "panel" as const, label: browserSession?.agentUsed && !browserSession?.panelOpen ? "Browser · in use by Zorai" : "Browser", icon: <ComposerIcon kind="browser" />, active: Boolean(browserSession?.panelOpen), disabled: sketch.annotating, onSelect: toggleBrowserPanel }] : []),
    ...(visibleTools.includes("terminal") && terminalAvailable && browserSessionKey ? [{ key: "terminal", kind: "panel" as const, label: "Terminal", icon: <ComposerIcon kind="terminal" />, active: terminalOpen, disabled: sketch.annotating, onSelect: toggleTerminalPanel }] : []),
    ...(visibleTools.includes("autoplay") && ttsAvailable ? [{ key: "autoplay", kind: "switch" as const, label: "Auto-play replies", icon: <ComposerIcon kind="autoplay" />, active: agentSettings.audio_tts_auto_speak, separatorBefore: true, hint: "Read new assistant replies aloud", onSelect: toggleAutoplay }] : []),
    ...pluginComposerCommands.map(({ plugin, command }, index) => ({ key: `plugin:${plugin.name}/${command.id}`, kind: "action" as const, label: command.title, hint: plugin.name, separatorBefore: index === 0, onSelect: () => runPluginCommand(plugin, command) })),
  ];
  const plusActive = sketch.sketchOpen || Boolean(browserSession?.panelOpen) || terminalOpen;
  const voiceButton = voiceCaptureAvailable && visibleTools.includes("voice") ? (
    <span className="zorai-composer-voice">
    <button
      type="button"
      className={["zorai-composer-icon-button", isRecording ? "zorai-composer-icon-button--recording" : ""].filter(Boolean).join(" ")}
      title={isRecording ? `Stop recording${voiceShortcutHint}` : isTranscribing ? "Transcribing…" : `Record voice message${voiceShortcutHint}`}
      aria-label={isRecording ? "Stop recording" : "Record voice message"}
      disabled={isTranscribing}
      onClick={() => void toggleRecording()}
    >
      <ComposerIcon kind="mic" />
      {isRecording ? <span className="zorai-composer-rec-dot" aria-hidden="true" /> : null}
    </button>
    {captureActive ? (
      <button type="button" className="zorai-composer-voice-cancel" title={isRecording ? "Cancel recording (Esc)" : "Cancel transcription (Esc)"} aria-label={isRecording ? "Cancel recording" : "Cancel transcription"} onClick={cancelRecording}>
        <svg viewBox="0 0 12 12" width="8" height="8" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      </button>
    ) : null}
    </span>
  ) : null;

  const attachmentTiles = attachments.length > 0 ? (
    <AttachmentTiles
      items={attachments.map((attachment) => ({
        ...composerAttachmentToTile(attachment),
        badge: sketch.tileBadge(attachment.id),
      }))}
      onRemove={(id) => {
        setAttachments((current) => current.filter((item) => item.id !== id));
        sketch.forgetAttachment(id);
      }}
      onAnnotate={(attachmentId) => {
        showOnlyPanel("sketch");
        sketch.openAnnotation(attachmentId);
      }}
    />
  ) : null;

  return (
    <div
      className={[
        "zorai-thread-composer",
        compact ? "zorai-thread-composer--compact" : "",
        dropActive ? "zorai-thread-composer--drop" : "",
      ].filter(Boolean).join(" ")}
      onDragOver={(event) => {
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={onDrop}
      onPaste={onPaste}
    >
      {workspaceContext?.root ? (
        <div className="zorai-composer-workspace-context">
          {compact && workspaceContext?.activeFile ? (
            <span className="zorai-composer-context-chip zorai-composer-context-chip--file" title={workspaceContext.activeFile}>
              {workspaceContext.activeFile.split(/[\\/]/).pop() ?? workspaceContext.activeFile}
              {workspaceContext.selection ? `:${workspaceContext.selection.startLine}-${workspaceContext.selection.endLine}` : ""}
            </span>
          ) : null}
          <ProjectRulesPill
            root={workspaceContext.root}
            targets={[...(workspaceContext.activeFile ? [workspaceContext.activeFile] : []), ...workspaceContext.attachedFiles]}
            onOpen={(path) => {
              if (!paneThreadId) return;
              setActiveFile(paneThreadId, path);
              navigateZorai({ view: "code" });
            }}
          />
          {workspaceContext?.attachedFiles.map((filePath) => (
            <span key={filePath} className="zorai-composer-context-chip zorai-composer-context-chip--attached" title={filePath}>
              {filePath.split(/[\\/]/).pop() ?? filePath}
              <button type="button" aria-label={`Detach ${filePath}`} onClick={() => paneThreadId && toggleAttachedFile(paneThreadId, filePath)}>×</button>
            </span>
          ))}
        </div>
      ) : null}

      {attachmentTiles && attachmentSlot ? createPortal(attachmentTiles, attachmentSlot) : attachmentTiles}

      {budgetNotice ? (
        <p className="zorai-composer-budget-notice" role="alert">{budgetNotice}</p>
      ) : null}

      <OperatorQuestionDock inline threadId={runtime.activeThread?.daemonThreadId ?? null} />
      <AgentApprovalOverlay inline threadId={runtime.activeThread?.daemonThreadId ?? null} />

      <ThreadComposerQueue
        items={queue.queuedMessages}
        editingId={queue.editingId}
        sendingIds={queue.sendingIds}
        onEdit={startEditQueued}
        onSendNow={(id) => void queue.sendNow(id)}
        onCancel={(id) => void queue.cancelQueued(id)}
      />

      {targetError ? (
        <p className="zorai-composer-budget-notice zorai-composer-budget-notice--dismissible" role="alert">
          <span>{targetError}</span>
          <button type="button" aria-label="Dismiss" title="Dismiss" onClick={() => setTargetError(null)}>×</button>
        </p>
      ) : null}
      {sketch.pad}
      {browserAvailable && browserSessionKey && browserSession?.panelOpen ? <ComposerBrowserPanel sessionKey={browserSessionKey} onPickElement={(picked) => void attachPickedElement(picked)} /> : null}
      {terminalAvailable && browserSessionKey && terminalOpen ? <ComposerTerminalPanel sessionKey={browserSessionKey} cwd={workspaceContext?.root || undefined} workspaceId={runtime.activeThread?.workspaceId} /> : null}
      <div className="zorai-composer-box">
        {mentions.menu}
        {slashCommands.menu}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => {
            history.commit();
            setInput(event.target.value);
            mentions.onInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length);
            slashCommands.onInputChange(event.target.value, event.target.selectionStart ?? event.target.value.length);
            if (targetError) setTargetError(null);
            applyComposerTextareaSize(event.currentTarget);
          }}
          onBlur={() => { mentions.close(); slashCommands.close(); }}
          onClick={() => history.commit()}
          onKeyDown={handleKeyDown}
          readOnly={isRecording}
          placeholder={isTranscribing ? "Transcribing..." : isRecording ? "Listening…" : queue.editingId ? "Edit queued message…" : isStreamingResponse ? "Queue a follow-up…" : nextReplyOffer ? `${nextReplyOffer}  ⇥ Tab` : placeholder ?? "Message Zorai..."}
          rows={1}
        />
        {isRecording && recordingStream ? <ComposerVoiceWaveform stream={recordingStream} /> : null}

        <div className="zorai-composer-actions">
          <div ref={setToolsElement} className="zorai-composer-actions__left zorai-drag-scroll">
            <input
              ref={fileInputRef}
              type="file"
              hidden
              multiple
              onChange={(event) => {
                void appendFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
            {plusMenuItems.length > 0 ? (
              <button
                type="button"
                className={["zorai-composer-icon-button zorai-composer-plus", plusActive ? "zorai-composer-icon-button--toggled" : ""].filter(Boolean).join(" ")}
                title="Attach files, sketch, browser, terminal and more"
                aria-label="More composer tools"
                aria-haspopup="menu"
                aria-expanded={Boolean(plusMenu)}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setPlusMenu((current) => (current ? null : rect));
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" /></svg>
              </button>
            ) : null}
            {plusMenu ? <ComposerPlusMenu anchor={plusMenu} items={plusMenuItems} onClose={() => setPlusMenu(null)} /> : null}
            {paneThreadId ? (
              <CodeAgentModePicker
                mode={workspaceContext?.mode ?? "agent"}
                onChange={(mode) => setComposerMode(paneThreadId, mode)}
                onExecutePlan={() => {
                  setComposerMode(paneThreadId, "agent");
                  setInput("Execute the plan above.");
                  inputRef.current?.focus();
                }}
              />
            ) : null}
          </div>

          <div className="zorai-composer-actions__right">
            {!compact && showTargetSelector ? (
              <label className="zorai-composer-target">
                <select
                  className="zorai-input"
                  aria-label={assignOwnerDirectly ? "Choose thread owner" : "Choose agent or subagent"}
                  value={composerTargetValue(composerTarget)}
                  disabled={targetPending || isStreamingResponse}
                  onChange={(event) => {
                    const next = parseComposerTarget(event.target.value, composerTargets);
                    const route = resolveComposerSendRoute(next, assignOwnerDirectly);
                    if (route.action === "assign-owner" && runtime.activeThread) {
                      useAgentStore.getState().setThreadOwner(runtime.activeThread.id, {
                        agentId: route.agentId,
                        agentName: route.agentName,
                      });
                      setComposerTarget({ kind: "current", id: "current", label: route.agentName });
                      setTargetError(null);
                      return;
                    }
                    setComposerTarget(next);
                  }}
                >
                  <optgroup label="Responder">
                    {composerTargets.filter((target) => target.kind === "current").map((target) => <option key={composerTargetValue(target)} value={composerTargetValue(target)}>{target.label}</option>)}
                  </optgroup>
                  <optgroup label="Agents">
                    {composerTargets.filter((target) => target.kind === "agent").map((target) => <option key={composerTargetValue(target)} value={composerTargetValue(target)}>{target.label}</option>)}
                  </optgroup>
                  <optgroup label={assignOwnerDirectly ? "Subagents" : "Delegate to subagent"}>
                    {composerTargets.filter((target) => target.kind === "subagent").map((target) => <option key={composerTargetValue(target)} value={composerTargetValue(target)}>{target.label}</option>)}
                  </optgroup>
                </select>
              </label>
            ) : null}
            {voiceButton}
            {voiceCaptureAvailable && !onSendNewThread ? <VoiceConversationButton runtime={runtime} /> : null}
            {queue.editingId ? (
              <>
                <button
                  type="button"
                  className="zorai-composer-icon-button"
                  title="Cancel edit"
                  aria-label="Cancel edit"
                  onClick={() => {
                    queue.cancelEdit();
                    setInput("");
                    setAttachments([]);
                  }}
                >
                  <ComposerIcon kind="cancel" />
                </button>
                <button
                  type="button"
                  className="zorai-composer-icon-button zorai-composer-icon-button--send"
                  title="Update queued message"
                  aria-label="Update queued message"
                  onClick={updateQueuedInput}
                  disabled={!canSend}
                >
                  <ComposerIcon kind="accept" />
                </button>
              </>
            ) : isStreamingResponse ? (
              <>
                <button
                  type="button"
                  className="zorai-composer-icon-button zorai-composer-icon-button--queue"
                  title="Queue message (send when the agent finishes)"
                  aria-label="Queue message"
                  disabled={!canSend}
                  onClick={queueCurrentInput}
                >
                  <ComposerIcon kind="queue" />
                </button>
                <button
                  type="button"
                  className="zorai-composer-icon-button zorai-composer-icon-button--stop"
                  title="Stop generating"
                  aria-label="Stop generating"
                  onClick={() => stopStreaming(activeRuntimeThreadId)}
                >
                  <ComposerIcon kind="stop" />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="zorai-composer-icon-button zorai-composer-icon-button--send"
                title="Send message (Enter)"
                aria-label="Send message"
                onClick={() => void sendCurrentInput()}
                disabled={!canSend}
              >
                <ComposerIcon kind="send" />
              </button>
            )}
          </div>
        </div>
      </div>
      <ComposerFooter
        thread={runtime.activeThread ?? null}
        messages={runtime.messages}
        showEffort={!compact && !composerLayout.hidden.includes("effort")}
        showContext={!composerLayout.hidden.includes("context")}
        showSecurity={visibleTools.includes("security")}
        personaSlot={compact ? <CodeThreadRuntimeSwitcher thread={runtime.activeThread ?? null} variant="footer" /> : undefined}
      />
    </div>
  );
}

export function ComposerIcon({ kind }: { kind: "attach" | "sketch" | "browser" | "terminal" | "mic" | "send" | "stop" | "queue" | "autoplay" | "edit" | "cancel" | "accept" }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (kind === "attach") {
    return (
      <svg {...common}>
        <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
      </svg>
    );
  }
  if (kind === "sketch") {
    return (
      <svg {...common}>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
      </svg>
    );
  }
  if (kind === "browser") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18" />
        <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z" />
      </svg>
    );
  }
  if (kind === "terminal") {
    return (
      <svg {...common}>
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="m6 9 3 3-3 3" />
        <path d="M12 15h5" />
      </svg>
    );
  }
  if (kind === "mic") {
    return (
      <svg {...common}>
        <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <line x1="12" y1="19" x2="12" y2="23" />
        <line x1="8" y1="23" x2="16" y2="23" />
      </svg>
    );
  }
  if (kind === "send") {
    return (
      <svg {...common}>
        <line x1="12" y1="19" x2="12" y2="5" />
        <polyline points="5 12 12 5 19 12" />
      </svg>
    );
  }
  if (kind === "stop") {
    return (
      <svg {...common}>
        <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (kind === "cancel") {
    return (
      <svg {...common}>
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    );
  }
  if (kind === "accept") {
    return (
      <svg {...common}>
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }
  if (kind === "edit") {
    return (
      <svg {...common} width={12} height={12}>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
      </svg>
    );
  }
  if (kind === "autoplay") {
    return (
      <svg {...common}>
        <polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}
