import { useCallback, useMemo, useRef } from "react";
import { threadTurnIsActive } from "@/components/agent-chat-panel/runtime/threadTurnState";
import { useAgentStore, type AgentMessage } from "@/lib/agentStore";
import { pushToast } from "@/lib/toastStore";
import type { VoiceRuntime } from "./useBundledVoice";

export type PinnableVoiceRuntime = VoiceRuntime & {
  activeThreadId: string | null;
  openThread: (threadId: string, options?: { reuseLoaded?: boolean }) => void;
};

const EMPTY_MESSAGES: AgentMessage[] = [];
const RETURN_TIMEOUT_MS = 2000;

export function voiceSendTargetsPinnedThread(pinnedThreadId: string, runtimeThreadId: string | null, globalActiveThreadId: string | null): boolean {
  return runtimeThreadId === pinnedThreadId && globalActiveThreadId === pinnedThreadId;
}

export function usePinnedVoiceRuntime(runtime: PinnableVoiceRuntime, pinnedThreadId: string | null): VoiceRuntime {
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const pinnedMessages = useAgentStore((state) => (pinnedThreadId ? state.messages[pinnedThreadId] : undefined));
  const messages = pinnedThreadId ? pinnedMessages ?? EMPTY_MESSAGES : runtime.messages;
  const isStreamingResponse = pinnedThreadId ? threadTurnIsActive(messages) : runtime.isStreamingResponse;

  const sendMessage = useCallback((payload: { text: string }) => {
    const ready = () => !pinnedThreadId || voiceSendTargetsPinnedThread(pinnedThreadId, runtimeRef.current.activeThreadId, useAgentStore.getState().activeThreadId);
    if (ready()) {
      runtimeRef.current.sendMessage(payload);
      return;
    }
    runtimeRef.current.openThread(pinnedThreadId as string, { reuseLoaded: true });
    const deadline = Date.now() + RETURN_TIMEOUT_MS;
    const attempt = () => {
      if (ready()) runtimeRef.current.sendMessage(payload);
      else if (Date.now() < deadline) window.requestAnimationFrame(attempt);
      else pushToast("Couldn't return to the voice conversation's thread, so that request wasn't sent.", "error");
    };
    window.requestAnimationFrame(attempt);
  }, [pinnedThreadId]);

  return useMemo(() => ({ messages, isStreamingResponse, sendMessage }), [isStreamingResponse, messages, sendMessage]);
}
