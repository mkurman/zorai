import type { CodeToolbarMenuItem } from "@/zorai/features/code/CodeToolbarMenu";
import type { ThreadPanelId } from "./threadSidePanel";
import type { ThreadSplitLayout } from "./threadSplitModel";
import { antigravityRefreshMenuItems } from "./antigravityRefresh";

export function quoteForComposer(current: string, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return current;
  const quote = trimmed.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
  const before = current.trimEnd();
  return `${before ? `${before}\n\n` : ""}${quote}\n\n`;
}

export function wantsNativeContextMenu(target: Element | null, selectionText: string): boolean {
  return Boolean(selectionText.trim()) || Boolean(target?.closest("a[href], input, textarea, [contenteditable=true], .monaco-editor"));
}

export function messageMenuItems({ isAssistant, isUser = false, streaming, pinned, canSpeak, hasText, hasSelection = false, onCopy, onCopyMarkdown, onQuote, onFork, onRegenerate, onSpeak, onTogglePin, onDelete }: {
  isAssistant: boolean;
  isUser?: boolean;
  streaming: boolean;
  pinned: boolean;
  canSpeak: boolean;
  hasText: boolean;
  hasSelection?: boolean;
  onCopy: () => void;
  onCopyMarkdown: () => void;
  onQuote: () => void;
  onFork: () => void;
  onRegenerate: () => void;
  onSpeak: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
}): CodeToolbarMenuItem[] {
  const items: CodeToolbarMenuItem[] = [
    { key: "copy", label: hasSelection ? "Copy Selection" : "Copy Message", disabled: !hasText, onSelect: onCopy },
    { key: "copy-markdown", label: "Copy as Markdown", disabled: !hasText, onSelect: onCopyMarkdown },
    { key: "quote", label: hasSelection ? "Quote Selection in Reply" : "Quote in Reply", disabled: !hasText, onSelect: onQuote },
    { key: "fork", label: "Fork from Here", separatorBefore: true, disabled: streaming, onSelect: onFork },
  ];
  if (isAssistant) items.push({ key: "regenerate", label: "Regenerate Response", disabled: streaming, onSelect: onRegenerate });
  if (isUser) items.push({ key: "resend", label: "Resend Message", disabled: streaming, onSelect: onRegenerate });
  if (canSpeak) items.push({ key: "speak", label: hasSelection ? "Read Selection Aloud" : "Read Aloud", disabled: !hasText, onSelect: onSpeak });
  items.push(
    { key: "pin", label: pinned ? "Unpin from Compaction" : "Pin for Compaction", separatorBefore: true, onSelect: onTogglePin },
    { key: "delete", label: "Delete Message", danger: true, separatorBefore: true, onSelect: onDelete },
  );
  return items;
}

export type ThreadForkExport = { disabled: boolean; onFork: () => void; onExport: () => void };

export function threadActionMenuItems({ daemonThreadId, tintItem, onRename, markUnread = null, forkExport = null, onRefreshAntigravity = null }: {
  daemonThreadId: string | null;
  tintItem: CodeToolbarMenuItem;
  onRename: () => void;
  markUnread?: { disabled: boolean; onSelect: () => void } | null;
  forkExport?: ThreadForkExport | null;
  onRefreshAntigravity?: (() => void) | null;
}): CodeToolbarMenuItem[] {
  const items: CodeToolbarMenuItem[] = [];
  if (markUnread) items.push({ key: "mark-unread", label: "Mark as Unread", disabled: markUnread.disabled, onSelect: markUnread.onSelect });
  items.push({ key: "rename", label: "Rename", onSelect: onRename }, tintItem);
  if (forkExport) {
    items.push(
      { key: "fork", label: "Fork Thread", disabled: forkExport.disabled, onSelect: forkExport.onFork },
      { key: "export", label: "Export Thread", disabled: forkExport.disabled, onSelect: forkExport.onExport },
    );
  }
  items.push(
    ...antigravityRefreshMenuItems(onRefreshAntigravity),
    { key: "copy-id", label: "Copy Thread ID", separatorBefore: true, disabled: !daemonThreadId, onSelect: () => { if (daemonThreadId) void navigator.clipboard?.writeText(daemonThreadId); } },
  );
  items[0] = { ...items[0], separatorBefore: true };
  return items;
}

export const WHOLE_THREAD = "";

export function activeThreadForkExport(runtime: () => { messages: Array<{ id: string }>; forkThread: (messageId: string) => Promise<void>; exportThread: (messageId: string) => Promise<void> }, daemonThreadId: string | null, hasMessages: boolean): ThreadForkExport {
  return {
    disabled: !daemonThreadId || !hasMessages,
    onFork: () => void runtime().forkThread(WHOLE_THREAD),
    onExport: () => void runtime().exportThread(WHOLE_THREAD),
  };
}

