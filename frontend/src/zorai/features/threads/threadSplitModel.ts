import { create } from "zustand";

export const MAX_SPLIT_PANES = 4;
export const THREAD_DRAG_TYPE = "application/x-zorai-thread";

export type ThreadSplitLayout = "columns" | "rows" | "grid" | "main-left" | "main-right" | "main-top" | "main-bottom";
export type ThreadSplitDropZone = "left" | "right" | "top" | "bottom";
export type ThreadSplitNode =
  | { kind: "pane"; id: string }
  | { kind: "split"; direction: "row" | "column"; children: ThreadSplitNode[]; sizes?: number[] };

const LAYOUT_LABELS: Record<number, Array<{ layout: ThreadSplitLayout; label: string }>> = {
  2: [
    { layout: "columns", label: "Side by side (2×1)" },
    { layout: "rows", label: "Stacked (1×2)" },
  ],
  3: [
    { layout: "columns", label: "Three columns (3×1)" },
    { layout: "rows", label: "Three rows (1×3)" },
    { layout: "main-left", label: "One large left, two stacked" },
    { layout: "main-right", label: "Two stacked, one large right" },
    { layout: "main-top", label: "One wide on top, two below" },
    { layout: "main-bottom", label: "Two on top, one wide below" },
  ],
  4: [
    { layout: "grid", label: "Grid (2×2)" },
    { layout: "columns", label: "Four columns (4×1)" },
    { layout: "rows", label: "Four rows (1×4)" },
  ],
};

export function splitLayoutsFor(count: number): Array<{ layout: ThreadSplitLayout; label: string }> {
  return LAYOUT_LABELS[count] ?? [];
}

const pane = (id: string): ThreadSplitNode => ({ kind: "pane", id });
const row = (children: ThreadSplitNode[]): ThreadSplitNode => ({ kind: "split", direction: "row", children });
const column = (children: ThreadSplitNode[]): ThreadSplitNode => ({ kind: "split", direction: "column", children });

export function splitLayoutTree(layout: ThreadSplitLayout, ids: readonly string[]): ThreadSplitNode | null {
  const panes = [...new Set(ids)].slice(0, MAX_SPLIT_PANES).map(pane);
  if (panes.length < 2) return null;
  const [a, b, c, d] = panes;
  if (layout === "rows") return column(panes);
  if (layout === "grid" && d) return column([row([a, b]), row([c, d])]);
  if (panes.length === 3) {
    if (layout === "main-left") return row([a, column([b, c])]);
    if (layout === "main-right") return row([column([a, b]), c]);
    if (layout === "main-top") return column([a, row([b, c])]);
    if (layout === "main-bottom") return column([row([a, b]), c]);
  }
  return row(panes);
}

export function splitPaneIds(node: ThreadSplitNode | null): string[] {
  if (!node) return [];
  return node.kind === "pane" ? [node.id] : node.children.flatMap(splitPaneIds);
}

function normalize(node: ThreadSplitNode | null): ThreadSplitNode | null {
  if (!node || node.kind === "pane") return node;
  const children = node.children
    .map(normalize)
    .filter((child): child is ThreadSplitNode => Boolean(child))
    .flatMap((child) => (child.kind === "split" && child.direction === node.direction ? child.children : [child]));
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const { sizes, ...rest } = node;
  return sizes && sizes.length === children.length ? { ...rest, children, sizes } : { ...rest, children };
}

export function splitChildSizes(node: Extract<ThreadSplitNode, { kind: "split" }>): number[] {
  const sizes = node.sizes;
  const valid = Array.isArray(sizes)
    && sizes.length === node.children.length
    && sizes.every((size) => typeof size === "number" && Number.isFinite(size) && size > 0);
  return valid ? sizes : node.children.map(() => 1);
}

