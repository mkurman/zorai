import { createContext, memo, useContext, useEffect, useState, type ReactNode, type RefObject } from "react";
import {
  compactionArtifactDisplayText,
  compactionArtifactHasExpandablePayload,
  compactionArtifactHeaderText,
  compactionArtifactPayloadText,
  isCompactionArtifactMessage,
} from "@/components/agent-chat-panel/chat-view/compactionArtifact";
import { assistantMessageHasVisibleContent } from "@/components/agent-chat-panel/chat-view/helpers";
import { MarkdownContent } from "@/components/agent-chat-panel/chat-view/markdown";
import type { AgentMessage } from "@/lib/agentStore";
import { visibleGeminiReasoning } from "@/lib/geminiThought";
import { AttachmentTiles } from "./attachmentTiles";
import { splitMessageAttachments } from "./messageAttachments";
import { useAgentDisplayName } from "@/lib/useAgentDisplayName";
import { CodeContextMenu } from "@/zorai/features/code/CodeToolbarMenu";
import { messageMenuItems, wantsNativeContextMenu } from "./threadContextMenus";
import { activityPreview, formatActivityElapsed } from "@/components/agent-chat-panel/chat-view/activityPreview";

export function isMessageFromCurrentViewSession(message: AgentMessage, mountedAt: number): boolean {
  const createdAt = message.createdAt < 10_000_000_000
    ? message.createdAt * 1000
    : message.createdAt;
  return createdAt >= mountedAt;
}

export function isRetryableErrorMessage(message: AgentMessage): boolean {
  if (message.role !== "assistant" || message.isStreaming) return false;
  return /^error\s*:/i.test(message.content.trim());
}

export type ThreadMessageActions = {
  speak: (message: AgentMessage) => void;
  feedback: (threadId: string, messageId: string, reaction: "up" | "down" | null) => void | Promise<void>;
  regenerate: (messageId: string) => void;
  fork: (messageId: string) => void | Promise<void>;
  rewind: (messageId: string, anchor?: { x: number; y: number }) => void;
  deleteMessage: (threadId: string, messageId: string) => void;
  retry: () => void;
  pin: (threadId: string, messageId: string) => void | Promise<void>;
  unpin: (threadId: string, messageId: string) => void | Promise<void>;
  quote: (text: string) => void;
};

const ThreadMessageActionsContext = createContext<RefObject<ThreadMessageActions | null> | null>(null);

export function ThreadMessageActionsProvider({
  actionsRef,
  children,
}: {
  actionsRef: RefObject<ThreadMessageActions | null>;
  children: ReactNode;
}) {
  return <ThreadMessageActionsContext.Provider value={actionsRef}>{children}</ThreadMessageActionsContext.Provider>;
}

export function shouldOfferMessageRetry(
  message: AgentMessage,
  latestAssistantMessageId: string | undefined,
  _mountedAt: number,
  hasUserMessage: boolean,
): boolean {
  return Boolean(hasUserMessage)
    && message.id === latestAssistantMessageId
    && isRetryableErrorMessage(message);
}

