import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OnMount } from "@monaco-editor/react";
import { WorkspaceCodeEditor } from "@/components/WorkspaceCodeEditor";
import { MarkdownContent } from "@/components/agent-chat-panel/chat-view/markdown";
import { fetchThreadWorkContext } from "@/lib/agentWorkContext";
import { getBridge } from "@/lib/bridge";
import { useWorkspaceContextStore } from "@/lib/workspaceContextStore";
import { useCodeEditorSettingsStore } from "@/zorai/features/code/codeEditorSettingsStore";
import { WorkspaceExplorerTree } from "@/zorai/features/code/WorkspaceExplorerTree";
import { writeComposerDraftInput } from "@/zorai/features/threads/composerDraftStore";
import { resolveMarkdownImageSrc } from "@/zorai/features/threads/ThreadFilePreviewOverlay";
import { clampCooperationSplit, COOPERATION_SPLIT_DEFAULT, COOPERATION_SPLIT_MAX, COOPERATION_SPLIT_MIN, cooperationFileRef, cooperationPreviewable, cooperationQuote, threadEditedFiles } from "./cooperationModel";
import { useCooperationStore } from "./cooperationStore";
import { useCooperationDocument } from "./useCooperationDocument";

const EDITED_FILES_REFRESH_MS = 3000;
const FLASH_MS = 1600;
const SPLIT_STORAGE_KEY = "zorai.cooperation.split";
const SPLIT_PROPERTY = "--zorai-cooperation-split";

function readSplit(): number {
  try {
    const stored = localStorage.getItem(SPLIT_STORAGE_KEY);
    return stored === null ? COOPERATION_SPLIT_DEFAULT : clampCooperationSplit(Number(stored));
  } catch {
    return COOPERATION_SPLIT_DEFAULT;
  }
}

function useCooperationSplit() {
  const [split, setSplit] = useState(readSplit);
  useEffect(() => {
    const style = document.documentElement.style;
    style.setProperty(SPLIT_PROPERTY, `${split}%`);
    return () => {
      style.removeProperty(SPLIT_PROPERTY);
    };
  }, [split]);
  const commit = useCallback((next: number) => {
    const value = clampCooperationSplit(next);
    setSplit(value);
    try {
      localStorage.setItem(SPLIT_STORAGE_KEY, String(value));
    } catch {
      return;
    }
  }, []);
  return { split, commit };
}

function CooperationResizeHandle() {
  const { split, commit } = useCooperationSplit();
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={["zorai-cooperation__resize", dragging ? "is-dragging" : ""].filter(Boolean).join(" ")}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the thread and cooperation panel"
      aria-valuemin={COOPERATION_SPLIT_MIN}
      aria-valuemax={COOPERATION_SPLIT_MAX}
      aria-valuenow={split}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (dragging) commit((event.clientX / window.innerWidth) * 100);
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        setDragging(false);
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => commit(COOPERATION_SPLIT_DEFAULT)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          commit(split + (event.key === "ArrowLeft" ? -2 : 2));
        }
      }}
    />
  );
}

function fileName(path: string): string {
  return path.split("/").filter(Boolean).pop() || path;
}

export function CooperationPanel({ threadId, daemonThreadId, focusComposer }: {
  threadId: string;
  daemonThreadId: string | null;
  focusComposer: () => void;
}) {
  const root = useWorkspaceContextStore((state) => state.byThreadId[threadId]?.root ?? null);
  const filePath = useCooperationStore((state) => state.filePath);
  const { showFile, close } = useCooperationStore.getState();

  return (
    <aside className="zorai-cooperation" aria-label="Cooperation">
      <CooperationResizeHandle />
      <header className="zorai-cooperation__header">
        {filePath ? (
          <button type="button" className="zorai-ghost-button" title="Back to files" onClick={() => showFile(null)}>← Files</button>
        ) : <div className="zorai-kicker">Cooperation</div>}
        <h2 title={filePath ?? root ?? undefined}>{filePath ? fileName(filePath) : "Files"}</h2>
        <button type="button" className="zorai-ghost-button" title="Leave cooperation mode" aria-label="Leave cooperation mode" onClick={close}>x</button>
      </header>
      {filePath
        ? <CooperationEditor key={filePath} filePath={filePath} root={root} focusComposer={focusComposer} />
        : <CooperationExplorer root={root} daemonThreadId={daemonThreadId} onOpen={showFile} />}
    </aside>
  );
}