export function resizeSplitChildren(sizes: readonly number[], index: number, fraction: number, minFraction = 0.12): number[] {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const pair = sizes[index] + sizes[index + 1];
  const before = sizes.slice(0, index).reduce((sum, size) => sum + size, 0);
  const min = Math.min(minFraction * total, pair / 2);
  const first = Math.min(pair - min, Math.max(min, fraction * total - before));
  const next = [...sizes];
  next[index] = first;
  next[index + 1] = pair - first;
  return next;
}

export function setSplitSizesAt(root: ThreadSplitNode | null, path: readonly number[], sizes: number[]): ThreadSplitNode | null {
  if (!root || root.kind === "pane") return root;
  if (path.length === 0) return sizes.length === root.children.length ? { ...root, sizes } : root;
  const [head, ...rest] = path;
  return { ...root, children: root.children.map((child, index) => (index === head ? setSplitSizesAt(child, rest, sizes) ?? child : child)) };
}

export function equalizeSplitSizes(node: ThreadSplitNode | null): ThreadSplitNode | null {
  if (!node || node.kind === "pane") return node;
  return { kind: "split", direction: node.direction, children: node.children.map((child) => equalizeSplitSizes(child) ?? child) };
}

export function mapSplitPaneIds(node: ThreadSplitNode | null, map: (id: string) => string | null): ThreadSplitNode | null {
  if (!node) return null;
  if (node.kind === "pane") {
    const id = map(node.id);
    return id ? pane(id) : null;
  }
  return normalize({ ...node, children: node.children.map((child) => mapSplitPaneIds(child, map)).filter((child): child is ThreadSplitNode => Boolean(child)) });
}

export function removeSplitPaneNode(node: ThreadSplitNode | null, id: string): ThreadSplitNode | null {
  if (!node) return null;
  if (node.kind === "pane") return node.id === id ? null : node;
  return normalize({ ...node, children: node.children.map((child) => removeSplitPaneNode(child, id)).filter((child): child is ThreadSplitNode => Boolean(child)) });
}

export function pruneSplitPanes(root: ThreadSplitNode | null, liveIds: ReadonlySet<string>): ThreadSplitNode | null {
  return splitOrNull(splitPaneIds(root).filter((id) => !liveIds.has(id)).reduce(removeSplitPaneNode, root));
}

export function replaceSplitPaneNode(node: ThreadSplitNode, id: string, nextId: string): ThreadSplitNode {
  if (node.kind === "pane") return node.id === id ? pane(nextId) : node;
  return { ...node, children: node.children.map((child) => replaceSplitPaneNode(child, id, nextId)) };
}

export function insertSplitPane(root: ThreadSplitNode | null, targetId: string, newId: string, zone: ThreadSplitDropZone): ThreadSplitNode | null {
  if (targetId === newId) return root;
  const base = removeSplitPaneNode(root, newId) ?? pane(targetId);
  if (!splitPaneIds(base).includes(targetId) || splitPaneIds(base).length >= MAX_SPLIT_PANES) return root;
  const direction = zone === "left" || zone === "right" ? "row" : "column";
  const before = zone === "left" || zone === "top";
  const place = (node: ThreadSplitNode): ThreadSplitNode => {
    if (node.kind === "pane") {
      if (node.id !== targetId) return node;
      return { kind: "split", direction, children: before ? [pane(newId), node] : [node, pane(newId)] };
    }
    const index = node.children.findIndex((child) => child.kind === "pane" && child.id === targetId);
    if (index >= 0 && node.direction === direction) {
      const children = [...node.children];
      children.splice(before ? index : index + 1, 0, pane(newId));
      return { ...node, children };
    }
    return { ...node, children: node.children.map(place) };
  };
  return normalize(place(base));
}

export function insertSplitPaneAtEdge(root: ThreadSplitNode | null, newId: string, zone: ThreadSplitDropZone): ThreadSplitNode | null {
  const base = removeSplitPaneNode(root, newId);
  if (!base || splitPaneIds(base).length >= MAX_SPLIT_PANES) return root;
  const direction = zone === "left" || zone === "right" ? "row" : "column";
  const before = zone === "left" || zone === "top";
  return normalize({ kind: "split", direction, children: before ? [pane(newId), base] : [base, pane(newId)] });
}