export const NativeThreadMessageBubble = memo(function NativeThreadMessageBubble({
  message,
  threadAgentName,
  onPin,
  onUnpin,
  ttsEnabled,
  speaking,
  speechLoading,
  speechQueued,
  onSpeak,
  onRetry,
  onFeedback,
  onRegenerate,
  onFork,
  onDelete,
  offerRetry = false,
  canRewind = false,
}: {
  message: AgentMessage;
  threadAgentName?: string;
  onPin?: () => void | Promise<void>;
  onUnpin?: () => void | Promise<void>;
  ttsEnabled: boolean;
  speaking: boolean;
  speechLoading: boolean;
  speechQueued: boolean;
  onSpeak?: () => void;
  onRetry?: () => void;
  onFeedback?: (reaction: "up" | "down" | null) => void | Promise<void>;
  onRegenerate?: () => void;
  onFork?: () => void | Promise<void>;
  onDelete?: () => void;
  offerRetry?: boolean;
  canRewind?: boolean;
}) {
  const actionsRef = useContext(ThreadMessageActionsContext);
  const sharedActions = Boolean(actionsRef);
  const [retryDismissed, setRetryDismissed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; plainText: string; selection: string } | null>(null);
  const agentDisplayName = useAgentDisplayName();
  if (isCompactionArtifactMessage(message)) {
    return (
      <NativeCompactionArtifact
        message={message}
        copied={copied}
        onCopy={() => {
          try {
            navigator.clipboard.writeText(compactionArtifactDisplayText(message));
          } catch {
            // Ignore clipboard failures.
          }
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
        onDelete={onDelete}
        onFork={onFork}
      />
    );
  }
  const fromUser = message.role === "user";
  const isAssistant = message.role === "assistant";
  const author = agentDisplayName(message.authorAgentName) ?? (fromUser ? "You" : message.role === "assistant" ? (threadAgentName ?? "Zorai") : message.role);
  const tokenText = message.totalTokens > 0 ? `${message.totalTokens.toLocaleString()} tokens` : null;
  const overflowClass = sharedActions ? " zorai-message-action--overflow" : "";
  const { displayText, tiles } = splitMessageAttachments(message.content, message.contentBlocks);
  const reasoning = visibleGeminiReasoning(message.reasoning);
  const hasVisibleContent = assistantMessageHasVisibleContent(displayText);
  const shouldRenderContent = hasVisibleContent || (!fromUser && !reasoning && tiles.length === 0);

  return (
    <article
      id={`zorai-message-${message.id}`}
      className={["zorai-message", fromUser ? "zorai-message--user" : "", message.pinnedForCompaction ? "zorai-message--pinned" : ""].filter(Boolean).join(" ")}
      onContextMenu={sharedActions ? (event) => {
        const domSelection = window.getSelection();
        const selection = domSelection && !domSelection.isCollapsed && event.currentTarget.contains(domSelection.anchorNode) && event.currentTarget.contains(domSelection.focusNode) ? domSelection.toString().trim() : "";
        if (wantsNativeContextMenu(event.target as Element, selection ? "" : domSelection?.toString() ?? "")) return;
        event.preventDefault();
        const rendered = event.currentTarget.querySelector<HTMLElement>(".zorai-message__content")?.innerText ?? "";
        setMenu({ x: event.clientX, y: event.clientY, plainText: rendered.trim() || displayText || message.content, selection });
      } : undefined}
    >
      {reasoning ? (
        <ThreadReasoningBlock content={reasoning} streaming={Boolean(message.isStreaming)} durationMs={message.thinkingMs} tokens={message.reasoningTokens} />
      ) : null}
      {tiles.length > 0 ? <AttachmentTiles items={tiles} /> : null}
      {shouldRenderContent ? (
        <div className="zorai-message__content">
          {hasVisibleContent ? (
            <MarkdownContent content={displayText} streaming={Boolean(message.isStreaming)} />
          ) : null}
        </div>
      ) : null}
      {hasVisibleContent && message.toolCalls && message.toolCalls.length > 0 ? (
        <div className="zorai-message__tools">{message.toolCalls.length} tool calls</div>
      ) : null}
      {(sharedActions ? offerRetry : Boolean(onRetry)) && !retryDismissed ? (
        <div className="zorai-message-retry" role="alert">
          <div>
            <strong>{isRateLimitError(message.content) ? "Provider rate limit" : "Agent request failed"}</strong>
            <span>Retry the last message?</span>
          </div>
          <div className="zorai-message-retry__actions">
            <button
              type="button"
              className="zorai-primary-button"
              onClick={() => {
                setRetryDismissed(true);
                const actions = actionsRef?.current;
                if (actions) actions.retry();
                else onRetry?.();
              }}
            >
              Yes, retry
            </button>
            <button type="button" className="zorai-ghost-button" onClick={() => setRetryDismissed(true)}>No</button>
          </div>
        </div>
      ) : null}
      <div className="zorai-message__actions">
        <span className="zorai-message__action-meta"><strong>{author}</strong> · {formatTime(message.createdAt)}{tokenText ? ` / ${tokenText}` : ""}</span>
        <span className="zorai-message__info" tabIndex={0} aria-label={`${author}, ${formatTime(message.createdAt)}${tokenText ? `, ${tokenText}` : ""}`}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5" /><path d="M12 7.6v.4" /></svg>
          <span className="zorai-message__info-card" role="tooltip">
            <strong>{author}</strong>
            <span>{formatTime(message.createdAt)}</span>
            {tokenText ? <span>{tokenText}</span> : null}
          </span>
        </span>
        {hasVisibleContent ? (
          <button
            type="button"
            className="zorai-ghost-button zorai-message-action"
            title={copied ? "Copied" : "Copy message"}
            aria-label={copied ? "Copied" : "Copy message"}
            onClick={() => {
              try {
                navigator.clipboard.writeText(displayText || message.content);
              } catch {
                // Ignore clipboard failures.
              }
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            <MessageActionIcon kind={copied ? "copied" : "copy"} />
          </button>
        ) : null}
        {sharedActions && canRewind ? (
          <button
            type="button"
            className="zorai-ghost-button zorai-message-action"
            title="Rewind or restore a checkpoint: take this message and everything after it out of the thread, restore the code to before it, or both"
            aria-label="Rewind or restore checkpoint"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              actionsRef?.current?.rewind(message.id, { x: rect.left, y: rect.bottom + 2 });
            }}
          >
            <MessageActionIcon kind="rewind" />
          </button>
        ) : null}
        {(sharedActions || onFork) && !message.isStreaming ? (
          <button
            type="button"
            className={"zorai-ghost-button zorai-message-action" + overflowClass}
            title="Fork thread from this message"
            aria-label="Fork thread from this message"
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) void actions.fork(message.id);
              else void onFork?.();
            }}
          >
            <MessageActionIcon kind="fork" />
          </button>
        ) : null}
        {isAssistant && (sharedActions || onFeedback) && !message.isStreaming ? (
          <>
            <button
              type="button"
              className={["zorai-ghost-button zorai-message-action", message.feedback === "up" ? "zorai-button--active" : ""].filter(Boolean).join(" ")}
              title={message.feedback === "up" ? "Clear positive feedback" : "Good response"}
              aria-label={message.feedback === "up" ? "Clear positive feedback" : "Good response"}
              onClick={() => {
                const reaction = message.feedback === "up" ? null : "up";
                const actions = actionsRef?.current;
                if (actions) void actions.feedback(message.threadId, message.id, reaction);
                else void onFeedback?.(reaction);
              }}
            >
              <MessageActionIcon kind="thumb-up" filled={message.feedback === "up"} />
            </button>
            <button
              type="button"
              className={["zorai-ghost-button zorai-message-action", message.feedback === "down" ? "zorai-button--active" : ""].filter(Boolean).join(" ")}
              title={message.feedback === "down" ? "Clear negative feedback" : "Bad response"}
              aria-label={message.feedback === "down" ? "Clear negative feedback" : "Bad response"}
              onClick={() => {
                const reaction = message.feedback === "down" ? null : "down";
                const actions = actionsRef?.current;
                if (actions) void actions.feedback(message.threadId, message.id, reaction);
                else void onFeedback?.(reaction);
              }}
            >
              <MessageActionIcon kind="thumb-down" filled={message.feedback === "down"} />
            </button>
          </>
        ) : null}
        {(isAssistant || fromUser) && (sharedActions || onRegenerate) && !message.isStreaming ? (
          <button
            type="button"
            className={"zorai-ghost-button zorai-message-action" + overflowClass}
            title={fromUser ? "Resend message" : "Regenerate response"}
            aria-label={fromUser ? "Resend message" : "Regenerate response"}
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) actions.regenerate(message.id);
              else onRegenerate?.();
            }}
          >
            <MessageActionIcon kind="regenerate" />
          </button>
        ) : null}
        {ttsEnabled && hasVisibleContent ? (
          <button
            type="button"
            className={["zorai-ghost-button zorai-message-action" + overflowClass, speaking ? "zorai-button--active" : ""].filter(Boolean).join(" ")}
            disabled={speechLoading}
            title={speechLoading ? "Synthesizing speech…" : speechQueued ? "Queued for playback" : speaking ? "Stop speech (Ctrl+L)" : "Read aloud (Ctrl+L plays latest)"}
            aria-label={speechLoading ? "Synthesizing speech" : speechQueued ? "Queued for playback" : speaking ? "Stop speech" : "Read aloud"}
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) actions.speak(message);
              else onSpeak?.();
            }}
          >
            <MessageActionIcon kind="speak" animated={speechLoading || speaking || speechQueued} />
          </button>
        ) : null}
        {message.pinnedForCompaction ? (
          <button type="button" className={"zorai-ghost-button zorai-message-action zorai-button--active" + overflowClass} title="Unpin from compaction" aria-label="Unpin from compaction" onClick={() => {
            const actions = actionsRef?.current;
            if (actions) void actions.unpin(message.threadId, message.id);
            else void onUnpin?.();
          }}>
            <MessageActionIcon kind="pin" filled />
          </button>
        ) : (
          <button type="button" className={"zorai-ghost-button zorai-message-action" + overflowClass} title="Pin for compaction" aria-label="Pin for compaction" onClick={() => {
            const actions = actionsRef?.current;
            if (actions) void actions.pin(message.threadId, message.id);
            else void onPin?.();
          }}>
            <MessageActionIcon kind="pin" />
          </button>
        )}
        {(sharedActions || onDelete) ? (
          <button
            type="button"
            className={"zorai-ghost-button zorai-message-action" + overflowClass}
            title="Delete message"
            aria-label="Delete message"
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) actions.deleteMessage(message.threadId, message.id);
              else onDelete?.();
            }}
          >
            <MessageActionIcon kind="delete" />
          </button>
        ) : null}
        {sharedActions ? (
          <button
            type="button"
            className="zorai-ghost-button zorai-message-action zorai-message-action--more"
            title="More actions"
            aria-label="More actions"
            aria-haspopup="menu"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const rendered = event.currentTarget.closest("article")?.querySelector<HTMLElement>(".zorai-message__content")?.innerText ?? "";
              setMenu({ x: rect.left, y: rect.bottom + 4, plainText: rendered.trim() || displayText || message.content, selection: "" });
            }}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
          </button>
        ) : null}
      </div>
      {menu ? (
        <CodeContextMenu
          x={menu.x}
          y={menu.y}
          label="Message actions"
          onClose={() => setMenu(null)}
          items={messageMenuItems({
            isAssistant,
            isUser: fromUser,
            streaming: Boolean(message.isStreaming),
            pinned: Boolean(message.pinnedForCompaction),
            canSpeak: ttsEnabled && isAssistant,
            hasText: hasVisibleContent || Boolean(message.content.trim()) || Boolean(menu.selection),
            hasSelection: Boolean(menu.selection),
            onCopy: () => { void navigator.clipboard?.writeText(menu.selection || menu.plainText); },
            onCopyMarkdown: () => { void navigator.clipboard?.writeText(displayText || message.content); },
            onQuote: () => actionsRef?.current?.quote(menu.selection || menu.plainText),
            onFork: () => { void actionsRef?.current?.fork(message.id); },
            onRegenerate: () => actionsRef?.current?.regenerate(message.id),
            onSpeak: () => actionsRef?.current?.speak(menu.selection ? { ...message, content: menu.selection } : message),
            onTogglePin: () => {
              const actions = actionsRef?.current;
              if (!actions) return;
              if (message.pinnedForCompaction) void actions.unpin(message.threadId, message.id);
              else void actions.pin(message.threadId, message.id);
            },
            onDelete: () => actionsRef?.current?.deleteMessage(message.threadId, message.id),
          })}
        />
      ) : null}
    </article>
  );
}, (previous, next) => (
  previous.message === next.message
  && previous.threadAgentName === next.threadAgentName
  && previous.ttsEnabled === next.ttsEnabled
  && previous.speaking === next.speaking
  && previous.speechLoading === next.speechLoading
  && previous.speechQueued === next.speechQueued
  && previous.offerRetry === next.offerRetry
));

