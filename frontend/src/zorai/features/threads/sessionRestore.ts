import { useAgentStore, type AgentThread } from "@/lib/agentStore";
import { useOpenSessionTabs } from "./openSessionTabs";
import { mapSplitPaneIds, splitOrNull, splitPaneIds, useThreadSplitStore, type ThreadSplitGroup, type ThreadSplitNode } from "./threadSplitModel";

export const LAST_SESSION_STORAGE_KEY = "zorai-last-session";

type SavedSplitGroup = { split: ThreadSplitNode; locked?: boolean };

export type SavedSession = { tabs: string[]; active: string | null; split?: ThreadSplitNode; locked?: boolean; otherGroups?: SavedSplitGroup[] };

type SessionStorage = Pick<Storage, "getItem" | "setItem">;

function daemonIdFor(threads: readonly AgentThread[], id: string | null): string | null {
  if (!id) return null;
  const thread = threads.find((item) => item.id === id || item.daemonThreadId === id);
  return thread?.daemonThreadId?.trim() || null;
}

export function savedSessionFor(threads: readonly AgentThread[], tabIds: readonly string[], activeId: string | null, split: ThreadSplitNode | null = null, locked = false, others: readonly ThreadSplitGroup[] = []): SavedSession {
  const tabs: string[] = [];
  for (const id of tabIds) {
    const daemonId = daemonIdFor(threads, id);
    if (daemonId && !tabs.includes(daemonId)) tabs.push(daemonId);
  }
  const savedSplitFor = (root: ThreadSplitNode | null) => splitOrNull(mapSplitPaneIds(root, (id) => daemonIdFor(threads, id)));
  const savedSplit = savedSplitFor(split);
  const otherGroups = others.flatMap((group): SavedSplitGroup[] => {
    const root = savedSplitFor(group.root);
    return root ? [{ split: root, locked: group.locked || undefined }] : [];
  });
  return { tabs, active: daemonIdFor(threads, activeId), split: savedSplit ?? undefined, locked: savedSplit && locked ? true : undefined, otherGroups: otherGroups.length > 0 ? otherGroups : undefined };
}

function isSplitNode(value: unknown): value is ThreadSplitNode {
  if (!value || typeof value !== "object") return false;
  const node = value as Partial<{ kind: unknown; id: unknown; direction: unknown; children: unknown }>;
  if (node.kind === "pane") return typeof node.id === "string" && node.id.trim() !== "";
  return node.kind === "split"
    && (node.direction === "row" || node.direction === "column")
    && Array.isArray(node.children)
    && node.children.every(isSplitNode);
}

export function restoredSplitFor(threads: readonly AgentThread[], split: ThreadSplitNode | undefined): ThreadSplitNode | null {
  return splitOrNull(mapSplitPaneIds(split ?? null, (daemonId) => threads.find((thread) => thread.daemonThreadId === daemonId)?.id ?? null));
}

export function readSavedSession(storage: SessionStorage | undefined): SavedSession {
  try {
    const parsed = JSON.parse(storage?.getItem(LAST_SESSION_STORAGE_KEY) ?? "null") as Partial<SavedSession> | null;
    return {
      tabs: Array.isArray(parsed?.tabs) ? parsed.tabs.filter((id): id is string => typeof id === "string" && id.trim() !== "") : [],
      active: typeof parsed?.active === "string" && parsed.active.trim() ? parsed.active : null,
      split: isSplitNode(parsed?.split) ? parsed.split : undefined,
      locked: parsed?.locked === true ? true : undefined,
      otherGroups: Array.isArray(parsed?.otherGroups) ? parsed.otherGroups.filter((group) => isSplitNode(group?.split)) : undefined,
    };
  } catch {
    return { tabs: [], active: null };
  }
}

let threadsViewThreadId: string | null = null;
let restoring = true;
let writeSession: (() => void) | null = null;

export function rememberThreadsViewThread(id: string | null): void {
  if (restoring) return;
  threadsViewThreadId = id;
  writeSession?.();
}

export function finishSessionRestore(id: string | null): void {
  restoring = false;
  rememberThreadsViewThread(id);
}

export function restoreSavedLayout(saved: SavedSession): void {
  const threads = useAgentStore.getState().threads;
  const known = saved.tabs.filter((id) => threads.some((thread) => thread.daemonThreadId === id));
  if (known.length > 0 && useOpenSessionTabs.getState().ids.length === 0) useOpenSessionTabs.setState({ ids: known });
  const split = restoredSplitFor(threads, saved.split);
  const others = (saved.otherGroups ?? []).flatMap((group): ThreadSplitGroup[] => {
    const root = restoredSplitFor(threads, group.split);
    return root ? [{ root, focusedId: null, locked: group.locked === true }] : [];
  });
  const current = useThreadSplitStore.getState();
  if ((split || others.length > 0) && !current.root && current.others.length === 0) useThreadSplitStore.setState({
    root: split,
    others,
    locked: split !== null && saved.locked === true,
    detached: split !== null && saved.active !== null && !splitPaneIds(saved.split ?? null).includes(saved.active),
  });
}

export function whenThreadsLoaded(callback: () => void, timeoutMs = 20_000): void {
  if (useAgentStore.getState().threads.length > 0) {
    callback();
    return;
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    unsubscribe();
    clearTimeout(timer);
    callback();
  };
  const unsubscribe = useAgentStore.subscribe((state) => {
    if (state.threads.length > 0) finish();
  });
  const timer = setTimeout(finish, timeoutMs);
}

export function startSessionPersistence(storage: SessionStorage | undefined = typeof localStorage === "undefined" ? undefined : localStorage): SavedSession {
  const saved = readSavedSession(storage);
  if (!storage || writeSession) return saved;
  let last = JSON.stringify(saved);
  writeSession = () => {
    if (restoring || useAgentStore.getState().threads.length === 0) return;
    const { root, locked, others } = useThreadSplitStore.getState();
    const next = JSON.stringify(savedSessionFor(useAgentStore.getState().threads, useOpenSessionTabs.getState().ids, threadsViewThreadId, root, locked, others));
    if (next === last) return;
    last = next;
    storage.setItem(LAST_SESSION_STORAGE_KEY, next);
  };
  useOpenSessionTabs.subscribe(() => writeSession?.());
  useThreadSplitStore.subscribe((state, previous) => {
    if (state.root !== previous.root || state.locked !== previous.locked || state.others !== previous.others) writeSession?.();
  });
  useAgentStore.subscribe((state, previous) => {
    if (state.threads !== previous.threads) writeSession?.();
  });
  return saved;
}
