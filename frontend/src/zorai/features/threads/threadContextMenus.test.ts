import { describe, expect, it, vi } from "vitest";
import { activeThreadForkExport, messageMenuItems, quoteForComposer, tabStripMenuItems, threadActionMenuItems, threadHeaderMenuItems, wantsNativeContextMenu, WHOLE_THREAD } from "./threadContextMenus";
import { threadRowMenuItems } from "./ThreadsRail";

const noop = () => {};
const messageMenu = (overrides: Partial<Parameters<typeof messageMenuItems>[0]> = {}) => messageMenuItems({
  isAssistant: true,
  streaming: false,
  pinned: false,
  canSpeak: true,
  hasText: true,
  onCopy: noop,
  onCopyMarkdown: noop,
  onQuote: noop,
  onFork: noop,
  onRegenerate: noop,
  onSpeak: noop,
  onTogglePin: noop,
  onDelete: noop,
  ...overrides,
});

describe("message right-click menu", () => {
  it("only offers regenerate and read aloud on assistant replies", () => {
    expect(messageMenu().map((item) => item.key)).toEqual(["copy", "copy-markdown", "quote", "fork", "regenerate", "speak", "pin", "delete"]);
    expect(messageMenu({ isAssistant: false, canSpeak: false }).map((item) => item.key)).not.toContain("regenerate");
  });

  it("lets the user resend their own message, but not while a reply is still streaming", () => {
    const onRegenerate = vi.fn();
    const resend = messageMenu({ isAssistant: false, isUser: true, onRegenerate }).find((item) => item.key === "resend");
    resend?.onSelect?.();
    expect(onRegenerate).toHaveBeenCalledOnce();
    expect(messageMenu({ isAssistant: false, isUser: true, streaming: true }).find((item) => item.key === "resend")?.disabled).toBe(true);
    expect(messageMenu().map((item) => item.key)).not.toContain("resend");
  });

  it("does not fork or regenerate from a reply that is still streaming", () => {
    const items = messageMenu({ streaming: true });
    expect(items.find((item) => item.key === "fork")?.disabled).toBe(true);
    expect(items.find((item) => item.key === "regenerate")?.disabled).toBe(true);
  });

  it("offers unpin instead of pin once a message is pinned, and keeps delete last", () => {
    const items = messageMenu({ pinned: true });
    expect(items.find((item) => item.key === "pin")?.label).toBe("Unpin from Compaction");
    expect(items[items.length - 1]).toMatchObject({ key: "delete", danger: true });
  });
});

describe("message menu with selected text", () => {
  it("acts on the selection instead of the whole message so a highlighted passage can be copied, quoted or read aloud", () => {
    const labels = messageMenu({ hasSelection: true }).map((item) => item.label);
    expect(labels).toEqual(expect.arrayContaining(["Copy Selection", "Quote Selection in Reply", "Read Selection Aloud", "Copy as Markdown", "Fork from Here", "Delete Message"]));
    expect(messageMenu().map((item) => item.label)).toEqual(expect.arrayContaining(["Copy Message", "Quote in Reply", "Read Aloud"]));
  });
});

describe("quote in reply", () => {
  it("quotes every line and keeps what the user already typed above it", () => {
    expect(quoteForComposer("", "first\n\nsecond")).toBe("> first\n>\n> second\n\n");
    expect(quoteForComposer("my note  ", "x")).toBe("my note\n\n> x\n\n");
    expect(quoteForComposer("keep", "   ")).toBe("keep");
  });
});

describe("which right-clicks keep the normal copy/paste menu", () => {
  const element = (match: boolean) => ({ closest: vi.fn(() => (match ? {} : null)) }) as unknown as Element;

  it("leaves selected text, links and inputs to the normal menu so copy still works", () => {
    expect(wantsNativeContextMenu(element(false), "selected words")).toBe(true);
    expect(wantsNativeContextMenu(element(true), "")).toBe(true);
    expect(wantsNativeContextMenu(element(false), "  ")).toBe(false);
  });
});