function CooperationExplorer({ root, daemonThreadId, onOpen }: { root: string | null; daemonThreadId: string | null; onOpen: (path: string) => void }) {
  const [edited, setEdited] = useState<string[]>([]);
  const [rootEntries, setRootEntries] = useState<ZoraiWorkspaceEntry[]>([]);
  const status = useMemo(() => new Map<string, string>(), []);

  useEffect(() => {
    if (!daemonThreadId) return;
    let cancelled = false;
    const load = () => void fetchThreadWorkContext(daemonThreadId).then((context) => {
      if (!cancelled) setEdited(threadEditedFiles(context.entries, root));
    }).catch(() => {});
    load();
    const timer = window.setInterval(load, EDITED_FILES_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [daemonThreadId, root]);

  useEffect(() => {
    const bridge = getBridge();
    if (!root || !bridge?.workspaceListDirectory) {
      setRootEntries([]);
      return;
    }
    void bridge.workspaceListDirectory(root).then(setRootEntries).catch(() => setRootEntries([]));
  }, [root]);

  return (
    <div className="zorai-cooperation__explorer">
      <section>
        <div className="zorai-section-label">Edited in this thread</div>
        {edited.length === 0 ? <div className="zorai-cooperation__empty">The agent hasn't changed any files in this thread yet.</div> : (
          <ul className="zorai-cooperation__edited">
            {edited.map((path) => (
              <li key={path}>
                <button type="button" title={path} onClick={() => onOpen(path)}>
                  <span>{fileName(path)}</span>
                  <small>{root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {root ? (
        <section>
          <div className="zorai-section-label">Workspace</div>
          <WorkspaceExplorerTree root={root} entries={rootEntries} status={status} onOpen={(path) => onOpen(`${root.replace(/\/+$/, "")}/${path}`)} refreshToken={0} />
        </section>
      ) : <div className="zorai-cooperation__empty">Pin a workspace to this thread to browse its files here.</div>}
    </div>
  );
}

function CooperationEditor({ filePath, root, focusComposer }: { filePath: string; root: string | null; focusComposer: () => void }) {
  const ref = useMemo(() => cooperationFileRef(filePath, root), [filePath, root]);
  const { state, change, save, takeAgentVersion, keepMine } = useCooperationDocument(ref);
  const userSettings = useCodeEditorSettingsStore((store) => store.settings);
  const settings = useMemo(() => ({ ...userSettings, wordWrap: "viewport" as const, minimap: false, stickyScroll: false, lspEnabled: false, autoSave: "off" as const }), [userSettings]);
  const previewable = cooperationPreviewable(filePath);
  const [preview, setPreview] = useState(false);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const editor = editorRef.current;
    const flash = state.flash;
    if (!flash || !editor) return;
    const decorations = editor.createDecorationsCollection();
    const frame = window.requestAnimationFrame(() => {
      decorations.set([{
        range: { startLineNumber: flash.startLine, startColumn: 1, endLineNumber: flash.endLine, endColumn: 1 },
        options: { isWholeLine: true, className: "zorai-cooperation__flash" },
      }]);
      editor.revealLineInCenterIfOutsideViewport(flash.startLine);
    });
    const timer = window.setTimeout(() => decorations.clear(), FLASH_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      decorations.clear();
    };
  }, [state.flash?.token]);

  const addToChat = useCallback((snippet: { startLine: number; endLine: number; text: string } | null) => {
    writeComposerDraftInput((current) => cooperationQuote(current, filePath, snippet ? { startLine: snippet.startLine, endLine: snippet.endLine } : null, snippet?.text ?? ""));
    focusComposer();
  }, [filePath, focusComposer]);

  if (!ref) return <div className="zorai-cooperation__empty">This file can't be opened here.</div>;

  const statusText = state.status === "loading" ? "Loading…"
    : state.status === "saving" ? "Saving…"
      : state.status === "error" ? "Error"
        : state.dirty ? "Unsaved" : "Saved";

  return (
    <div className="zorai-cooperation__document">
      <div className="zorai-cooperation__toolbar">
        <span className="zorai-cooperation__status" data-status={state.status}>{statusText}</span>
        <button type="button" className="zorai-ghost-button" title="Quote the selected lines in the chat" onClick={() => void editorRef.current?.getAction("zorai.chat.add")?.run()} disabled={preview}>Quote selection</button>
        {previewable ? (
          <button type="button" className="zorai-ghost-button" aria-pressed={preview} onClick={() => setPreview((value) => !value)}>{preview ? "Edit" : "Preview"}</button>
        ) : null}
      </div>
      {state.conflict ? (
        <div className="zorai-cooperation__conflict" role="alert">
          <span>The agent changed this file while you were typing.</span>
          <button type="button" className="zorai-ghost-button" onClick={takeAgentVersion}>Use the agent's version</button>
          <button type="button" className="zorai-ghost-button" onClick={keepMine}>Keep mine</button>
        </div>
      ) : null}
      {state.error ? <div className="zorai-empty zorai-empty--danger">{state.error}</div> : null}
      {state.status === "loading" || (state.status === "error" && state.hash === null) ? null : preview ? (
        <div className="zorai-cooperation__preview">
          <MarkdownContent content={state.content} filePreview resolveImageSrc={(src) => resolveMarkdownImageSrc(filePath, src)} />
        </div>
      ) : (
        <div className="zorai-cooperation__editor">
          <WorkspaceCodeEditor
            value={state.content}
            path={filePath}
            language={state.language}
            onChange={change}
            onSelect={() => {}}
            onSave={save}
            onBlur={save}
            onAddToChat={addToChat}
            textareaRef={textareaRef}
            settings={settings}
            onMount={(editor) => { editorRef.current = editor; }}
          />
        </div>
      )}
    </div>
  );
}
