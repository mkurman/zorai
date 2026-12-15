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

export const TOOL_MARK_FRAME_MS = 66;
const SPRITE_SEED = 0x5a04a1;
const BLEND_FRAMES = 6;
const MAX_STRIP_PX = 16000;
const VIEW_SIZE = 36;
const VIEW_PAD = 6;
const DASH = [2.2, 2.2];
const GLOW_PX = 2.5;

export type ToolMarkSprite = {
  url: string;
  frames: number;
  durationMs: number;
};

type ColorResolver = (value: string) => string;

const cache = new Map<string, Promise<ToolMarkSprite | null>>();

function colorResolver(host: Element): { color: ColorResolver; dispose: () => void } {
  const resolved = new Map<string, string>();
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  const color: ColorResolver = (value) => {
    const known = resolved.get(value);
    if (known !== undefined) return known;
    probe.style.color = "";
    probe.style.color = value;
    const next = probe.isConnected ? getComputedStyle(probe).color : value;
    resolved.set(value, next);
    return next;
  };
  return { color, dispose: () => probe.remove() };
}

function strokeLines(ctx: CanvasRenderingContext2D, items: ProjectedLine[], color: ColorResolver, alpha: number) {
  for (const item of items) {
    ctx.globalAlpha = item.opacity * alpha;
    ctx.strokeStyle = color(item.color);
    ctx.lineWidth = item.width;
    ctx.setLineDash(item.dashed ? DASH : []);
    ctx.beginPath();
    ctx.moveTo(item.x1, item.y1);
    ctx.lineTo(item.x2, item.y2);
    ctx.stroke();
  }
}

function strokeArcs(ctx: CanvasRenderingContext2D, items: ProjectedArc[], color: ColorResolver, alpha: number) {
  for (const item of items) {
    ctx.globalAlpha = item.opacity * alpha;
    ctx.strokeStyle = color(item.color);
    ctx.lineWidth = item.width;
    ctx.setLineDash(item.dashed ? DASH : []);
    ctx.stroke(new Path2D(item.d));
  }
}

function fillDots(ctx: CanvasRenderingContext2D, items: ProjectedDot[], color: ColorResolver, alpha: number) {
  ctx.setLineDash([]);
  for (const item of items) {
    ctx.globalAlpha = item.opacity * alpha;
    ctx.fillStyle = color(item.color);
    ctx.beginPath();
    ctx.arc(item.cx, item.cy, item.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawFrame(ctx: CanvasRenderingContext2D, frame: ProjectedMarkFrame, color: ColorResolver, px: number, alpha: number) {
  const scale = px / (VIEW_SIZE + VIEW_PAD * 2);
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
    ctx.globalAlpha = facet.fillOpacity * alpha;
    ctx.fillStyle = color(facet.fill);
    ctx.fill();
    ctx.globalAlpha = facet.strokeOpacity * alpha;
    ctx.strokeStyle = color(facet.stroke);
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }
  strokeArcs(ctx, frame.backArcs, color, alpha);
  strokeLines(ctx, frame.backLines, color, alpha);
  fillDots(ctx, frame.backDots, color, alpha);
  strokeLines(ctx, frame.frontLines, color, alpha);
  strokeArcs(ctx, frame.frontArcs, color, alpha);
  fillDots(ctx, frame.frontDots, color, alpha);
  ctx.globalAlpha = 1;
}

export function toolMarkLoopDurationMs(seed = SPRITE_SEED): number {
  const timeline = createMarkTimeline(seed);
  let t = 0;
  while (timeline.episodes.length <= ZORAI_MARK_LETTERS.length) {
    t += 500;
    sampleMarkFrame(timeline, t);
  }
  return timeline.startsMs[ZORAI_MARK_LETTERS.length];
}

function frameLayers(animated: boolean): Array<Array<{ frame: ProjectedMarkFrame; alpha: number }>> {
  if (!animated) return [[{ frame: staticMarkFrame(), alpha: 1 }]];
  const timeline = createMarkTimeline(SPRITE_SEED);
  const loopMs = toolMarkLoopDurationMs();
  const frames = Math.max(1, Math.round(loopMs / TOOL_MARK_FRAME_MS));
  const step = loopMs / frames;
  const layers: Array<Array<{ frame: ProjectedMarkFrame; alpha: number }>> = [];
  for (let i = 0; i < frames; i += 1) {
    const at = i * step;
    if (i < BLEND_FRAMES) {
      const weight = i / BLEND_FRAMES;
      layers.push([
        { frame: sampleMarkFrame(timeline, loopMs + at), alpha: 1 - weight },
        { frame: sampleMarkFrame(timeline, at), alpha: weight },
      ]);
    } else {
      layers.push([{ frame: sampleMarkFrame(timeline, at), alpha: 1 }]);
    }
  }
  return layers;
}

async function bake(host: Element, px: number, animated: boolean): Promise<ToolMarkSprite | null> {
  const layers = frameLayers(animated);
  const framePx = Math.max(1, Math.min(px, Math.floor(MAX_STRIP_PX / layers.length)));
  const strip = document.createElement("canvas");
  strip.width = framePx * layers.length;
  strip.height = framePx;
  const stripCtx = strip.getContext("2d");
  const cell = document.createElement("canvas");
  cell.width = framePx;
  cell.height = framePx;
  const cellCtx = cell.getContext("2d");
  if (!stripCtx || !cellCtx) return null;
  const { color, dispose } = colorResolver(host);
  const glow = color("var(--accent-glow, transparent)");
  stripCtx.filter = `drop-shadow(0 0 ${GLOW_PX * framePx / 24}px ${glow})`;
  layers.forEach((layer, index) => {
    cellCtx.setTransform(1, 0, 0, 1, 0, 0);
    cellCtx.clearRect(0, 0, framePx, framePx);
    for (const { frame, alpha } of layer) drawFrame(cellCtx, frame, color, framePx, alpha);
    stripCtx.save();
    stripCtx.beginPath();
    stripCtx.rect(index * framePx, 0, framePx, framePx);
    stripCtx.clip();
    stripCtx.drawImage(cell, index * framePx, 0);
    stripCtx.restore();
  });
  dispose();
  const blob = await new Promise<Blob | null>((resolve) => strip.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return { url: URL.createObjectURL(blob), frames: layers.length, durationMs: layers.length * TOOL_MARK_FRAME_MS };
}

export function loadToolMarkSprite(host: Element, px: number, animated: boolean): Promise<ToolMarkSprite | null> {
  const probe = colorResolver(host);
  const key = [
    px,
    animated ? "a" : "s",
    probe.color("var(--zorai-accent, var(--accent))"),
    probe.color("var(--accent-hover, var(--accent))"),
    probe.color("var(--accent-secondary, var(--info, var(--accent)))"),
    probe.color("var(--text-primary)"),
    probe.color("var(--text-muted)"),
    probe.color("var(--info, var(--accent))"),
    probe.color("var(--success, var(--accent))"),
    probe.color("var(--accent-glow, transparent)"),
  ].join("|");
  probe.dispose();
  let sprite = cache.get(key);
  if (!sprite) {
    sprite = bake(host, px, animated).catch(() => null);
    cache.set(key, sprite);
  }
  return sprite;
}