describe("thread header right-click menu", () => {
  const headerMenu = (overrides: Partial<Parameters<typeof threadHeaderMenuItems>[0]> = {}) => threadHeaderMenuItems({
    daemonThreadId: "d1",
    hasMessages: true,
    inSplit: false,
    canSplit: true,
    tintItem: { key: "tint", label: "Colour", children: [] },
    onRename: noop,
    onFork: noop,
    onExport: noop,
    onPanel: noop,
    onToggleContext: noop,
    onSplit: noop,
    onClosePane: noop,
    onDelete: noop,
    ...overrides,
  });

  it("offers a manual Antigravity refresh only on threads Antigravity runs", () => {
    expect(headerMenu().map((item) => item.key)).not.toContain("refresh-antigravity");
    const refresh = vi.fn();
    const item = headerMenu({ onRefreshAntigravity: refresh }).find((entry) => entry.key === "refresh-antigravity");
    expect(item?.label).toBe("Refresh from Antigravity");
    item?.onSelect?.();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("disables fork, export and copy id until the daemon has saved the thread", () => {
    const items = headerMenu({ daemonThreadId: null });
    for (const key of ["fork", "export", "copy-id"]) expect(items.find((item) => item.key === key)?.disabled, key).toBe(true);
  });

  it("only lets you close a pane when the thread is shown in a split", () => {
    const closePane = (inSplit: boolean) => headerMenu({ inSplit }).find((item) => item.key === "split")?.children?.find((item) => item.key === "close-pane");
    expect(closePane(false)?.disabled).toBe(true);
    expect(closePane(true)?.disabled).toBe(false);
  });

  it("opens the chosen thread panel", () => {
    const onPanel = vi.fn();
    headerMenu({ onPanel }).find((item) => item.key === "panels")?.children?.find((item) => item.key === "gateway")?.onSelect?.();
    expect(onPanel).toHaveBeenCalledWith("gateway");
  });

  it("greys out splitting when there is no other thread to show beside this one", () => {
    const split = headerMenu({ canSplit: false }).find((item) => item.key === "split")?.children ?? [];
    expect(split.find((item) => item.key === "split-right")?.disabled).toBe(true);
    expect(split.find((item) => item.key === "split-down")?.disabled).toBe(true);
  });
});

describe("tab strip menu", () => {
  const base = { canReopen: false, canSplit: false, inSplit: false, onNew: vi.fn(), onReopen: vi.fn(), onSplit: vi.fn(), onCloseSplit: vi.fn() };

  it("offers thread actions instead of the generic copy menu, disabling what cannot run", () => {
    const items = tabStripMenuItems(base);
    expect(items.map((item) => item.label)).toEqual(["New Thread", "Reopen Closed Thread", "New Thread on Right", "New Thread Below"]);
    expect(items.find((item) => item.key === "reopen")?.disabled).toBe(true);
    expect(items.find((item) => item.key === "split-right")?.disabled).toBe(true);
  });

  it("adds Close Split View only while a split is showing and routes split directions", () => {
    const onSplit = vi.fn();
    const items = tabStripMenuItems({ ...base, canSplit: true, inSplit: true, onSplit });
    items.find((item) => item.key === "split-down")?.onSelect?.();
    expect(onSplit).toHaveBeenCalledWith("down");
    expect(items.at(-1)?.label).toBe("Close Split View");
  });
  it("lets an open split be re-arranged or evened out from the strip without re-picking threads", () => {
    const onLayout = vi.fn();
    const onEqualize = vi.fn();
    const items = tabStripMenuItems({ ...base, canSplit: true, inSplit: true, layouts: [{ layout: "grid", label: "Grid (2×2)" }], onLayout, onEqualize });
    items.find((item) => item.key === "split-layout")?.children?.[0].onSelect?.();
    items.find((item) => item.key === "split-equalize")?.onSelect?.();
    expect(onLayout).toHaveBeenCalledWith("grid");
    expect(onEqualize).toHaveBeenCalled();
    expect(tabStripMenuItems(base).some((item) => item.key === "split-layout" || item.key === "split-equalize")).toBe(false);
  });
});

describe("thread actions are the same wherever a thread is right-clicked", () => {
  const tintItem = { key: "tint", label: "Colour", children: [] };
  const forkExport = { disabled: false, onFork: noop, onExport: noop };
  const threadKeys = (keys: string[]) => keys.filter((key) => ["mark-unread", "rename", "tint", "fork", "export", "refresh-antigravity", "copy-id", "delete"].includes(key));

  it("offers rename, colour, fork, export, Antigravity refresh, copy id and delete on the title and the thread list alike", () => {
    const header = threadHeaderMenuItems({ daemonThreadId: "d1", hasMessages: true, inSplit: false, canSplit: true, tintItem, onRename: noop, onFork: noop, onExport: noop, onRefreshAntigravity: noop, onPanel: noop, onToggleContext: noop, onSplit: noop, onClosePane: noop, onDelete: noop });
    const row = threadRowMenuItems({ active: true, unread: false, daemonThreadId: "d1", tintItem, onOpen: noop, onOpenTab: noop, onOpenSplit: noop, onMarkUnread: noop, onStartRename: noop, forkExport, onRefreshAntigravity: noop, onDelete: noop });
    expect(threadKeys(row.map((item) => item.key)).filter((key) => key !== "mark-unread")).toEqual(threadKeys(header.map((item) => item.key)));
  });

  it("only offers fork and export where the thread's messages are loaded", () => {
    expect(threadActionMenuItems({ daemonThreadId: "d1", tintItem, onRename: noop }).map((item) => item.key)).not.toContain("fork");
    expect(threadActionMenuItems({ daemonThreadId: "d1", tintItem, onRename: noop, forkExport }).map((item) => item.key)).toEqual(expect.arrayContaining(["fork", "export"]));
  });
});

describe("activeThreadForkExport", () => {
  it("exports and forks the whole thread instead of a UI-local message id the daemon never stored", () => {
    const runtime = { messages: [{ id: "msg_448" }], forkThread: vi.fn(async () => {}), exportThread: vi.fn(async () => {}) };
    const actions = activeThreadForkExport(() => runtime, "thread_1", true);
    actions.onExport();
    actions.onFork();
    expect(runtime.exportThread).toHaveBeenCalledWith(WHOLE_THREAD);
    expect(runtime.forkThread).toHaveBeenCalledWith(WHOLE_THREAD);
    expect(runtime.exportThread).not.toHaveBeenCalledWith("msg_448");
  });

  it("stays disabled for threads the daemon does not own yet", () => {
    expect(activeThreadForkExport(() => ({ messages: [], forkThread: vi.fn(), exportThread: vi.fn() }), null, true).disabled).toBe(true);
  });
});
