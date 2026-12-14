import { useEffect, useRef, useState, type ReactNode } from "react";

export type NewThreadAgent = { id: string; name: string; label: string };

export function NewThreadSplitButton({ icon, current, agents, onStart }: {
  icon: ReactNode;
  current: NewThreadAgent;
  agents: NewThreadAgent[];
  onStart: (agent: NewThreadAgent) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const start = (agent: NewThreadAgent) => {
    setMenuOpen(false);
    onStart(agent);
  };

  return (
    <div ref={rootRef} className="zorai-rail-new-thread-split">
      <button type="button" className="zorai-rail-new-thread" onClick={() => start(current)}>
        {icon}
        New thread
      </button>
      <button
        type="button"
        className="zorai-rail-new-thread zorai-rail-new-thread__toggle"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label="New thread options"
        title="New thread options"
        onClick={() => {
          setAgentsOpen(false);
          setMenuOpen((open) => !open);
        }}
      >
        ▾
      </button>
      {menuOpen ? (
        <div className="zorai-rail-new-thread-menu" role="menu">
          <button type="button" role="menuitem" className="zorai-rail-new-thread-menu__item" onClick={() => start(current)}>
            Start new as {current.label}
          </button>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={agentsOpen}
            className="zorai-rail-new-thread-menu__item zorai-rail-new-thread-menu__item--submenu"
            onClick={() => setAgentsOpen((open) => !open)}
          >
            <span>Start new as</span>
            <span aria-hidden="true">{agentsOpen ? "▾" : "▸"}</span>
          </button>
          {agentsOpen ? (
            <div className="zorai-rail-new-thread-menu__agents" role="menu" aria-label="Start new as">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  role="menuitem"
                  className="zorai-rail-new-thread-menu__item"
                  onClick={() => start(agent)}
                >
                  {agent.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
