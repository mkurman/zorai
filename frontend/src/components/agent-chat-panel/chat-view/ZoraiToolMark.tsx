import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ZORAI_MARK_LETTERS } from "./zoraiMark3d";
import { loadToolMarkSprite, type ToolMarkSprite } from "./toolMarkSprite";
import "./zoraiToolMark.css";

export { ZORAI_MARK_LETTERS };

export const TOOL_MARK_ENTER_DELAY_MS = 70;
export const TOOL_MARK_LEAVE_DELAY_MS = 180;
export const TOOL_MARK_FADE_MS = 240;
export const TOOL_MARK_LEAVE_MS = TOOL_MARK_LEAVE_DELAY_MS + TOOL_MARK_FADE_MS;

export type ToolMarkPresence = {
  present: boolean;
  shown: boolean;
  showAfterMs: number | null;
  hideAfterMs: number | null;
};

export function toolMarkPresence(active: boolean, wasPresent: boolean, reduceMotion: boolean): ToolMarkPresence {
  if (!active && !wasPresent) {
    return { present: false, shown: false, showAfterMs: null, hideAfterMs: null };
  }
  if (reduceMotion) {
    return { present: active, shown: active, showAfterMs: null, hideAfterMs: null };
  }
  if (active) {
    return { present: true, shown: false, showAfterMs: TOOL_MARK_ENTER_DELAY_MS, hideAfterMs: null };
  }
  return { present: true, shown: false, showAfterMs: null, hideAfterMs: TOOL_MARK_LEAVE_MS };
}

export function ZoraiToolMark({ active }: { active: boolean }) {
  const presentRef = useRef(active);
  const [present, setPresent] = useState(active);
  const [shown, setShown] = useState(false);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [sprite, setSprite] = useState<ToolMarkSprite | null>(null);

  useEffect(() => {
    const next = toolMarkPresence(active, presentRef.current, prefersReducedMotion());
    presentRef.current = next.present;
    setPresent(next.present);
    if (next.showAfterMs == null) setShown(next.shown);
    const timer = next.showAfterMs != null
      ? window.setTimeout(() => setShown(true), next.showAfterMs)
      : next.hideAfterMs != null
        ? window.setTimeout(() => {
          presentRef.current = false;
          setPresent(false);
          setShown(false);
        }, next.hideAfterMs)
        : 0;
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [active]);

  useEffect(() => {
    const host = hostRef.current;
    if (!present || !host || typeof window === "undefined") return;
    let cancelled = false;
    const px = Math.max(1, Math.round(host.offsetWidth * (window.devicePixelRatio || 1)));
    void loadToolMarkSprite(host, px, !prefersReducedMotion()).then((next) => {
      if (!cancelled) setSprite(next);
    });
    return () => {
      cancelled = true;
    };
  }, [present]);

  if (!present) return null;

  const className = shown
    ? "acp-tool-mark acp-tool-mark--shown"
    : active
      ? "acp-tool-mark"
      : "acp-tool-mark acp-tool-mark--leave";

  const stripStyle: CSSProperties | undefined = sprite
    ? {
      width: `${sprite.frames * 100}%`,
      backgroundImage: `url("${sprite.url}")`,
      animationDuration: `${sprite.durationMs}ms`,
      animationTimingFunction: `steps(${sprite.frames})`,
      animationName: sprite.frames > 1 ? undefined : "none",
    }
    : undefined;

  return (
    <span ref={hostRef} className={className} data-letter={ZORAI_MARK_LETTERS[0]} aria-hidden="true">
      {stripStyle ? <span className="acp-tool-mark__strip" style={stripStyle} /> : null}
    </span>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
