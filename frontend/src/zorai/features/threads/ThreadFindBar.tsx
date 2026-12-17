import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AgentMessage } from "@/lib/agentStore";
import { buildFindPattern, clearThreadFindHighlights, findDomRanges, findThreadMatches, paintDomFindHighlights, paintThreadFindHighlights } from "./threadFind";
import { useThreadPanelStore } from "./threadSidePanel";

const REVEAL_SETTLE_MS = 260;

export function ThreadFindBar({ messages = [], scrollerRef, reveal, domRoot, label = "Find in thread", onClose }: {
  messages?: AgentMessage[];
  scrollerRef: RefObject<HTMLElement | null>;
  reveal?: (messageId: string) => void;
  domRoot?: RefObject<HTMLElement | null>;
  label?: string;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const rect = scrollerRef.current?.getBoundingClientRect();
      if (rect) setPlace({ top: Math.round(rect.top + 8), right: Math.max(8, Math.round(window.innerWidth - rect.right + 16)) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [scrollerRef]);

  useEffect(() => {
    useThreadPanelStore.getState().close();
    const unsubscribe = useThreadPanelStore.subscribe((state) => {
      if (state.open) onCloseRef.current();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || barRef.current?.contains(target) || target.closest("[data-thread-find-toggle]")) return;
      onCloseRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      unsubscribe();
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [regex, setRegex] = useState(false);
  const pattern = useMemo(() => buildFindPattern(query, regex), [query, regex]);
  const validPattern = pattern === "invalid" ? null : pattern;
  const threadMatches = useMemo(() => (domRoot ? [] : findThreadMatches(messages, validPattern)), [domRoot, messages, validPattern]);
  const [domVersion, setDomVersion] = useState(0);
  const domRanges = useMemo(
    () => (domRoot?.current ? findDomRanges(domRoot.current, validPattern) : []),
    [domRoot, validPattern, domVersion],
  );
  const matchCount = domRoot ? domRanges.length : threadMatches.length;
  const current = threadMatches.length > 0 ? threadMatches[Math.min(index, threadMatches.length - 1)] : null;

  useEffect(() => {
    const root = domRoot?.current;
    if (!root) return;
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setDomVersion((value) => value + 1), 120);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [domRoot]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => clearThreadFindHighlights();
  }, []);

  useEffect(() => {
    if (!domRoot) return;
    const range = paintDomFindHighlights(domRanges, index);
    range?.startContainer.parentElement?.scrollIntoView({ block: "center" });
  }, [domRoot, domRanges, index]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || domRoot) return;
    if (current) reveal?.(current.messageId);
    const paint = () => {
      const range = paintThreadFindHighlights(scroller, validPattern, current);
      range?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    };
    paint();
    const timer = window.setTimeout(paint, REVEAL_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [current, domRoot, validPattern, reveal, scrollerRef]);

  const step = (delta: number) => {
    if (matchCount === 0) return;
    setIndex((value) => (Math.min(value, matchCount - 1) + delta + matchCount) % matchCount);
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div ref={barRef} className="zorai-thread-find" role="search" style={place ? { top: place.top, right: place.right } : undefined}>
      <input
        ref={inputRef}
        className="zorai-thread-find__input"
        value={query}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
          if (event.key === "Escape") { event.preventDefault(); onClose(); }
        }}
      />
      <span className="zorai-thread-find__count" aria-live="polite">
        {pattern === "invalid" ? "Invalid pattern" : query.trim() ? (matchCount > 0 ? `${Math.min(index, matchCount - 1) + 1} / ${matchCount}` : "No results") : ""}
      </span>
      <button type="button" className="zorai-thread-find__button zorai-thread-find__regex" aria-label="Use regular expression" aria-pressed={regex} title={regex ? "Regular expression" : "Plain text (* and ? are wildcards)"} onClick={() => { setRegex((value) => !value); setIndex(0); inputRef.current?.focus(); }}>.*</button>
      <button type="button" className="zorai-thread-find__button" aria-label="Previous match" disabled={matchCount === 0} onClick={() => step(-1)}>‹</button>
      <button type="button" className="zorai-thread-find__button" aria-label="Next match" disabled={matchCount === 0} onClick={() => step(1)}>›</button>
      <button type="button" className="zorai-thread-find__button" aria-label="Close find" onClick={onClose}>×</button>
    </div>,
    document.body,
  );
}
