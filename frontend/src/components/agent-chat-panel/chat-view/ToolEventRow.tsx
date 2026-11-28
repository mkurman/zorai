import { memo, useEffect, useMemo, useRef, useState } from "react";
import { buildToolReviewPresentation, isRoutineToolReview } from "../toolReviewPresentation";
import type { ToolEventGroup } from "./types";
import { getToolDiffPresentation, ToolDiffView } from "./toolDiffPresentation";
import { ToolStatusIcon } from "./ToolStatusIcon";
import { extractToolArtifacts } from "./toolArtifacts";
import { ToolArtifactChips } from "./ToolArtifactChips";
import { parseToolSandbox } from "./toolSandbox";
import {
  getToolFileTarget,
  getToolStructuredFields,
  ToolFileTargetView,
  ToolStructuredValueView,
} from "./toolValuePresentation";
import { usePresence } from "@/hooks/usePresence";
import { useToolRevealStore } from "./toolRevealStore";
import { humanizeToolName, toolIntentLabel } from "./activityPreview";

export function ToolEventRow({ group }: { group: ToolEventGroup }) {
  const [collapsed, setCollapsed] = useState(true);
  const presence = usePresence(!collapsed);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [revealed, setRevealed] = useState(false);
  const revealNonce = useToolRevealStore((state) => (state.key === group.key ? state.nonce : 0));
  useEffect(() => {
    if (!revealNonce) return;
    setCollapsed(false);
    setRevealed(true);
    const frame = window.requestAnimationFrame(() => rowRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }));
    const timer = window.setTimeout(() => {
      setRevealed(false);
      useToolRevealStore.getState().clear(group.key);
    }, 1800);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [group.key, revealNonce]);
  const sandbox = useMemo(() => parseToolSandbox(group.resultContent), [group.resultContent]);
  const resultContent = sandbox ? sandbox.body : group.resultContent;
  const artifacts = useMemo(
    () => extractToolArtifacts(group.toolArguments, resultContent),
    [resultContent, group.toolArguments],
  );
  const statusLabel = group.status.toUpperCase();
  const reviewPresentation = useMemo(
    () => (isRoutineToolReview(group.welesReview) ? null : buildToolReviewPresentation(group.welesReview)),
    [group.welesReview],
  );
  const details = useMemo(
    () => (!presence.mounted ? null : expandedToolDetails(group.toolName, group.toolArguments, resultContent)),
    [presence.mounted, group.toolName, group.toolArguments, resultContent],
  );
  const reviewToneClass = reviewPresentation?.tone === "blocked"
    ? "acp-tool-review--blocked"
    : "acp-tool-review--flagged";

  const toolName = useMemo(() => humanizeToolName(group.toolName), [group.toolName]);
  const intent = useMemo(() => toolIntentLabel(group.toolArguments, group.toolName ?? ""), [group.toolArguments, group.toolName]);

  return (
    <div ref={rowRef} className={revealed ? "acp-tool-row acp-tool-row--revealed" : "acp-tool-row"}>
      <div className="acp-tool-row__header">
        <button
          type="button"
          aria-expanded={!collapsed}
          className="acp-tool-row__toggle"
          onClick={() => setCollapsed((prev) => !prev)}
        >
          <span className={collapsed ? "acp-tool-row__caret zorai-motion-caret" : "acp-tool-row__caret zorai-motion-caret is-open"}>▶</span>
          <span className="acp-tool-row__name" title={intent ? toolName : undefined}>{intent || toolName}</span>
        </button>
        <div className="acp-tool-row__status">
          {sandbox ? (
            <span className="acp-tool-row__badge acp-tool-row__badge--status" title={`Ran in sandbox (${sandbox.label})`}>
              <svg className="acp-tool-status-icon" width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={`Ran in sandbox (${sandbox.label})`}>
                <path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z" />
              </svg>
            </span>
          ) : null}
          {reviewPresentation && (
            <span className="acp-tool-row__badge">
              {reviewPresentation.badgeLabel === "Blocked" ? "blocked" : null}
            </span>
          )}
          {group.status === "done" ? null : (
            <span
              className="acp-tool-row__badge acp-tool-row__badge--status"
              data-status={group.status}
              title={statusLabel.toLowerCase()}
            >
              <ToolStatusIcon status={group.status} />
            </span>
          )}
        </div>
      </div>

      {presence.mounted && (
        <div data-closing={presence.closing || undefined} className="acp-tool-row__body zorai-reveal">
          {reviewPresentation && (
            <div className={`acp-tool-review ${reviewToneClass}`}>
              <span className="acp-tool-review__title">{reviewPresentation.badgeLabel}</span>
              {reviewPresentation.overrideLabel && (
                <span className="acp-tool-review__tag">{reviewPresentation.overrideLabel}</span>
              )}
              {reviewPresentation.degradedLabel && (
                <span className="acp-tool-review__tag">{reviewPresentation.degradedLabel}</span>
              )}
              {reviewPresentation.auditLabel && (
                <span className="acp-tool-review__audit">{reviewPresentation.auditLabel}</span>
              )}
              {reviewPresentation.reasonText && (
                <span className="acp-tool-review__reason">{reviewPresentation.reasonText}</span>
              )}
            </div>
          )}

          {artifacts.length > 0 ? (
            <ToolArtifactChips artifacts={artifacts} createdAt={group.createdAt} />
          ) : null}

          {details?.fileTarget ? (
            <ToolFileTargetView label="file" path={details.fileTarget.path} summaryText={resultContent} />
          ) : details?.toolDiff ? (
            <ToolDiffView sections={details.toolDiff} />
          ) : details?.structuredArgDetails ? (
            <ToolStructuredValueView label="args" fields={details.structuredArgDetails} />
          ) : details?.formattedArguments ? (
            <div>
              <div className="acp-field-label">args</div>
              <pre className="acp-pre">{details.formattedArguments}</pre>
            </div>
          ) : null}

          {details && !details.fileTarget && details.structuredResult ? (
            <ToolStructuredValueView label="result" fields={details.structuredResult} />
          ) : details && !details.fileTarget && resultContent ? (
            <div>
              <div className="acp-field-label">result</div>
              <div className="acp-tool-result">{resultContent}</div>
            </div>
          ) : null}

          <div className="acp-tool-row__footer">
            <button
              type="button"
              className="acp-btn acp-btn--ghost"
              onClick={() => setCollapsed(true)}
            >
              Collapse
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function sameToolEventGroup(prev: ToolEventGroup, next: ToolEventGroup): boolean {
  return prev.toolCallId === next.toolCallId
    && prev.toolName === next.toolName
    && prev.toolArguments === next.toolArguments
    && prev.resultContent === next.resultContent
    && prev.status === next.status
    && prev.createdAt === next.createdAt
    && prev.completedAt === next.completedAt
    && prev.welesReview === next.welesReview
    && prev.key === next.key;
}

function expandedToolDetails(toolName: string, toolArguments: string, resultContent: string) {
  const toolDiff = toolArguments
    ? getToolDiffPresentation(toolName, toolArguments)
    : null;
  const fileTarget = toolArguments
    ? getToolFileTarget(toolName, toolArguments)
    : null;
  const structuredArgs = toolArguments
    ? getToolStructuredFields(toolName, toolArguments, "arguments")
    : null;
  const visibleArgs = structuredArgs?.filter((field) => field.key !== "intent" && !(fileTarget && field.key === "path"));
  const structuredArgDetails = visibleArgs && visibleArgs.length > 0 ? visibleArgs : null;
  const structuredResult = resultContent
    ? getToolStructuredFields(toolName, resultContent, "result")
    : null;
  const formattedArguments = !fileTarget && !toolDiff && !structuredArgs && toolArguments
    ? formatToolJson(toolArguments)
    : null;
  return { toolDiff, fileTarget, structuredArgDetails, structuredResult, formattedArguments };
}

function formatToolJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * Memoized tool row: `buildDisplayItems` returns fresh group objects on every
 * rebuild, but groups for completed tool calls are content-stable, so compare
 * by value instead of identity. Body JSON is parsed only after the row is expanded.
 */
export const MemoizedToolEventRow = memo(ToolEventRow, (prev, next) =>
  sameToolEventGroup(prev.group, next.group),
);
