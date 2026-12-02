import { useCallback, useId, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Presence } from "@/components/Presence";
import { formatRunStatus, runStatusColor, type AgentRun } from "@/lib/agentRuns";
import { getBridge } from "@/lib/bridge";
import type { SpawnedAgentTree, SpawnedAgentTreeNode } from "@/lib/spawnedAgentTree";
import { CodeContextMenu } from "@/zorai/features/code/CodeToolbarMenu";
import { spawnedRunMenuItems } from "./spawnedRunMenu";

type RunContextMenuHandler = (run: AgentRun, event: MouseEvent) => void;

export function SpawnedContext({
  tree,
  selectedDaemonThreadId,
  canGoBackThread,
  threadNavigationDepth,
  backThreadTitle,
  canOpenSpawnedThread,
  openSpawnedThread,
  goBackThread,
  compact = false,
}: {
  tree: SpawnedAgentTree<AgentRun> | null;
  selectedDaemonThreadId: string | null;
  canGoBackThread: boolean;
  threadNavigationDepth: number;
  backThreadTitle: string | null;
  canOpenSpawnedThread: (run: AgentRun) => boolean;
  openSpawnedThread: (run: AgentRun) => Promise<boolean>;
  goBackThread: () => void;
  compact?: boolean;
}) {
  const backLabel = backThreadTitle ? `Back to ${backThreadTitle}` : "Back";
  const [runMenu, setRunMenu] = useState<{ run: AgentRun; x: number; y: number } | null>(null);
  const closeRunMenu = useCallback(() => setRunMenu(null), []);
  const openRunMenu: RunContextMenuHandler = (run, event) => {
    event.preventDefault();
    event.stopPropagation();
    setRunMenu({ run, x: event.clientX, y: event.clientY });
  };
  const runMenuItems = (run: AgentRun) => {
    const bridge = getBridge();
    return spawnedRunMenuItems(run, {
      canOpen: canOpenSpawnedThread(run),
      open: () => void openSpawnedThread(run),
      stop: bridge?.agentCancelTask ? (taskId) => void bridge.agentCancelTask?.(taskId) : null,
      copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
      copyFull: (field, preview) => void copyFullRunText(run.id, field, preview),
    });
  };

  return (
    <section className={compact ? "zorai-spawned-context zorai-spawned-context--compact" : "zorai-spawned-context"}>
      {compact ? null : <div className="zorai-spawned-context__header">
        <div>
          <div className="zorai-section-label">Spawned Agents</div>
          <span>{threadNavigationDepth > 0 ? `${threadNavigationDepth} hop history` : "Child work for this thread"}</span>
        </div>
        <button type="button" className="zorai-ghost-button" disabled={!canGoBackThread} onClick={canGoBackThread ? goBackThread : undefined}>
          {backLabel}
        </button>
      </div>}
      <div className="zorai-spawned-context__list">
        {!tree ? <div className="zorai-empty">No spawned agents for this thread yet.</div> : null}
        {tree?.anchor ? (
          <SpawnedContextNode
            node={tree.anchor}
            depth={0}
            selectedDaemonThreadId={selectedDaemonThreadId}
            canOpenSpawnedThread={canOpenSpawnedThread}
            openSpawnedThread={openSpawnedThread}
            compact={compact}
            onRunContextMenu={openRunMenu}
          />
        ) : null}
        {tree?.roots.map((root) => (
          <SpawnedContextNode
            key={root.item.id}
            node={root}
            depth={0}
            selectedDaemonThreadId={selectedDaemonThreadId}
            canOpenSpawnedThread={canOpenSpawnedThread}
            openSpawnedThread={openSpawnedThread}
            compact={compact}
            onRunContextMenu={openRunMenu}
          />
        ))}
      </div>
      <Presence value={runMenu}>{(menu) => <CodeContextMenu x={menu.x} y={menu.y} label={`Actions for ${spawnedRunHeading(menu.run.title).label}`} items={runMenuItems(menu.run)} onClose={closeRunMenu} />}</Presence>
    </section>
  );
}

async function copyFullRunText(runId: string, field: "result" | "error", preview: string) {
  const detail = await Promise.resolve(getBridge()?.agentGetRun?.(runId)).catch(() => null) as Partial<AgentRun> | null | undefined;
  const full = field === "result" ? detail?.result : detail?.error ?? detail?.last_error;
  await navigator.clipboard?.writeText(full?.trim() ? full : preview).catch(() => undefined);
}