function formatThoughtDuration(startedAt: number, now: number): string {
  return formatActivityElapsed(now - startedAt);
}

export function ThreadReasoningBlock({ content, streaming, durationMs, tokens }: { content: string; streaming: boolean; durationMs?: number; tokens?: number }) {
  const [open, setOpen] = useState(false);

  if (!content.trim()) {
    return (
      <div className="zorai-message__reasoning" data-streaming={streaming ? "true" : undefined}>
        <span className="zorai-message__reasoning-toggle zorai-message__reasoning-toggle--static">
          <ThreadReasoningChrome streaming={streaming} content={content} durationMs={durationMs} tokens={tokens} />
        </span>
      </div>
    );
  }

  return (
    <details
      className={`zorai-message__reasoning ${streaming ? "zorai-message__reasoning--streaming" : ""}`}
      data-streaming={streaming ? "true" : undefined}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="zorai-message__reasoning-toggle">
        <ThreadReasoningChrome streaming={streaming} content={content} durationMs={durationMs} tokens={tokens} />
      </summary>
      {open ? (
        <div>
          <MarkdownContent content={content} streaming={streaming} />
        </div>
      ) : null}
    </details>
  );
}

const ThreadReasoningChrome = memo(function ThreadReasoningChrome({
  content,
  streaming,
  durationMs,
  tokens,
}: {
  content: string;
  streaming: boolean;
  durationMs?: number;
  tokens?: number;
}) {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const durationText = streaming
    ? formatThoughtDuration(startedAt, now)
    : durationMs !== undefined ? formatActivityElapsed(durationMs) : formatStaticThoughtDuration(content);
  const preview = streaming ? activityPreview(content) : "";
  const label = preview
    ? (durationText ? `${preview} · ${durationText}` : preview)
    : streaming
      ? (durationText ? `Thinking · ${durationText}` : "Thinking")
      : `Thought for ${durationText || "a moment"}${tokens ? ` · ${tokens.toLocaleString()} tokens` : ""}`;

  return (
    <>
      <span className="zorai-message__reasoning-mark"><ThoughtMark active={streaming} /></span>
      <span className={streaming ? "zorai-message__reasoning-label zorai-message__reasoning-label--streaming" : "zorai-message__reasoning-label"}>
        {label}
        {streaming ? (
          <span className="zorai-message__reasoning-shine" aria-hidden="true">
            <span className="zorai-message__reasoning-shine-text">{label}</span>
          </span>
        ) : null}
      </span>
    </>
  );
}, (prev, next) => {
  if (prev.streaming !== next.streaming || prev.durationMs !== next.durationMs || prev.tokens !== next.tokens) return false;
  if (prev.streaming && next.streaming) return activityPreview(prev.content) === activityPreview(next.content);
  return prev.content === next.content;
});

