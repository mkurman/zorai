import type { WorkContextEntry } from "@/lib/agentWorkContext";

export type CooperationFileRef = { root: string; relative: string; absolute: string };
export type LineSpan = { startLine: number; endLine: number };

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:\//.test(path);
}

export function absoluteCooperationPath(path: string, base: string | null | undefined): string | null {
  const normalized = normalizePath(path.trim());
  if (!normalized) return null;
  if (isAbsolutePath(normalized)) return normalized;
  if (!base) return null;
  return `${normalizePath(base)}/${normalized.replace(/^\.\//, "")}`;
}

export function cooperationFileRef(absolutePath: string, workspaceRoot: string | null | undefined): CooperationFileRef | null {
  const absolute = normalizePath(absolutePath);
  if (!isAbsolutePath(absolute)) return null;
  const root = workspaceRoot ? normalizePath(workspaceRoot) : null;
  if (root && absolute.startsWith(`${root}/`)) return { root, relative: absolute.slice(root.length + 1), absolute };
  const slash = absolute.lastIndexOf("/");
  if (slash <= 0) return { root: "/", relative: absolute.slice(1), absolute };
  return { root: absolute.slice(0, slash), relative: absolute.slice(slash + 1), absolute };
}

export function changedLineSpan(before: string, after: string): LineSpan | null {
  if (before === after) return null;
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) suffix += 1;
  const startLine = Math.min(prefix + 1, newLines.length);
  const endLine = Math.max(startLine, newLines.length - suffix);
  return { startLine, endLine };
}

export function cooperationQuote(current: string, absolutePath: string, span: LineSpan | null, text: string): string {
  const location = span ? `${absolutePath}:${span.startLine === span.endLine ? span.startLine : `${span.startLine}-${span.endLine}`}` : absolutePath;
  const body = text.replace(/\s+$/, "");
  const quote = body ? `\n${body.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n")}` : "";
  const before = current.trimEnd();
  return `${before ? `${before}\n\n` : ""}\`${location}\`${quote}\n\n`;
}

export function threadEditedFiles(entries: WorkContextEntry[], workspaceRoot: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.isText === false || entry.kind === "generated_skill") continue;
    const absolute = absoluteCooperationPath(entry.path, entry.repoRoot ?? workspaceRoot);
    if (absolute) seen.add(absolute);
  }
  return [...seen];
}

export function cooperationPreviewable(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

export const COOPERATION_SPLIT_DEFAULT = 42;
export const COOPERATION_SPLIT_MIN = 25;
export const COOPERATION_SPLIT_MAX = 75;

export function clampCooperationSplit(percent: number): number {
  if (!Number.isFinite(percent)) return COOPERATION_SPLIT_DEFAULT;
  return Math.round(Math.min(COOPERATION_SPLIT_MAX, Math.max(COOPERATION_SPLIT_MIN, percent)) * 10) / 10;
}
