import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { ThreadOverview } from "./useThreadMessageWindow";
import { threadOverviewTextLines, type ThreadOverviewLine } from "./threadOverviewText";

const OVERVIEW_MAP_KEY = "zorai.threadOverviewMaps";

function readOpenOverviewMaps(): string[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(OVERVIEW_MAP_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function useThreadOverviewMapToggle(threadId: string | null): [boolean, () => void] {
  const [openIds, setOpenIds] = useState(readOpenOverviewMaps);
  const toggle = useCallback(() => {
    if (!threadId) return;
    const current = readOpenOverviewMaps();
    const next = current.includes(threadId) ? current.filter((id) => id !== threadId) : [...current, threadId];
    setOpenIds(next);
    try {
      window.localStorage.setItem(OVERVIEW_MAP_KEY, JSON.stringify(next));
    } catch {
      return;
    }
  }, [threadId]);
  return [Boolean(threadId && openIds.includes(threadId)), toggle];
}

export function ThreadOverviewMapToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={open ? "is-active" : undefined}
      aria-label={open ? "Hide thread overview map" : "Show thread overview map"}
      aria-pressed={open}
      title={open ? "Hide overview map" : "Show overview map"}
      onClick={onToggle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="6" y="3" width="12" height="18" rx="2" />
        <path d="M9 7h6M9 11h4M9 15h6" />
      </svg>
    </button>
  );
}

export function ThreadOverviewMap({
  overview,
  onScrollTo,
}: {
  overview: ThreadOverview;
  onScrollTo: (top: number) => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ startY: number; startTop: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const hasRows = overview.rows.length > 0;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || typeof ResizeObserver === "undefined") return;
    const read = () => setSize((current) => (
      current.width === map.clientWidth && current.height === map.clientHeight
        ? current
        : { width: map.clientWidth, height: map.clientHeight }
    ));
    const observer = new ResizeObserver(read);
    observer.observe(map);
    read();
    return () => observer.disconnect();
  }, [hasRows]);

  const contentWidth = overview.contentWidth > 0 ? overview.contentWidth : 720;
  const charsPerLine = Math.max(20, Math.floor(contentWidth / CHAR_WIDTH_PX));
  const userCharsPerLine = Math.max(12, Math.floor(charsPerLine * USER_BUBBLE_WIDTH));
  const lines = useMemo(
    () => overview.rows.map((row) => (
      row.kind === "activity" ? [] : threadOverviewTextLines(row.text, row.kind === "user" ? userCharsPerLine : charsPerLine)
    )),
    [charsPerLine, overview.rows, userCharsPerLine],
  );

  const geometry = mapGeometry(overview, size, contentWidth);

  useEffect(() => {
    const canvas = canvasRef.current;
    const map = mapRef.current;
    if (!canvas || !map || size.width <= 0 || size.height <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, size.width, size.height);
    drawOverview(context, {
      overview,
      lines,
      size,
      geometry,
      colors: readColors(map),
      charWidth: CHAR_WIDTH_PX * geometry.scale,
      userCharsPerLine,
    });
  });

  const scrollTopForPointer = (clientY: number) => {
    const map = mapRef.current;
    if (!map || geometry.scale <= 0) return null;
    const y = clientY - map.getBoundingClientRect().top;
    return (y + geometry.offset) / geometry.scale - overview.viewport / 2;
  };

  if (!hasRows) return null;

  return (
    <div
      ref={mapRef}
      className="zorai-thread-overview-map"
      role="scrollbar"
      aria-label="Thread overview map"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(geometry.total)}
      aria-valuenow={Math.round(Math.max(0, overview.scrollTop))}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
        const onSlider = y >= geometry.sliderTop && y <= geometry.sliderTop + geometry.sliderHeight;
        let startTop = Math.max(0, overview.scrollTop);
        if (!onSlider) {
          const target = scrollTopForPointer(event.clientY);
          if (target == null) return;
          startTop = Math.max(0, Math.min(geometry.maxScroll, target));
          onScrollTo(startTop);
        }
        dragRef.current = { startY: event.clientY, startTop };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag) return;
        onScrollTo(drag.startTop + (event.clientY - drag.startY) * geometry.dragRatio);
      }}
      onPointerUp={() => {
        dragRef.current = null;
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onWheel={(event) => {
        onScrollTo(Math.max(0, overview.scrollTop) + event.deltaY);
      }}
    >
      <canvas ref={canvasRef} style={{ width: size.width, height: size.height }} aria-hidden="true" />
    </div>
  );
}

const CHAR_WIDTH_PX = 7.5;
const USER_BUBBLE_WIDTH = 0.62;

