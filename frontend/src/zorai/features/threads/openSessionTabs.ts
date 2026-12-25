import { create } from "zustand";

const MAX_OPEN_SESSIONS = 12;

type OpenSessionTabsState = {
  ids: string[];
  closedIds: string[];
  remember: (id: string) => void;
  close: (id: string) => string | null;
  takeLastClosed: () => string | null;
  move: (id: string, targetId: string, placeAfter: boolean, groups?: ReadonlyArray<readonly string[]>) => void;
};

export type SessionCloseFollowUp =
  | { kind: "follow"; id: string }
  | { kind: "clear" }
  | { kind: "stay" };

/** Last open tab clears the thread. An active tab with neighbors follows the neighbor. */
export function sessionCloseFollowUp(input: {
  closedId: string;
  activeThreadId: string | null;
  activeDaemonThreadId: string | null;
  nextOpenId: string | null;
  openCount: number;
}): SessionCloseFollowUp {
  const closedActive = input.closedId === input.activeThreadId
    || (input.activeDaemonThreadId != null && input.closedId === input.activeDaemonThreadId);
  if (input.openCount === 0) return closedActive ? { kind: "clear" } : { kind: "stay" };
  if (closedActive && input.nextOpenId) return { kind: "follow", id: input.nextOpenId };
  return { kind: "stay" };
}

export function neighborSessionId(ids: readonly string[], closedId: string): string | null {
  const index = ids.indexOf(closedId);
  if (index < 0) return null;
  return ids[index + 1] ?? ids[index - 1] ?? null;
}

/** New sessions append. Selecting one leaves the existing order alone. */
export function rememberOpenSessionId(ids: readonly string[], id: string, max = MAX_OPEN_SESSIONS): readonly string[] {
  const trimmed = id.trim();
  if (!trimmed || ids.includes(trimmed)) return ids;
  const next = [...ids, trimmed];
  return next.length <= max ? next : next.slice(next.length - max);
}

export function moveOpenSessionId(ids: readonly string[], id: string, targetId: string, placeAfter: boolean): readonly string[] {
  if (id === targetId || !ids.includes(id) || !ids.includes(targetId)) return ids;
  const rest = ids.filter((item) => item !== id);
  const targetIndex = rest.indexOf(targetId) + (placeAfter ? 1 : 0);
  const next = [...rest.slice(0, targetIndex), id, ...rest.slice(targetIndex)];
  return next.every((item, index) => item === ids[index]) ? ids : next;
}

export function groupOpenSessionIds(ids: readonly string[], groupIds: readonly string[]): readonly string[] {
  const group = groupIds.filter((id) => ids.includes(id));
  if (group.length < 2) return ids;
  const start = ids.findIndex((id) => group.includes(id));
  const rest = ids.filter((id) => !group.includes(id));
  return [...rest.slice(0, start), ...group, ...rest.slice(start)];
}

export function moveGroupedSessionId(ids: readonly string[], groups: ReadonlyArray<readonly string[]>, id: string, targetId: string, placeAfter: boolean): readonly string[] {
  const openGroups = groups.map((group) => group.filter((item) => ids.includes(item))).filter((group) => group.length >= 2);
  if (openGroups.length === 0) return moveOpenSessionId(ids, id, targetId, placeAfter);
  const blockOf = (item: string) => openGroups.find((group) => group.includes(item)) ?? [item];
  const block = blockOf(id);
  if (block.includes(targetId) || !ids.includes(id) || !ids.includes(targetId)) return ids;
  const targetBlock = blockOf(targetId);
  const ordered = openGroups.reduce<readonly string[]>((current, group) => groupOpenSessionIds(current, group), ids);
  const rest = ordered.filter((item) => !block.includes(item));
  const targetIndex = placeAfter ? rest.indexOf(targetBlock[targetBlock.length - 1]) + 1 : rest.indexOf(targetBlock[0]);
  return [...rest.slice(0, targetIndex), ...block, ...rest.slice(targetIndex)];
}

export const useOpenSessionTabs = create<OpenSessionTabsState>((set, get) => ({
  ids: [],
  closedIds: [],
  remember: (id) => {
    set((state) => {
      const ids = rememberOpenSessionId(state.ids, id);
      return ids === state.ids ? state : { ids: [...ids], closedIds: state.closedIds.filter((closed) => closed !== id) };
    });
  },
  close: (id) => {
    const current = get().ids;
    const index = current.indexOf(id);
    const ids = current.filter((item) => item !== id);
    set((state) => ({ ids, closedIds: index < 0 ? state.closedIds : [...state.closedIds.filter((closed) => closed !== id), id].slice(-MAX_OPEN_SESSIONS) }));
    if (index < 0 || ids.length === 0) return null;
    return ids[Math.min(index, ids.length - 1)] ?? null;
  },
  takeLastClosed: () => {
    const closedIds = get().closedIds;
    const last = closedIds[closedIds.length - 1] ?? null;
    if (last) set({ closedIds: closedIds.slice(0, -1) });
    return last;
  },
  move: (id, targetId, placeAfter, groups = []) => {
    set((state) => {
      const ids = moveGroupedSessionId(state.ids, groups, id, targetId, placeAfter);
      return ids === state.ids ? state : { ids: [...ids] };
    });
  },
}));