const THOUGHT_MARK_PATH = [
  "M12 3.2 13.55 9.05 19.8 10.5 13.55 11.95 12 17.8 10.45 11.95 4.2 10.5 10.45 9.05Z",
  "M18.55 15.35 19.25 17.25 21.2 17.95 19.25 18.65 18.55 20.55 17.85 18.65 15.9 17.95 17.85 17.25Z",
].join("");

const ThoughtMark = memo(function ThoughtMark({ active }: { active: boolean }) {
  return (
    <svg
      className={["zorai-thought-mark", active ? "zorai-thought-mark--active" : ""].filter(Boolean).join(" ")}
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        className="zorai-thought-mark__line zorai-thought-mark__base"
        d={THOUGHT_MARK_PATH}
      />
    </svg>
  );
});

function formatStaticThoughtDuration(content: string): string {
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  if (words <= 0) {
    return "";
  }
  const seconds = Math.max(1, Math.round(words / 12));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function MessageActionIcon({ kind, filled = false, animated = false }: { kind: "speak" | "pin" | "copy" | "copied" | "thumb-up" | "thumb-down" | "regenerate" | "rewind" | "fork" | "delete"; filled?: boolean; animated?: boolean }) {
  if (kind === "speak") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill={filled ? "currentColor" : "none"} />
        <path className={animated ? "zorai-speak-wave zorai-speak-wave--1" : undefined} d="M15.54 8.46a5 5 0 0 1 0 7.07" />
        <path className={animated ? "zorai-speak-wave zorai-speak-wave--2" : undefined} d="M19.07 4.93a10 10 0 0 1 0 14.14" />
      </svg>
    );
  }
  if (kind === "pin") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 17v5" />
        <path d="M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z" />
      </svg>
    );
  }
  if (kind === "copy") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    );
  }
  if (kind === "copied") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 6 9 17l-5-5" />
      </svg>
    );
  }
  if (kind === "thumb-up") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 10v12" />
        <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
      </svg>
    );
  }
  if (kind === "thumb-down") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 14V2" />
        <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
      </svg>
    );
  }
  if (kind === "regenerate") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 3v6h-6" />
      </svg>
    );
  }
  if (kind === "rewind") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 12a9 9 0 1 0 2.64-6.36" />
        <path d="M3 3v6h6" />
      </svg>
    );
  }
  if (kind === "fork") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="6" cy="6" r="3" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="12" cy="18" r="3" />
        <path d="M6 9c0 3 2.5 6 6 6" />
        <path d="M18 9c0 3-2.5 6-6 6" />
      </svg>
    );
  }
  if (kind === "delete") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
        <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        <line x1="10" y1="11" x2="10" y2="17" />
        <line x1="14" y1="11" x2="14" y2="17" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 14V2" />
      <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
    </svg>
  );
}

