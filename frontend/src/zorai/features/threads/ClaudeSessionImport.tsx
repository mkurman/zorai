import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { getBridge } from "@/lib/bridge";
import { pushToast } from "@/lib/toastStore";
import { ZORAI_THREAD_LIST_REFRESH_EVENT } from "@/zorai/shell/zoraiNavigationEvents";

export type ClaudeSession = { session_id: string; title: string; project: string; updated_at: number; message_count: number; status: "new" | "imported" | "updated"; resumable?: boolean };
export type SessionStatusFilter = "all" | "new" | "updated" | "imported";
export type SessionRangeFilter = "1" | "7" | "30" | "all";

export type ImportSource = "claude-code" | "antigravity";

const DAY_MS = 86_400_000;
const APP_ONLY_WARNING = "Antigravity app conversation: the CLI can't resume it. After import, your next message compacts this history into a recap and starts a new Antigravity session.";
const SOURCES: Record<ImportSource, { prefix: string; provider: string; label: string }> = {
  "claude-code": { prefix: "thread_claude_", provider: "claude-code-cli", label: "Claude Code" },
  antigravity: { prefix: "thread_antigravity_", provider: "antigravity-cli", label: "Antigravity" },
};

export function importedSession(threadId: string | null | undefined): { source: ImportSource; sessionId: string } | null {
  for (const [source, { prefix }] of Object.entries(SOURCES) as Array<[ImportSource, { prefix: string }]>) {
    if (threadId?.startsWith(prefix)) return { source, sessionId: threadId.slice(prefix.length) };
  }
  return null;
}

export function personaImportSource(persona: { id: string } | null, subAgents: Array<{ id: string; provider?: string }>, mainProvider: string | undefined, conciergeProvider: string | undefined): ImportSource | null {
  if (!persona) return null;
  const provider = persona.id === "swarog" ? mainProvider
    : persona.id === "rarog" ? conciergeProvider
      : subAgents.find((agent) => agent.id.toLowerCase() === persona.id.toLowerCase())?.provider;
  return (Object.keys(SOURCES) as ImportSource[]).find((source) => SOURCES[source].provider === provider) ?? null;
}

export function projectName(project: string): string {
  return project.split(/[\\/]/).filter(Boolean).pop() ?? project;
}

export function filterClaudeSessions(sessions: ClaudeSession[], query: string, status: SessionStatusFilter, range: SessionRangeFilter, project: string, now: number): ClaudeSession[] {
  const needle = query.trim().toLowerCase();
  const since = range === "all" ? 0 : now - Number(range) * DAY_MS;
  return sessions.filter((session) => (status === "all" || session.status === status)
    && session.updated_at >= since
    && (!project || session.project === project)
    && (!needle || `${session.title} ${session.project}`.toLowerCase().includes(needle)));
}

