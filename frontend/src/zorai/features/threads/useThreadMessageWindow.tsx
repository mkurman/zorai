import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ThreadDisplayItem } from "./threadTurnActivity";
import { useToolRevealStore } from "@/components/agent-chat-panel/chat-view/toolRevealStore";
import { setFollowThreadHistoryBottom } from "@/components/agent-chat-panel/runtime/threadHistoryScroll";
import {
  adjacentThreadUserMessage,
  resolveThreadMessageWindow,
  stackedThreadMessageHeight,
  threadMessageItemKey,
  threadOverviewRows,
  THREAD_MESSAGE_ESTIMATED_HEIGHT_PX,
  THREAD_MESSAGE_ROW_GAP_PX,
  type ThreadMessageWindow,
} from "./threadMessageWindow";

type RevealHandler = (messageId: string) => void;

let revealHandler: RevealHandler | null = null;

export function revealThreadMessage(messageId: string): void {
  revealHandler?.(messageId);
}

export function useThreadMessageWindow(options: {
  scrollerRef: RefObject<HTMLElement | null>;
  items: ThreadDisplayItem[];
  followBottom: boolean;
  threadId: string | null;
  onReleaseFollow?: () => void;
}): ThreadMessageWindow & {
  reportHeight: (key: string, height: number) => void;
  reveal: (messageId: string) => void;
  userJump: { previous: boolean; next: boolean };
  jumpToUserMessage: (direction: "previous" | "next") => void;
  overview: ThreadOverview;
  scrollToOverviewTop: (top: number) => void;
} {
  const { scrollerRef, items, followBottom, threadId, onReleaseFollow } = options;
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const heightsRef = useRef(heights);
  heightsRef.current = heights;
  const followBottomRef = useRef(followBottom);
  followBottomRef.current = followBottom;
  const onReleaseFollowRef = useRef(onReleaseFollow);
  onReleaseFollowRef.current = onReleaseFollow;
  const layoutRef = useRef<{ threadId: string | null; keys: string[]; scrollHeight: number; scrollTop: number } | null>(null);

  const itemKeys = useMemo(() => items.map(threadMessageItemKey), [items]);
  const itemKeysRef = useRef(itemKeys);
  itemKeysRef.current = itemKeys;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const heightList = useMemo(
    () => itemKeys.map((key) => heights[key]),
    [heights, itemKeys],
  );
  const userIndexes = useMemo(
    () => items.flatMap((item, index) => (item.type === "message" && item.message.role === "user" ? [index] : [])),
    [items],
  );
  const userIndexesRef = useRef(userIndexes);
  userIndexesRef.current = userIndexes;
  const userJumpPosition = scrollTop + USER_JUMP_MARGIN_PX - (scrollerRef.current ? scrollerPaddingTop(scrollerRef.current) : 0);
  const userJump = {
    previous: adjacentThreadUserMessage({ heights: heightList, userIndexes, position: userJumpPosition, direction: "previous" }) !== null,
    next: adjacentThreadUserMessage({ heights: heightList, userIndexes, position: userJumpPosition, direction: "next" }) !== null,
  };
  const overviewLayout = useMemo(() => threadOverviewRows(heightList), [heightList]);
  const overviewRows = useMemo(
    () => overviewLayout.rows.map((row, index) => ({
      ...row,
      kind: threadOverviewKind(items[index]),
      text: items[index]?.type === "message" ? items[index].message.content : "",
    })),
    [items, overviewLayout],
  );
  const overview: ThreadOverview = {
    rows: overviewRows,
    total: overviewLayout.total,
    scrollTop: scrollTop - (scrollerRef.current ? scrollerPaddingTop(scrollerRef.current) : 0),
    viewport,
    contentWidth,
  };
  const messageWindow = resolveThreadMessageWindow({
    count: itemKeys.length,
    heights: heightList,
    scrollTop,
    viewport,
    anchor: followBottom ? "bottom" : "scroll",
  });

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const nextTop = scroller.scrollTop;
      const nextViewport = scroller.clientHeight;
      setScrollTop((current) => (Math.abs(current - nextTop) < 1 ? current : nextTop));
      setViewport((current) => (current === nextViewport ? current : nextViewport));
      const nextWidth = scrollerContentWidth(scroller);
      setContentWidth((current) => (Math.abs(current - nextWidth) < 1 ? current : nextWidth));
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(read);
    };
    const observer = new ResizeObserver(read);
    observer.observe(scroller);
    read();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [scrollerRef, threadId]);

  useEffect(() => {
    const live = new Set(itemKeys);
    setHeights((current) => {
      let changed = false;
      const next: Record<string, number> = {};
      for (const [key, value] of Object.entries(current)) {
        if (!live.has(key)) {
          changed = true;
          continue;
        }
        next[key] = value;
      }
      return changed ? next : current;
    });
  }, [itemKeys]);

  const reportHeight = useCallback((key: string, height: number) => {
    if (!(height > 0)) return;
    const previous = heightsRef.current[key];
    const scroller = scrollerRef.current;
    if (scroller && followBottomRef.current && (previous == null || Math.abs(previous - height) >= 1)) {
      scroller.scrollTop = scroller.scrollHeight;
      setScrollTop(scroller.scrollTop);
    }
    setHeights((current) => {
      if (current[key] != null && Math.abs(current[key] - height) < 1) return current;
      return { ...current, [key]: height };
    });
  }, [scrollerRef]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const keys = itemKeysRef.current;
    if (!scroller) return;
    const previous = layoutRef.current;
    const sameThread = previous?.threadId === threadId;
    if (
      sameThread
      && previous
      && !followBottomRef.current
      && keys.length > previous.keys.length
      && keys.indexOf(previous.keys[0] ?? "") > 0
    ) {
      const delta = scroller.scrollHeight - previous.scrollHeight;
      if (delta > 0) scroller.scrollTop = previous.scrollTop + delta;
    }
    if (followBottomRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    layoutRef.current = {
      threadId,
      keys,
      scrollHeight: scroller.scrollHeight,
      scrollTop: scroller.scrollTop,
    };
  }, [followBottom, itemKeys, threadId, messageWindow.bottomSpacer, messageWindow.end, messageWindow.start, messageWindow.topSpacer, scrollerRef]);

  const revealRef = useRef<RevealHandler>(() => undefined);
  const reveal = useCallback((messageId: string) => revealRef.current(messageId), []);

  useEffect(() => {
    revealRef.current = (messageId: string) => {
      const scroller = scrollerRef.current;
      const keys = itemKeysRef.current;
      const directIndex = keys.indexOf(`message:${messageId}`);
      const toolIndex = directIndex >= 0 ? -1 : itemsRef.current.findIndex((item) => {
        if (item.type === "tool") return item.group.key === messageId;
        if (item.type === "toolList") return item.groups.some((group) => group.key === messageId);
        return item.type === "turnActivity"
          && item.entries.some((entry) => entry.kind === "tools" && entry.groups.some((group) => group.key === messageId));
      });
      const index = directIndex >= 0
        ? directIndex
        : toolIndex >= 0
          ? toolIndex
          : itemsRef.current.findIndex((item) => item.type === "turnActivity" && item.messageIds.includes(messageId));
      if (!scroller || index < 0) return;
      if (toolIndex >= 0) useToolRevealStore.getState().reveal(messageId);
      setFollowThreadHistoryBottom(false);
      onReleaseFollowRef.current?.();
      const top = stackedThreadMessageHeight(
        keys.map((key) => heightsRef.current[key]),
        0,
        index,
        THREAD_MESSAGE_ROW_GAP_PX,
        THREAD_MESSAGE_ESTIMATED_HEIGHT_PX,
      );
      scroller.scrollTop = Math.max(0, top - Math.min(80, scroller.clientHeight * 0.25));
      setScrollTop(scroller.scrollTop);
      window.requestAnimationFrame(() => {
        document.getElementById(`zorai-message-${messageId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    };
    revealHandler = revealRef.current;
    return () => {
      if (revealHandler === revealRef.current) revealHandler = null;
    };
  }, [scrollerRef]);

  const jumpToUserMessage = useCallback((direction: "previous" | "next") => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const keys = itemKeysRef.current;
    const padding = scrollerPaddingTop(scroller);
    const target = adjacentThreadUserMessage({
      heights: keys.map((key) => heightsRef.current[key]),
      userIndexes: userIndexesRef.current,
      position: scroller.scrollTop + USER_JUMP_MARGIN_PX - padding,
      direction,
    });
    if (!target) return;
    setFollowThreadHistoryBottom(false);
    onReleaseFollowRef.current?.();
    scroller.scrollTop = Math.max(0, padding + target.top - USER_JUMP_MARGIN_PX);
    setScrollTop(scroller.scrollTop);
    const item = itemsRef.current[target.index];
    if (item?.type !== "message") return;
    window.requestAnimationFrame(() => {
      const node = document.getElementById(`zorai-message-${item.message.id}`);
      if (!node || !scroller.contains(node)) return;
      const offset = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - USER_JUMP_MARGIN_PX;
      setScrollTop(scroller.scrollTop);
    });
  }, [scrollerRef]);

  const scrollToOverviewTop = useCallback((top: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setFollowThreadHistoryBottom(false);
    onReleaseFollowRef.current?.();
    scroller.scrollTop = Math.max(0, scrollerPaddingTop(scroller) + top);
    setScrollTop(scroller.scrollTop);
  }, [scrollerRef]);

  return { ...messageWindow, reportHeight, reveal, userJump, jumpToUserMessage, overview, scrollToOverviewTop };
}

export type ThreadOverviewKind = "user" | "assistant" | "activity";

export type ThreadOverview = {
  rows: { top: number; height: number; kind: ThreadOverviewKind; text: string }[];
  total: number;
  scrollTop: number;
  viewport: number;
  contentWidth: number;
};

function threadOverviewKind(item: ThreadDisplayItem | undefined): ThreadOverviewKind {
  if (item?.type !== "message") return "activity";
  return item.message.role === "user" ? "user" : "assistant";
}

const USER_JUMP_MARGIN_PX = 16;

function scrollerContentWidth(scroller: HTMLElement): number {
  const style = window.getComputedStyle(scroller);
  return scroller.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
}

function scrollerPaddingTop(scroller: HTMLElement): number {
  return Number.parseFloat(window.getComputedStyle(scroller).paddingTop) || 0;
}

export function ThreadMessageMeasure({
  itemKey,
  onHeight,
  children,
}: {
  itemKey: string;
  onHeight: (key: string, height: number) => void;
  children: ReactNode;
}) {
  const nodeRef = useRef<HTMLDivElement>(null);
  const onHeightRef = useRef(onHeight);
  onHeightRef.current = onHeight;

  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const report = () => onHeightRef.current(itemKey, node.offsetHeight);
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => observer.disconnect();
  }, [itemKey]);

  return (
    <div ref={nodeRef} className="zorai-thread-message-measure">
      {children}
    </div>
  );
}
