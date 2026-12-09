import { useEffect, useRef, useState } from "react";
import {
  ZORAI_MARK_LETTERS,
  createMarkTimeline,
  sampleMarkFrame,
  staticMarkFrame,
  type ProjectedArc,
  type ProjectedDot,
  type ProjectedLine,
  type ProjectedMarkFrame,
} from "./zoraiMark3d";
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

const INITIAL_FRAME = staticMarkFrame();
const FRAME_INTERVAL_MS = 50;
const VIEW_SIZE = 36;
const VIEW_PAD = 6;
const DASH = [2.2, 2.2];

type ColorResolver = (value: string) => string;

function colorResolver(host: Element): { color: ColorResolver; dispose: () => void } {
  const cache = new Map<string, string>();
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.parentElement?.appendChild(probe);
  const color: ColorResolver = (value) => {
    const known = cache.get(value);
    if (known !== undefined) return known;
    probe.style.color = "";
    probe.style.color = value;
    const resolved = probe.isConnected ? getComputedStyle(probe).color : value;
    cache.set(value, resolved);
    return resolved;
  };
  return { color, dispose: () => probe.remove() };
}

function strokeLines(ctx: CanvasRenderingContext2D, items: ProjectedLine[], color: ColorResolver) {
  for (const item of items) {
    ctx.globalAlpha = item.opacity;
    ctx.strokeStyle = color(item.color);
    ctx.lineWidth = item.width;
    ctx.setLineDash(item.dashed ? DASH : []);
    ctx.beginPath();
    ctx.moveTo(item.x1, item.y1);
    ctx.lineTo(item.x2, item.y2);
    ctx.stroke();
  }
}

function strokeArcs(ctx: CanvasRenderingContext2D, items: ProjectedArc[], color: ColorResolver) {
  for (const item of items) {
    ctx.globalAlpha = item.opacity;
    ctx.strokeStyle = color(item.color);
    ctx.lineWidth = item.width;
    ctx.setLineDash(item.dashed ? DASH : []);
    ctx.stroke(new Path2D(item.d));
  }
}

function fillDots(ctx: CanvasRenderingContext2D, items: ProjectedDot[], color: ColorResolver) {
  ctx.setLineDash([]);
  for (const item of items) {
    ctx.globalAlpha = item.opacity;
    ctx.fillStyle = color(item.color);
    ctx.beginPath();
    ctx.arc(item.cx, item.cy, item.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawFrame(canvas: HTMLCanvasElement, frame: ProjectedMarkFrame, color: ColorResolver) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (canvas.getAttribute("data-letter") !== frame.letter) canvas.setAttribute("data-letter", frame.letter);
  const scale = canvas.width / (VIEW_SIZE + VIEW_PAD * 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, VIEW_PAD * scale, VIEW_PAD * scale);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  for (const facet of frame.facets) {
    const coords = facet.points.split(/[ ,]/).map(Number);
    if (coords.length < 4) continue;
    ctx.beginPath();
    ctx.moveTo(coords[0], coords[1]);
    for (let i = 2; i + 1 < coords.length; i += 2) ctx.lineTo(coords[i], coords[i + 1]);
    ctx.closePath();
    ctx.globalAlpha = facet.fillOpacity;
    ctx.fillStyle = color(facet.fill);
    ctx.fill();
    ctx.globalAlpha = facet.strokeOpacity;
    ctx.strokeStyle = color(facet.stroke);
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }
  strokeArcs(ctx, frame.backArcs, color);
  strokeLines(ctx, frame.backLines, color);
  fillDots(ctx, frame.backDots, color);
  strokeLines(ctx, frame.frontLines, color);
  strokeArcs(ctx, frame.frontArcs, color);
  fillDots(ctx, frame.frontDots, color);
  ctx.globalAlpha = 1;
}

function sizeCanvas(canvas: HTMLCanvasElement) {
  const px = Math.max(1, Math.round(canvas.offsetWidth * (window.devicePixelRatio || 1)));
  if (canvas.width !== px) canvas.width = px;
  if (canvas.height !== px) canvas.height = px;
}

export function ZoraiToolMark({ active }: { active: boolean }) {
  const presentRef = useRef(active);
  const [present, setPresent] = useState(active);
  const [shown, setShown] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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
    const canvas = canvasRef.current;
    if (!present || !canvas || typeof window === "undefined") return;
    sizeCanvas(canvas);
    const { color, dispose } = colorResolver(canvas);

    if (prefersReducedMotion()) {
      drawFrame(canvas, INITIAL_FRAME, color);
      dispose();
      return;
    }

    const seed = Math.floor(Math.random() * 0xffffffff) ^ Math.floor(performance.now() * 1000);
    const timeline = createMarkTimeline(seed);
    let rafId = 0;
    const startedAt = performance.now();
    let lastFrameAt = -Infinity;

    const tick = (now: number) => {
      if (now - lastFrameAt >= FRAME_INTERVAL_MS) {
        lastFrameAt = now;
        drawFrame(canvas, sampleMarkFrame(timeline, now - startedAt), color);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    const start = () => {
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };
    const stop = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = 0;
    };
    drawFrame(canvas, INITIAL_FRAME, color);
    if (typeof IntersectionObserver === "undefined") {
      start();
      return () => {
        stop();
        dispose();
      };
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) start();
      else stop();
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      stop();
      dispose();
    };
  }, [present]);

  if (!present) return null;

  const className = shown
    ? "acp-tool-mark acp-tool-mark--shown"
    : active
      ? "acp-tool-mark"
      : "acp-tool-mark acp-tool-mark--leave";

  return <canvas ref={canvasRef} className={className} data-letter={INITIAL_FRAME.letter} aria-hidden="true" />;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
