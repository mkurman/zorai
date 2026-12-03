import type { AgentThread } from "@/lib/agentStore";
import type { CodeToolbarMenuItem } from "@/zorai/features/code/CodeToolbarMenu";

export type AntigravityRefreshStatus = "up_to_date" | "stale" | "diverged" | "busy" | "unavailable" | "imported" | "replaced";

export type AntigravityRefreshMode = "check" | "apply" | "import_copy" | "replace";

export type AntigravityRefreshResult = {
  status: AntigravityRefreshStatus;
  new_count: number;
  applied: boolean;
  error?: string | null;
  target_thread_id?: string | null;
};

export type AntigravityNote = {
  kind: "checking" | "updated" | "diverged" | "quiet";
  text: string;
  dismissible: boolean;
  fadeAfterMs: number | null;
};

export const ANTIGRAVITY_CHECKING_DELAY_MS = 1000;

export const ANTIGRAVITY_REPLACE_CONFIRMATION = "Replace this thread's messages with Antigravity's copy?\n\nZorai first saves the current messages as a backup fork, then replaces them here. The thread stays linked to the same Antigravity session.";

export const ANTIGRAVITY_CHECKING_NOTE: AntigravityNote = {
  kind: "checking",
  text: "Checking Antigravity for updates…",
  dismissible: false,
  fadeAfterMs: null,
};

const autoRefreshed = new Set<string>();

export function antigravityThreadId(thread: Pick<AgentThread, "daemonThreadId" | "upstreamProvider" | "upstreamThreadId"> | null | undefined): string | null {
  if (!thread || thread.upstreamProvider !== "antigravity-cli" || !thread.upstreamThreadId?.trim()) return null;
  return thread.daemonThreadId?.trim() || null;
}

export function antigravityRefreshMenuItems(onRefresh: (() => void) | null | undefined): CodeToolbarMenuItem[] {
  return onRefresh ? [{ key: "refresh-antigravity", label: "Refresh from Antigravity", onSelect: onRefresh }] : [];
}

export function claimAutoRefresh(threadId: string): boolean {
  if (autoRefreshed.has(threadId)) return false;
  autoRefreshed.add(threadId);
  return true;
}

export function releaseAutoRefresh(threadId: string): void {
  autoRefreshed.delete(threadId);
}

export function resetAutoRefreshCache(): void {
  autoRefreshed.clear();
}

export function antigravityNoteFor(result: AntigravityRefreshResult, manual: boolean): AntigravityNote | null {
  if (result.status === "stale" && result.applied && result.new_count > 0) {
    const noun = result.new_count === 1 ? "message" : "messages";
    return { kind: "updated", text: `Updated from Antigravity · ${result.new_count} new ${noun}`, dismissible: true, fadeAfterMs: 8000 };
  }
  if (result.status === "diverged") {
    return { kind: "diverged", text: "Antigravity's copy of this thread differs from Zorai's.", dismissible: true, fadeAfterMs: null };
  }
  if (!manual) return null;
  if (result.status === "up_to_date") {
    return { kind: "quiet", text: "Already up to date with Antigravity.", dismissible: false, fadeAfterMs: 4000 };
  }
  if (result.status === "busy") {
    return { kind: "quiet", text: "A turn is running. Refresh from Antigravity when it finishes.", dismissible: false, fadeAfterMs: 5000 };
  }
  return { kind: "quiet", text: "Couldn't reach Antigravity right now.", dismissible: false, fadeAfterMs: 5000 };
}

export function antigravityActionNoteFor(mode: "import_copy" | "replace", result: AntigravityRefreshResult): AntigravityNote | null {
  if (mode === "import_copy" && result.status === "imported") return null;
  if (mode === "replace" && result.status === "replaced") {
    return { kind: "updated", text: "Replaced with Antigravity's copy · the previous messages were saved as a fork", dismissible: true, fadeAfterMs: 10000 };
  }
  if (result.status === "busy") {
    return { kind: "quiet", text: "A turn is running. Try again when it finishes.", dismissible: false, fadeAfterMs: 5000 };
  }
  const action = mode === "replace" ? "replace this thread" : "open Antigravity's copy";
  return { kind: "quiet", text: `Couldn't ${action}${result.error ? `: ${result.error}` : "."}`, dismissible: true, fadeAfterMs: null };
}