function NativeCompactionArtifact({
  message,
  copied,
  onCopy,
  onDelete,
  onFork,
}: {
  message: AgentMessage;
  copied: boolean;
  onCopy: () => void;
  onDelete?: () => void;
  onFork?: () => void | Promise<void>;
}) {
  const actionsRef = useContext(ThreadMessageActionsContext);
  const sharedActions = Boolean(actionsRef);
  const [expanded, setExpanded] = useState(false);
  const headerText = compactionArtifactHeaderText(message);
  const payloadText = compactionArtifactPayloadText(message);
  const canExpand = compactionArtifactHasExpandablePayload(message);

  return (
    <article id={`zorai-message-${message.id}`} className="zorai-message zorai-message--compaction">
      <div className="zorai-message__meta">
        <strong>Auto compaction</strong>
      </div>
      <div className="zorai-compaction">
        <div className="zorai-compaction__header">
          <MarkdownContent content={headerText || "Context compacted for continuity."} />
        </div>
        {canExpand ? (
          <details
            className="zorai-compaction__payload"
            open={expanded}
            onToggle={(event) => setExpanded(event.currentTarget.open)}
          >
            <summary className="zorai-compaction__payload-toggle">
              {expanded ? "Hide checkpoint" : "Show compaction checkpoint"}
            </summary>
            <div className="zorai-compaction__payload-body">
              <MarkdownContent content={payloadText} />
            </div>
          </details>
        ) : null}
      </div>
      <div className="zorai-message__actions">
        <span className="zorai-message__action-meta">{formatTime(message.createdAt)}</span>
        <button
          type="button"
          className="zorai-ghost-button zorai-message-action"
          title={copied ? "Copied" : "Copy compaction"}
          aria-label={copied ? "Copied" : "Copy compaction"}
          onClick={onCopy}
        >
          <MessageActionIcon kind={copied ? "copied" : "copy"} />
        </button>
        {(sharedActions || onFork) && !message.isStreaming ? (
          <button
            type="button"
            className="zorai-ghost-button zorai-message-action"
            title="Fork thread from this message"
            aria-label="Fork thread from this message"
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) void actions.fork(message.id);
              else void onFork?.();
            }}
          >
            <MessageActionIcon kind="fork" />
          </button>
        ) : null}
        {(sharedActions || onDelete) ? (
          <button
            type="button"
            className="zorai-ghost-button zorai-message-action"
            title="Delete message"
            aria-label="Delete message"
            onClick={() => {
              const actions = actionsRef?.current;
              if (actions) actions.deleteMessage(message.threadId, message.id);
              else onDelete?.();
            }}
          >
            <MessageActionIcon kind="delete" />
          </button>
        ) : null}
      </div>
    </article>
  );
}

function isRateLimitError(content: string): boolean {
  return /\b429\b|rate[ -]?limit|quota/i.test(content);
}

function formatTime(timestamp: number): string {
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "pending";
}