type MapGeometry = {
  total: number;
  scale: number;
  offset: number;
  maxScroll: number;
  sliderTop: number;
  sliderHeight: number;
  dragRatio: number;
};

function mapGeometry(overview: ThreadOverview, size: { width: number; height: number }, contentWidth: number): MapGeometry {
  const total = Math.max(overview.total, overview.viewport, 1);
  const scale = size.width > 0 ? size.width / contentWidth : 0;
  const mapContent = total * scale;
  const maxScroll = Math.max(0, total - overview.viewport);
  const progress = maxScroll > 0 ? Math.min(1, Math.max(0, overview.scrollTop / maxScroll)) : 0;
  const overflow = Math.max(0, mapContent - size.height);
  const offset = progress * overflow;
  const sliderHeight = Math.max(6, overview.viewport * scale);
  const sliderTop = Math.max(0, overview.scrollTop) * scale - offset;
  const travel = overflow > 0 ? size.height - sliderHeight : mapContent - sliderHeight;
  const dragRatio = travel > 0 ? maxScroll / travel : 1 / Math.max(scale, 0.01);
  return { total, scale, offset, maxScroll, sliderTop, sliderHeight, dragRatio };
}

type OverviewColors = { text: string; accent: string; muted: string };

function readColors(node: HTMLElement): OverviewColors {
  const style = window.getComputedStyle(node);
  return {
    text: style.getPropertyValue("--zorai-text").trim() || "#ddd",
    accent: style.getPropertyValue("--zorai-accent").trim() || "#e0a030",
    muted: style.getPropertyValue("--zorai-muted").trim() || "#888",
  };
}

function drawOverview(
  context: CanvasRenderingContext2D,
  params: {
    overview: ThreadOverview;
    lines: ThreadOverviewLine[][];
    size: { width: number; height: number };
    geometry: MapGeometry;
    colors: OverviewColors;
    charWidth: number;
    userCharsPerLine: number;
  },
) {
  const { overview, lines, size, geometry, colors, charWidth, userCharsPerLine } = params;
  const { scale, offset } = geometry;
  overview.rows.forEach((row, index) => {
    const top = row.top * scale - offset;
    const height = row.height * scale;
    if (top + height < 0 || top > size.height) return;
    if (row.kind === "activity") {
      context.globalAlpha = 0.45;
      context.fillStyle = colors.muted;
      context.fillRect(1, top, 2, Math.max(1, height - 1));
      context.fillRect(5, top + Math.min(height / 2, 2), Math.min(size.width * 0.35, 18), Math.max(1, Math.min(height - 1, 1.5)));
      return;
    }
    const rowLines = lines[index] ?? [];
    const isUser = row.kind === "user";
    const left = isUser ? size.width - userCharsPerLine * charWidth - 3 : 1;
    if (isUser) {
      context.globalAlpha = 0.16;
      context.fillStyle = colors.accent;
      context.fillRect(left - 2, top, size.width - left + 1, Math.max(2, height - 1));
    }
    const lineHeight = rowLines.length > 0 ? height / rowLines.length : height;
    const barHeight = Math.max(0.8, Math.min(lineHeight * 0.62, 2.4));
    rowLines.forEach((line, lineIndex) => {
      const y = top + lineIndex * lineHeight + (lineHeight - barHeight) / 2;
      if (y > size.height || y + barHeight < 0) return;
      if (line.style === "code") {
        context.globalAlpha = 0.12;
        context.fillStyle = colors.muted;
        context.fillRect(left, top + lineIndex * lineHeight, size.width - left - 2, lineHeight);
      }
      context.globalAlpha = lineAlpha(line.style, isUser);
      context.fillStyle = isUser ? colors.accent : line.style === "heading" ? colors.accent : line.style === "code" ? colors.muted : colors.text;
      for (const [start, length] of line.words) {
        const x = left + (line.indent + start) * charWidth;
        context.fillRect(x, y, Math.max(0.6, length * charWidth), barHeight);
      }
    });
  });
  context.globalAlpha = 0.12;
  context.fillStyle = colors.text;
  context.fillRect(0, geometry.sliderTop, size.width, geometry.sliderHeight);
  context.globalAlpha = 0.55;
  context.strokeStyle = colors.text;
  context.lineWidth = 1;
  context.strokeRect(0.5, geometry.sliderTop + 0.5, size.width - 1, Math.max(1, geometry.sliderHeight - 1));
  context.globalAlpha = 1;
}

function lineAlpha(style: ThreadOverviewLine["style"], isUser: boolean): number {
  if (isUser) return 0.85;
  if (style === "heading" || style === "strong") return 0.95;
  if (style === "code") return 0.75;
  if (style === "quote") return 0.45;
  return 0.6;
}
