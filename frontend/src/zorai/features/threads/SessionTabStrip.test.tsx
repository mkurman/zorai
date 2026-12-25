import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionTabStrip } from "./SessionTabStrip";

const tab = (id: string, pinned?: boolean) => ({ id, title: id, active: false, working: false, unread: false, pinned });

describe("SessionTabStrip", () => {
  it("hides the close button on pinned tabs so a pinned editor cannot be closed by accident", () => {
    const html = renderToStaticMarkup(
      <SessionTabStrip label="Open editors" tabs={[tab("a.ts", true), tab("b.ts")]} onSelect={() => undefined} onClose={() => undefined} onTogglePin={() => undefined} />,
    );
    expect(html).toContain('aria-label="Open editors"');
    expect(html).toContain('aria-label="Unpin a.ts"');
    expect(html).not.toContain('aria-label="Close a.ts"');
    expect(html).toContain('aria-label="Close b.ts"');
  });

  it("shows no pin control for session tabs, which have no pinning", () => {
    const html = renderToStaticMarkup(<SessionTabStrip tabs={[tab("s1")]} onSelect={() => undefined} onClose={() => undefined} />);
    expect(html).not.toContain("Pin s1");
    expect(html).toContain('aria-label="Open sessions"');
  });

  it("joins the tabs of chats shown together and leaves the others separate", () => {
    const split = (id: string) => ({ ...tab(id), group: "a" });
    const html = renderToStaticMarkup(<SessionTabStrip tabs={[tab("x"), split("a"), split("b")]} onSelect={() => undefined} onClose={() => undefined} />);
    expect(html).toMatch(/is-grouped is-group-start[^"]*"[^>]*title="a"/);
    expect(html).toMatch(/is-grouped is-group-end[^"]*"[^>]*title="b"/);
    expect(html).toContain('class="zorai-session-tab" title="x"');
  });

  it("folds a group down to the focused chat but never hides one that is waiting for you", () => {
    const split = (id: string, extra = {}) => ({ ...tab(id), group: "a", ...extra });
    const html = renderToStaticMarkup(
      <SessionTabStrip tabs={[split("a"), split("b", { active: true }), split("c", { needsAction: true })]} onSelect={() => undefined} onClose={() => undefined} />,
    );
    expect(html.match(/is-folded/g)).toHaveLength(1);
    expect(html).toMatch(/is-folded"[^>]*title="a"/);
    expect(html).toContain(">+1</span>");
  });

  it("keeps the group unfolded while its right-click menu is up, so the menu does not point at a folded tab", () => {
    const split = (id: string) => ({ ...tab(id), group: "a" });
    const html = renderToStaticMarkup(<SessionTabStrip tabs={[split("a"), split("b"), tab("x")]} menuTabId="b" onSelect={() => undefined} onClose={() => undefined} />);
    expect(html).toContain("is-unfolded");
    const elsewhere = renderToStaticMarkup(<SessionTabStrip tabs={[split("a"), split("b"), tab("x")]} menuTabId="x" onSelect={() => undefined} onClose={() => undefined} />);
    expect(elsewhere).not.toContain("is-unfolded");
  });

  it("folds and locks each group on its own", () => {
    const split = (id: string, group: string, groupLocked = false) => ({ ...tab(id), group, groupLocked });
    const html = renderToStaticMarkup(<SessionTabStrip tabs={[split("a", "a", true), split("b", "a", true), split("x", "x"), split("y", "x")]} menuTabId="y" onToggleGroupLock={() => undefined} onSelect={() => undefined} onClose={() => undefined} />);
    expect(html.match(/is-group-start/g)).toHaveLength(2);
    expect(html.match(/is-unfolded/g)).toHaveLength(2);
    expect(html).toMatch(/is-unfolded[^"]*" title="x"/);
    expect(html.match(/aria-label="Unlock group"/g)).toHaveLength(2);
    expect(html.match(/aria-label="Lock group"/g)).toHaveLength(2);
  });

  it("puts the group lock last, after the final chat's close button", () => {
    const split = (id: string, active = false) => ({ ...tab(id), group: "a", active });
    const html = renderToStaticMarkup(<SessionTabStrip tabs={[split("a", true), split("b")]} onToggleGroupLock={() => undefined} onSelect={() => undefined} onClose={() => undefined} />);
    expect(html.lastIndexOf('aria-label="Lock group"')).toBeGreaterThan(html.indexOf('aria-label="Close b"'));
  });
});