export function deleteThreadMenuItem(onDelete: () => void): CodeToolbarMenuItem {
  return { key: "delete", label: "Delete Thread…", danger: true, separatorBefore: true, onSelect: onDelete };
}

export function threadHeaderMenuItems({ daemonThreadId, hasMessages, inSplit, canSplit, tintItem, onRename, onFork, onExport, onRefreshAntigravity = null, onPanel, onToggleContext, onSplit, onClosePane, onDelete }: {
  daemonThreadId: string | null;
  hasMessages: boolean;
  tintItem: CodeToolbarMenuItem;
  inSplit: boolean;
  canSplit: boolean;
  onRename: () => void;
  onFork: () => void;
  onExport: () => void;
  onRefreshAntigravity?: (() => void) | null;
  onPanel: (panel: ThreadPanelId) => void;
  onToggleContext: () => void;
  onSplit: (direction: "right" | "down") => void;
  onClosePane: () => void;
  onDelete: () => void;
}): CodeToolbarMenuItem[] {
  const actions = threadActionMenuItems({
    daemonThreadId,
    tintItem,
    onRename,
    forkExport: { disabled: !daemonThreadId || !hasMessages, onFork, onExport },
    onRefreshAntigravity,
  });
  return [
    { ...actions[0], separatorBefore: false },
    ...actions.slice(1),
    {
      key: "panels",
      label: "Panels",
      separatorBefore: true,
      children: [
        { key: "participants", label: "Participants", onSelect: () => onPanel("participants") },
        { key: "handoff", label: "Handoff", onSelect: () => onPanel("handoff") },
        { key: "gateway", label: "Gateway", onSelect: () => onPanel("gateway") },
        { key: "operations", label: "Operations", onSelect: () => onPanel("operations") },
        { key: "context", label: "Context Panel", separatorBefore: true, onSelect: onToggleContext },
      ],
    },
    {
      key: "split",
      label: "Split View",
      children: [
        { key: "split-right", label: "Split Right", disabled: !canSplit, onSelect: () => onSplit("right") },
        { key: "split-down", label: "Split Down", disabled: !canSplit, onSelect: () => onSplit("down") },
        { key: "close-pane", label: "Close Pane", separatorBefore: true, disabled: !inSplit, onSelect: onClosePane },
      ],
    },
    deleteThreadMenuItem(onDelete),
  ];
}

export function groupLockMenuItem(locked: boolean, onToggle: () => void): CodeToolbarMenuItem {
  return { key: "group-lock", label: locked ? "Unlock Group" : "Lock Group", separatorBefore: true, onSelect: onToggle };
}

export function tabStripMenuItems({ canReopen, canSplit, inSplit, locked = false, layouts = [], onNew, onReopen, onSplit, onCloseSplit, onEqualize, onLayout, onToggleLock }: {
  canReopen: boolean;
  canSplit: boolean;
  inSplit: boolean;
  locked?: boolean;
  layouts?: Array<{ layout: ThreadSplitLayout; label: string }>;
  onNew: () => void;
  onReopen: () => void;
  onSplit: (direction: "right" | "down") => void;
  onCloseSplit: () => void;
  onEqualize?: () => void;
  onLayout?: (layout: ThreadSplitLayout) => void;
  onToggleLock?: () => void;
}): CodeToolbarMenuItem[] {
  const items: CodeToolbarMenuItem[] = [
    { key: "new-thread", label: "New Thread", onSelect: onNew },
    { key: "reopen", label: "Reopen Closed Thread", disabled: !canReopen, onSelect: onReopen },
    { key: "split-right", label: "New Thread on Right", separatorBefore: true, disabled: !canSplit, onSelect: () => onSplit("right") },
    { key: "split-down", label: "New Thread Below", disabled: !canSplit, onSelect: () => onSplit("down") },
  ];
  if (inSplit) {
    if (layouts.length > 0 && onLayout) items.push({ key: "split-layout", label: "Arrange Panes", separatorBefore: true, children: layouts.map((option) => ({ key: `layout-${option.layout}`, label: option.label, onSelect: () => onLayout(option.layout) })) });
    if (onEqualize) items.push({ key: "split-equalize", label: "Make All Equal Size", separatorBefore: !(layouts.length > 0 && onLayout), onSelect: onEqualize });
    if (onToggleLock) items.push(groupLockMenuItem(locked, onToggleLock));
    items.push({ key: "close-split", label: "Close Split View", separatorBefore: true, onSelect: onCloseSplit });
  }
  return items;
}