export function splitEdgeDropZone(rect: { left: number; top: number; width: number; height: number }, x: number, y: number, band = 36): ThreadSplitDropZone | null {
  const distances: Array<[ThreadSplitDropZone, number]> = [
    ["left", x - rect.left],
    ["right", rect.left + rect.width - x],
    ["top", y - rect.top],
    ["bottom", rect.top + rect.height - y],
  ];
  const [zone, distance] = distances.reduce((best, entry) => (entry[1] < best[1] ? entry : best));
  return distance >= 0 && distance <= band ? zone : null;
}

export function nextSplitCandidate({ activeId, shownIds, openTabIds, recentIds }: {
  activeId: string | null;
  shownIds: readonly string[];
  openTabIds: readonly string[];
  recentIds: readonly string[];
}): string | null {
  if (!activeId || shownIds.length >= MAX_SPLIT_PANES) return null;
  return [...openTabIds, ...recentIds].find((id) => id !== activeId && !shownIds.includes(id)) ?? null;
}

export function splitDropZone(rect: { left: number; top: number; width: number; height: number }, x: number, y: number): ThreadSplitDropZone {
  const dx = (x - rect.left) / Math.max(rect.width, 1) - 0.5;
  const dy = (y - rect.top) / Math.max(rect.height, 1) - 0.5;
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "left" : "right";
  return dy < 0 ? "top" : "bottom";
}

export type ThreadSplitGroup = { root: ThreadSplitNode; focusedId: string | null; locked: boolean };

type ThreadSplitState = {
  root: ThreadSplitNode | null;
  focusedId: string | null;
  locked: boolean;
  detached: boolean;
  others: ThreadSplitGroup[];
  drafts: Record<string, string>;
  setLayout: (ids: string[], layout: ThreadSplitLayout) => void;
  insert: (targetId: string, newId: string, zone: ThreadSplitDropZone) => void;
  insertAtEdge: (newId: string, zone: ThreadSplitDropZone) => void;
  setSizes: (path: number[], sizes: number[]) => void;
  equalize: () => void;
  activate: (id: string) => void;
  setFocused: (id: string) => void;
  replaceFocused: (id: string) => void;
  removePane: (id: string) => void;
  toggleLocked: (id: string) => void;
  setDetached: (detached: boolean) => void;
  closeGroup: (id: string) => void;
  clear: () => void;
};

type ThreadSplitGroups = Pick<ThreadSplitState, "root" | "focusedId" | "locked" | "others">;

export const splitOrNull = (root: ThreadSplitNode | null) => (splitPaneIds(root).length >= 2 ? root : null);

export function splitGroups({ root, focusedId, locked, others }: ThreadSplitGroups): ThreadSplitGroup[] {
  return root ? [{ root, focusedId, locked }, ...others] : others;
}

export function splitGroupIdsWith(state: ThreadSplitGroups, id: string | null): string[] {
  return splitGroups(state).map((group) => splitPaneIds(group.root)).find((ids) => id !== null && ids.includes(id)) ?? [];
}

export function shownSplitRoot(state: Pick<ThreadSplitState, "root" | "others">, activeId: string | null): ThreadSplitNode | null {
  return state.others.find((group) => activeId !== null && splitPaneIds(group.root).includes(activeId))?.root ?? state.root;
}

export function splitIsParked(state: Pick<ThreadSplitState, "root" | "locked" | "detached" | "others">, activeId: string | null): boolean {
  const root = shownSplitRoot(state, activeId);
  if (!root) return false;
  if (!activeId) return state.detached;
  return !splitPaneIds(root).includes(activeId) && (state.locked || state.detached);
}

function groupsWithout(groups: readonly ThreadSplitGroup[], ids: readonly string[]): ThreadSplitGroup[] {
  return groups.flatMap((group) => {
    if (!splitPaneIds(group.root).some((id) => ids.includes(id))) return [group];
    const root = splitOrNull(ids.reduce(removeSplitPaneNode, group.root as ThreadSplitNode | null));
    return root ? [{ ...group, root }] : [];
  });
}

