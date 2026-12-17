import { useCallback, useEffect, useRef, useState } from "react";
import { getBridge } from "@/lib/bridge";
import { changedLineSpan, type CooperationFileRef, type LineSpan } from "./cooperationModel";

export const COOPERATION_AUTOSAVE_MS = 700;

export type CooperationDocumentState = {
  content: string;
  language: string;
  hash: string | null;
  dirty: boolean;
  status: "loading" | "ready" | "saving" | "error";
  error: string | null;
  conflict: { content: string; hash: string } | null;
  flash: (LineSpan & { token: number }) | null;
};

const INITIAL: CooperationDocumentState = { content: "", language: "plaintext", hash: null, dirty: false, status: "loading", error: null, conflict: null, flash: null };

export function useCooperationDocument(ref: CooperationFileRef | null) {
  const [state, setState] = useState<CooperationDocumentState>(INITIAL);
  const stateRef = useRef(state);
  stateRef.current = state;
  const timerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const flashTokenRef = useRef(0);
  const activeKeyRef = useRef<string | null>(null);
  const refKey = ref ? `${ref.root}\u0000${ref.relative}` : null;
  activeKeyRef.current = refKey;

  const save = useCallback(async (overwriteHash?: string) => {
    const bridge = getBridge();
    const current = stateRef.current;
    if (!ref || !refKey || !bridge?.workspaceWriteFile || savingRef.current) return;
    if (overwriteHash === undefined && (!current.dirty || current.conflict)) return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    savingRef.current = true;
    const content = current.content;
    const update = (next: (prev: CooperationDocumentState) => CooperationDocumentState) => {
      if (activeKeyRef.current === refKey) setState(next);
    };
    update((prev) => ({ ...prev, status: "saving" }));
    try {
      const written = await bridge.workspaceWriteFile(ref.root, ref.relative, content, overwriteHash ?? current.hash);
      update((prev) => ({ ...prev, hash: written.hash, dirty: prev.content !== content, status: "ready", error: null, conflict: null }));
    } catch (reason) {
      const disk = await bridge.workspaceReadFile?.(ref.root, ref.relative).catch(() => null);
      update((prev) => disk && disk.hash !== prev.hash && disk.content !== content
        ? { ...prev, status: "ready", conflict: { content: disk.content, hash: disk.hash } }
        : { ...prev, status: "ready", error: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      savingRef.current = false;
    }
  }, [ref, refKey]);

  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const bridge = getBridge();
    setState(INITIAL);
    const flush = saveRef.current;
    if (!ref || !bridge?.workspaceReadFile) return;
    let cancelled = false;
    void bridge.workspaceReadFile(ref.root, ref.relative).then((file) => {
      if (!cancelled) setState({ ...INITIAL, content: file.content, language: file.language || "plaintext", hash: file.hash, status: "ready" });
    }).catch((reason) => {
      if (!cancelled) setState({ ...INITIAL, status: "error", error: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => {
      cancelled = true;
      if (stateRef.current.dirty) void flush();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [ref?.root, ref?.relative]);

  useEffect(() => {
    const bridge = getBridge();
    if (!ref || !bridge?.workspaceWatchStart || !bridge.onWorkspaceFilesChanged || !bridge.workspaceReadFile) return;
    let subscriptionId: string | null = null;
    let disposed = false;
    const unsubscribe = bridge.onWorkspaceFilesChanged((batch) => {
      if (batch.root !== ref.root || (subscriptionId && batch.subscriptionId !== subscriptionId)) return;
      if (!batch.changes.some((change) => change.path === ref.relative)) return;
      void bridge.workspaceReadFile!(ref.root, ref.relative).then((disk) => {
        setState((prev) => {
          if (prev.status === "loading" || disk.hash === prev.hash || disk.content === prev.content) return prev.hash === disk.hash ? prev : { ...prev, hash: disk.hash };
          if (prev.dirty || savingRef.current) return { ...prev, conflict: { content: disk.content, hash: disk.hash } };
          const span = changedLineSpan(prev.content, disk.content);
          flashTokenRef.current += 1;
          return { ...prev, content: disk.content, hash: disk.hash, flash: span ? { ...span, token: flashTokenRef.current } : prev.flash };
        });
      }).catch(() => {});
    });
    void bridge.workspaceWatchStart(ref.root, { debounceMs: 120 }).then((subscription) => {
      if (disposed) void bridge.workspaceWatchStop?.(subscription.subscriptionId);
      else subscriptionId = subscription.subscriptionId;
    }).catch(() => {});
    return () => {
      disposed = true;
      if (typeof unsubscribe === "function") unsubscribe();
      if (subscriptionId) void bridge.workspaceWatchStop?.(subscriptionId);
    };
  }, [ref?.root, ref?.relative]);

  const change = useCallback((content: string) => {
    setState((prev) => (prev.content === content ? prev : { ...prev, content, dirty: true }));
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void saveRef.current();
    }, COOPERATION_AUTOSAVE_MS);
  }, []);

  const takeAgentVersion = useCallback(() => {
    setState((prev) => {
      if (!prev.conflict) return prev;
      const span = changedLineSpan(prev.content, prev.conflict.content);
      flashTokenRef.current += 1;
      return { ...prev, content: prev.conflict.content, hash: prev.conflict.hash, dirty: false, conflict: null, flash: span ? { ...span, token: flashTokenRef.current } : prev.flash };
    });
  }, []);

  const keepMine = useCallback(() => {
    const conflict = stateRef.current.conflict;
    if (conflict) void save(conflict.hash);
  }, [save]);

  return { state, change, save: () => void save(), takeAgentVersion, keepMine };
}