function spawnedRuntimeLabel(run: AgentRun): string | null {
  const provider = run.provider?.trim();
  const model = run.model?.trim();
  const effort = run.reasoning_effort?.trim();
  const parts = [provider, model, effort ? `effort: ${effort}` : ""].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function spawnedRunHeading(title: string): { label: string; detail: string | null } {
  const match = /^\[([^\]]+)\]\s*([\s\S]*)$/.exec(title.trim());
  if (!match) return { label: title, detail: null };
  return { label: match[1].trim(), detail: match[2].trim() || null };
}

function SpawnedRunInfo({ label, detail }: { label: string; detail: string }) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const popoverId = useId();

  const show = () => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    const above = rect.bottom > window.innerHeight * 0.6;
    setPopoverStyle(above
      ? { left, width, top: rect.top - 6, transform: "translateY(-100%)" }
      : { left, width, top: rect.bottom + 6 });
  };
  const hide = () => setPopoverStyle(null);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="zorai-spawned-card__info"
        aria-label={`About ${label}`}
        aria-describedby={popoverStyle ? popoverId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        i
      </button>
      {popoverStyle ? createPortal(
        <div id={popoverId} role="tooltip" className="zorai-spawned-card__popover" style={popoverStyle}>{detail}</div>,
        document.body,
      ) : null}
    </>
  );
}

function SpawnedContextNode({
  node,
  depth,
  selectedDaemonThreadId,
  canOpenSpawnedThread,
  openSpawnedThread,
  compact,
  onRunContextMenu,
}: {
  node: SpawnedAgentTreeNode<AgentRun>;
  depth: number;
  selectedDaemonThreadId: string | null;
  canOpenSpawnedThread: (run: AgentRun) => boolean;
  openSpawnedThread: (run: AgentRun) => Promise<boolean>;
  compact: boolean;
  onRunContextMenu: RunContextMenuHandler;
}) {
  const run = node.item;
  const canOpen = canOpenSpawnedThread(run);
  const selected = Boolean(run.thread_id && run.thread_id === selectedDaemonThreadId);
  const runtimeLabel = spawnedRuntimeLabel(run);
  const heading = spawnedRunHeading(run.title);

  const children = node.children.map((child) => (
    <SpawnedContextNode
      key={child.item.id}
      node={child}
      depth={depth + 1}
      selectedDaemonThreadId={selectedDaemonThreadId}
      canOpenSpawnedThread={canOpenSpawnedThread}
      openSpawnedThread={openSpawnedThread}
      compact={compact}
      onRunContextMenu={onRunContextMenu}
    />
  ));

  if (compact) {
    return (
      <>
        <button
          type="button"
          className={selected ? "zorai-spawned-row is-active" : "zorai-spawned-row"}
          style={{ paddingLeft: 8 + depth * 12 }}
          disabled={!canOpen}
          title={[run.title, runtimeLabel, formatRunStatus(run)].filter(Boolean).join("\n")}
          onClick={canOpen ? () => void openSpawnedThread(run) : undefined}
          onContextMenu={(event) => onRunContextMenu(run, event)}
        >
          <span className="zorai-spawned-row__dot" style={{ background: runStatusColor(run.status) }} aria-hidden="true" />
          <span className="zorai-spawned-row__title">{heading.label}</span>
          {run.model ? <span className="zorai-spawned-row__model">{run.model}</span> : null}
          <span className="zorai-spawned-row__status" style={{ color: runStatusColor(run.status) }}>{formatRunStatus(run)}</span>
        </button>
        {children}
      </>
    );
  }

  return (
    <div className="zorai-spawned-node" style={{ marginLeft: depth > 0 ? 10 : 0 }}>
      <article className={selected ? "zorai-spawned-card zorai-spawned-card--active" : "zorai-spawned-card"} onContextMenu={(event) => onRunContextMenu(run, event)}>
        <div>
          <div className="zorai-spawned-card__heading">
            <strong>{heading.label}</strong>
            {heading.detail ? (
              <SpawnedRunInfo label={heading.label} detail={heading.detail} />
            ) : null}
          </div>
          {runtimeLabel ? <span className="zorai-spawned-card__runtime-label">{runtimeLabel}</span> : null}
          <span className="zorai-spawned-card__session-id">{run.session_id}</span>
        </div>
        <div className="zorai-spawned-card__footer">
          <span style={{ color: runStatusColor(run.status) }}>{formatRunStatus(run)}</span>
          <button type="button" className="zorai-ghost-button" disabled={!canOpen} onClick={canOpen ? () => void openSpawnedThread(run) : undefined}>
            Open
          </button>
        </div>
      </article>
      {children}
    </div>
  );
}
