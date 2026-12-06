import { beforeEach, describe, expect, it } from "vitest";
import { useAgentStore } from "@/lib/agentStore";
import type { AgentMessage, AgentThread } from "@/lib/agentStore";
import { applyDaemonRetryStatusEvent, getThreadRetryStatus } from "@/zorai/features/threads/threadRetryStatus";
import {
  clearRetryStatusForDaemonProgressEvent,
  hasOpenLocalAssistantStream,
  isAuxiliaryDaemonError,
  isOversizedDaemonReplyError,
  isThreadlessDaemonStreamEvent,
  resolveDaemonEventLocalThreadId,
} from "./useDaemonAgentEvents";

function makeThread(id: string, daemonThreadId: string): AgentThread {
  return {
    id,
    daemonThreadId,
    workspaceId: null,
    surfaceId: null,
    paneId: null,
    agent_name: "zorai",
    title: id,
    createdAt: 1,
    updatedAt: 1,
    messageCount: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    compactionCount: 0,
    lastMessagePreview: "",
    upstreamThreadId: null,
    upstreamTransport: undefined,
    upstreamProvider: null,
    upstreamModel: null,
    upstreamAssistantId: null,
  };
}

function makeAssistantMessage(id: string, isStreaming: boolean): AgentMessage {
  return {
    id,
    threadId: "local-b",
    createdAt: 1,
    role: "assistant",
    content: "",
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    isCompactionSummary: false,
    isStreaming,
  };
}

describe("resolveDaemonEventLocalThreadId", () => {
  beforeEach(() => {
    useAgentStore.setState({
      threads: [
        makeThread("local-a", "daemon-a"),
        makeThread("local-b", "daemon-b"),
      ],
      messages: {},
      todos: {},
      activeThreadId: "local-b",
      threadHistoryStack: [],
    } as any);
  });

  it("routes stream events by daemon thread id instead of active fallback", () => {
    expect(resolveDaemonEventLocalThreadId(
      { type: "delta", thread_id: "daemon-a" },
      "local-b",
      "daemon-b",
    )).toBe("local-a");
  });

  it("drops foreign daemon events when their thread is not loaded locally", () => {
    expect(resolveDaemonEventLocalThreadId(
      { type: "delta", thread_id: "daemon-unknown" },
      "local-b",
      "daemon-b",
    )).toBeNull();
  });

  it("identifies stream events without thread ids as unsafe for active-thread fallback", () => {
    expect(isThreadlessDaemonStreamEvent({ type: "delta" })).toBe(true);
    expect(isThreadlessDaemonStreamEvent({ type: "reasoning" })).toBe(true);
    expect(isThreadlessDaemonStreamEvent({ type: "tool_call" })).toBe(true);
    expect(isThreadlessDaemonStreamEvent({ type: "workflow_notice" })).toBe(false);
    expect(isThreadlessDaemonStreamEvent({ type: "turn_interrupted" })).toBe(true);
    expect(isThreadlessDaemonStreamEvent({ type: "delta", thread_id: "daemon-b" })).toBe(false);
    expect(isThreadlessDaemonStreamEvent({ type: "turn_interrupted", thread_id: "daemon-b" })).toBe(false);
  });

  it("drops threadless stream events unless a local assistant stream is already open", () => {
    expect(resolveDaemonEventLocalThreadId(
      { type: "delta" },
      "local-b",
      "daemon-b",
      { allowThreadlessFallback: hasOpenLocalAssistantStream("local-b") },
    )).toBeNull();

    useAgentStore.setState({
      messages: {
        "local-b": [makeAssistantMessage("assistant-streaming", true)],
      },
    } as any);

    expect(resolveDaemonEventLocalThreadId(
      { type: "delta" },
      "local-b",
      "daemon-b",
      { allowThreadlessFallback: hasOpenLocalAssistantStream("local-b") },
    )).toBe("local-b");

    useAgentStore.setState({
      messages: {
        "local-b": [makeAssistantMessage("assistant-done", false)],
      },
    } as any);

    expect(resolveDaemonEventLocalThreadId(
      { type: "delta" },
      "local-b",
      "daemon-b",
      { allowThreadlessFallback: hasOpenLocalAssistantStream("local-b") },
    )).toBeNull();
  });
});


describe("clearRetryStatusForDaemonProgressEvent", () => {
  it("clears a stale retry banner as soon as tool work resumes", () => {
    applyDaemonRetryStatusEvent({
      thread_id: "daemon-b",
      phase: "waiting",
      attempt: 2,
      max_retries: 0,
      delay_ms: 30_000,
      failure_class: "rate_limit",
      message: "429",
    });
    expect(getThreadRetryStatus("daemon-b")).not.toBeNull();

    clearRetryStatusForDaemonProgressEvent({ type: "tool_call", thread_id: "daemon-b" });

    expect(getThreadRetryStatus("daemon-b")).toBeNull();
  });
});

describe("isOversizedDaemonReplyError", () => {
  const message = "daemon response too large for IPC: 17670386 bytes exceeds 16777216 bytes (AgentThreadList)";

  it("keeps a streaming reply alive when an unrelated daemon reply was too big to send", () => {
    expect(isOversizedDaemonReplyError({ type: "error", message })).toBe(true);
  });

  it("still ends the stream for errors that belong to a thread or are about something else", () => {
    expect(isOversizedDaemonReplyError({ type: "error", message, thread_id: "t1" })).toBe(false);
    expect(isOversizedDaemonReplyError({ type: "error", message: "provider rate limited" })).toBe(false);
  });
});

describe("isAuxiliaryDaemonError", () => {
  it("isolates message feedback failures from turn failures", () => {
    expect(isAuxiliaryDaemonError({
      type: "error",
      message: "message_feedback:message_not_found",
    })).toBe(true);
  });

  it("keeps provider and agent-loop failures terminal", () => {
    expect(isAuxiliaryDaemonError({
      type: "error",
      message: "429 rate limit exceeded",
    })).toBe(false);
    expect(isAuxiliaryDaemonError({
      type: "done",
      message: "message_feedback:message_not_found",
    })).toBe(false);
  });
});