async function runImport(source: ImportSource, agentId: string, sessionIds: string[]) {
  const result = await getBridge()?.agentImportExternalSessions?.(source, agentId, sessionIds);
  if (!result || result.error) throw new Error(result?.error || "Import is not available.");
  if ((result.failed ?? 0) > 0 && !(result.imported ?? 0) && !(result.updated ?? 0) && !(result.unchanged ?? 0)) {
    throw new Error(`Could not read ${result.failed === 1 ? "that session" : `${result.failed} sessions`}. Details are in the daemon log.`);
  }
  window.dispatchEvent(new Event(ZORAI_THREAD_LIST_REFRESH_EVENT));
  return result;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ClaudeSessionImportModal({ source, persona, onClose }: { source: ImportSource; persona: { id: string; name: string }; onClose: () => void }) {
  const label = SOURCES[source].label;
  const [sessions, setSessions] = useState<ClaudeSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<SessionStatusFilter>("all");
  const [range, setRange] = useState<SessionRangeFilter>("7");
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getBridge()?.agentListExternalSessions?.(source).then((result) => {
      if (cancelled) return;
      if (result?.error) setError(result.error);
      else setSessions(result?.sessions ?? []);
    });
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { cancelled = true; window.removeEventListener("keydown", onKey); };
  }, [onClose, source]);

  const projects = useMemo(() => [...new Set((sessions ?? []).map((session) => session.project).filter(Boolean))].sort(), [sessions]);
  const visible = useMemo(() => filterClaudeSessions(sessions ?? [], query, status, range, project, Date.now()), [project, query, range, sessions, status]);
  const selectable = visible.filter((session) => session.status !== "imported");
  const allSelected = selectable.length > 0 && selectable.every((session) => selected.has(session.session_id));
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const importSelected = async () => {
    setBusy(true);
    try {
      const result = await runImport(source, persona.id, [...selected]);
      pushToast(`Imported ${result.imported ?? 0}, updated ${result.updated ?? 0} ${label} session${(result.imported ?? 0) + (result.updated ?? 0) === 1 ? "" : "s"} for ${persona.name}.${result.failed ? ` ${result.failed} could not be read.` : ""}`, result.failed ? "error" : "success");
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="zorai-cc-import__backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="zorai-cc-import" role="dialog" aria-modal="true" aria-label={`Import ${label} sessions`}>
        <header>
          <div>
            <h2>Import {label} sessions</h2>
            <p>Imported threads are pinned to {persona.name} and continue the same {label} session.</p>
          </div>
          <button type="button" className="zorai-cc-import__close" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="zorai-cc-import__filters">
          <input className="zorai-input" autoFocus value={query} placeholder="Search sessions" aria-label="Search sessions" onChange={(event) => setQuery(event.target.value)} />
          <select className="zorai-input" value={range} aria-label="Date range" onChange={(event) => setRange(event.target.value as SessionRangeFilter)}>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="all">Any time</option>
          </select>
          <select className="zorai-input" value={status} aria-label="Status" onChange={(event) => setStatus(event.target.value as SessionStatusFilter)}>
            <option value="all">All</option>
            <option value="new">Not imported</option>
            <option value="updated">Has new messages</option>
            <option value="imported">Up to date</option>
          </select>
          <select className="zorai-input" value={project} aria-label="Project" onChange={(event) => setProject(event.target.value)}>
            <option value="">All projects</option>
            {projects.map((item) => <option key={item} value={item} title={item}>{projectName(item)}</option>)}
          </select>
        </div>
        <label className="zorai-cc-import__select-all">
          <input type="checkbox" checked={allSelected} disabled={selectable.length === 0} onChange={() => setSelected((current) => {
            const next = new Set(current);
            for (const session of selectable) { if (allSelected) next.delete(session.session_id); else next.add(session.session_id); }
            return next;
          })} />
          Select all in range ({selectable.length})
        </label>
        <div className="zorai-cc-import__list" role="listbox" aria-multiselectable="true">
          {error ? <p className="zorai-cc-import__empty is-error">{error}</p>
            : sessions === null ? <p className="zorai-cc-import__empty">Reading {label} sessions…</p>
              : visible.length === 0 ? <p className="zorai-cc-import__empty">No sessions match.</p>
                : visible.map((session) => {
                  const checked = selected.has(session.session_id);
                  const done = session.status === "imported";
                  const appOnly = session.resumable === false;
                  return (
                    <button type="button" role="option" aria-selected={checked} key={session.session_id} disabled={done} className={["zorai-cc-import__row", checked ? "is-selected" : "", done ? "is-done" : "", appOnly ? "is-muted" : ""].filter(Boolean).join(" ")} onClick={() => toggle(session.session_id)}>
                      <span className="zorai-cc-import__radio" aria-hidden="true" />
                      <span className="zorai-cc-import__title">
                        <strong>
                          {appOnly ? <span className="zorai-cc-import__warn" role="img" aria-label="Can't be resumed" title={APP_ONLY_WARNING}>⚠</span> : null}
                          {session.title}
                        </strong>
                        <small title={session.project}>{projectName(session.project)}{appOnly ? " · app conversation, starts a new session" : ""}{session.status === "updated" ? " · new messages" : done ? " · imported" : ""}</small>
                      </span>
                      <span className="zorai-cc-import__date">{formatDate(session.updated_at)}</span>
                      {session.message_count > 0 ? <span className="zorai-cc-import__count" title="Messages">{session.message_count}</span> : null}
                    </button>
                  );
                })}
        </div>
        <footer>
          <button type="button" className="zorai-ghost-button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="zorai-primary-button" disabled={busy || selected.size === 0} onClick={() => void importSelected()}>{busy ? "Importing…" : `Import ${selected.size || ""}`.trim()}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export function importSourceLabel(source: ImportSource): string {
  return SOURCES[source].label;
}

export function ClaudeImportButton({ source, persona }: { source: ImportSource; persona: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  const label = SOURCES[source].label;
  return <>
    <button type="button" className="zorai-thread-group-label__action" title={`Import ${label} sessions for ${persona.name}`} aria-label={`Import ${label} sessions`} onClick={() => setOpen(true)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
    </button>
    {open ? <ClaudeSessionImportModal source={source} persona={persona} onClose={() => setOpen(false)} /> : null}
  </>;
}

export function ClaudeSessionRefreshButton({ source, sessionId, title }: { source: ImportSource; sessionId: string; title: string }) {
  const [busy, setBusy] = useState(false);
  const label = SOURCES[source].label;
  return (
    <button type="button" className="zorai-thread-row__action" disabled={busy} aria-label={`Refresh ${title} from ${label}`} title={`Pull new messages from ${label}`} onClick={async (event) => {
      event.stopPropagation();
      setBusy(true);
      try {
        const result = await runImport(source, "", [sessionId]);
        pushToast(result.updated ? `Pulled new messages into “${title}”.` : `“${title}” is already up to date.`, "info");
      } catch (reason) {
        pushToast(reason instanceof Error ? reason.message : String(reason), "error");
      } finally {
        setBusy(false);
      }
    }}>
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={busy ? "zorai-spin" : undefined}><path d="M20 7v5h-5M4 17v-5h5M6.1 8a7 7 0 0 1 11.3-2L20 8M4 16l2.6 2a7 7 0 0 0 11.3-2" /></svg>
    </button>
  );
}