function withGroupActive(state: ThreadSplitGroups, id: string): ThreadSplitGroups {
  if (splitPaneIds(state.root).includes(id)) return state;
  const next = state.others.find((group) => splitPaneIds(group.root).includes(id));
  return { root: next?.root ?? null, focusedId: next?.focusedId ?? null, locked: next?.locked ?? false, others: splitGroups(state).filter((group) => group !== next) };
}

export const useThreadSplitStore = create<ThreadSplitState>((set) => ({
  root: null,
  focusedId: null,
  locked: false,
  detached: false,
  others: [],
  drafts: {},
  setLayout: (ids, layout) => set((state) => {
    const root = splitLayoutTree(layout, ids);
    const picked = splitPaneIds(root);
    const groups = splitGroups(state);
    const locked = groups.some((group) => group.locked && splitPaneIds(group.root).every((id) => picked.includes(id)));
    return { root, locked, detached: false, others: groupsWithout(groups, picked) };
  }),
  insert: (targetId, newId, zone) => set((state) => {
    const { root: base, focusedId, locked, others } = withGroupActive(state, targetId);
    const root = splitOrNull(insertSplitPane(base, targetId, newId, zone));
    if (!root || root === base) return state;
    return { root, focusedId, locked, detached: false, others: groupsWithout(others, [newId]) };
  }),
  setSizes: (path, sizes) => set((state) => ({ root: setSplitSizesAt(state.root, path, sizes) })),
  equalize: () => set((state) => ({ root: equalizeSplitSizes(state.root) })),
  insertAtEdge: (newId, zone) => set((state) => {
    const root = splitOrNull(insertSplitPaneAtEdge(state.root, newId, zone));
    return root === state.root ? state : { root, others: groupsWithout(state.others, [newId]) };
  }),
  activate: (id) => set((state) => (state.others.some((group) => splitPaneIds(group.root).includes(id)) ? { ...withGroupActive(state, id), detached: false } : state)),
  setFocused: (id) => set((state) => (splitPaneIds(state.root).includes(id) && state.focusedId !== id ? { focusedId: id } : state)),
  replaceFocused: (id) => set((state) => {
    const ids = splitPaneIds(state.root);
    if (!state.root || ids.length < 2 || ids.includes(id)) return state;
    const target = state.focusedId && ids.includes(state.focusedId) ? state.focusedId : ids[ids.length - 1];
    return { root: replaceSplitPaneNode(state.root, target, id), focusedId: id };
  }),
  removePane: (id) => set((state) => {
    if (!splitPaneIds(state.root).includes(id)) return { others: groupsWithout(state.others, [id]) };
    const root = splitOrNull(removeSplitPaneNode(state.root, id));
    return { root, focusedId: root && state.focusedId !== id ? state.focusedId : null, locked: Boolean(root) && state.locked, detached: Boolean(root) && state.detached };
  }),
  toggleLocked: (id) => set((state) => (splitPaneIds(state.root).includes(id)
    ? { locked: !state.locked }
    : { others: state.others.map((group) => (splitPaneIds(group.root).includes(id) ? { ...group, locked: !group.locked } : group)) })),
  setDetached: (detached) => set((state) => (state.detached === (detached && Boolean(state.root)) ? state : { detached: detached && Boolean(state.root) })),
  closeGroup: (id) => set((state) => {
    const others = state.others.filter((group) => !splitPaneIds(group.root).includes(id));
    const closesCurrent = splitPaneIds(state.root).includes(id);
    const drafts = others.length > 0 || (state.root && !closesCurrent) ? state.drafts : {};
    return closesCurrent ? { root: null, focusedId: null, locked: false, detached: false, others, drafts } : { others, drafts };
  }),
  clear: () => set({ root: null, focusedId: null, locked: false, detached: false, others: [], drafts: {} }),
}));
