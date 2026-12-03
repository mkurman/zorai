import { useState } from "react";
import { createPortal } from "react-dom";

export type ProviderTestOutcome = { state: "success" | "error"; message: string };

export function providerTestSummary(name: string, outcome: ProviderTestOutcome): string {
  if (outcome.state === "success") return `${name}: connection works`;
  const detail = outcome.message.trim();
  return detail ? `${name}: test failed — ${detail}` : `${name}: test failed`;
}

export function popoverPlacement(anchor: Pick<DOMRect, "top" | "bottom" | "right">, viewportHeight: number, width = 320): { top: number; left: number; above: boolean } {
  const above = anchor.bottom + 160 > viewportHeight && anchor.top > 160;
  return {
    top: above ? anchor.top - 8 : anchor.bottom + 8,
    left: Math.max(8, anchor.right - width),
    above,
  };
}

export function ProviderTestBadge({ name, outcome }: { name: string; outcome: ProviderTestOutcome }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const ok = outcome.state === "success";
  const label = ok ? `${name} test passed` : `${name} test failed`;
  const show = (element: HTMLElement) => setAnchor(element.getBoundingClientRect());
  const placement = anchor ? popoverPlacement(anchor, window.innerHeight) : null;

  return (
    <>
      <span
        role="img"
        tabIndex={0}
        aria-label={`${label}: ${outcome.message || (ok ? "connection works" : "no details")}`}
        className={["zorai-test-badge", ok ? "zorai-test-badge--ok" : "zorai-test-badge--fail"].join(" ")}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={() => setAnchor(null)}
        onFocus={(event) => show(event.currentTarget)}
        onBlur={() => setAnchor(null)}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
          {ok ? <path d="M3.5 8.5l3 3 6-7" /> : <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />}
        </svg>
      </span>
      {placement && typeof document !== "undefined" ? createPortal(
        <div
          role="tooltip"
          className={["zorai-test-popover", ok ? "zorai-test-popover--ok" : "zorai-test-popover--fail", placement.above ? "is-above" : ""].filter(Boolean).join(" ")}
          style={{ top: placement.top, left: placement.left }}
        >
          <strong>{ok ? "Connection works" : "Test failed"}</strong>
          {outcome.message && !(ok && /^(ok|test passed)$/i.test(outcome.message.trim())) ? <p>{outcome.message}</p> : null}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
