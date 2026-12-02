import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ComposerAttachment } from "@/components/agent-chat-panel/chat-view/types";
import { getBridge } from "@/lib/bridge";
import { preferableSkills, useSkillDocuments, useSkillLibrary } from "@/zorai/features/skills/skillLibrary";
import { handleZoraiAppCommand } from "@/zorai/shell/zoraiAppCommands";
import { removeMentionQuery } from "./composerMentions";
import { skillInstruction, slashOptions, slashQueryAt, type InsertableCommand, type SlashCommandOption, type SlashQuery } from "./composerSlashCommands";
import { requestManualCompaction } from "./threadCompactionStatus";

export function useComposerSlashCommands({ input, setInput, inputRef, daemonThreadId, addAttachment }: {
  input: string;
  setInput: (value: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  daemonThreadId: string | null;
  addAttachment: (attachment: ComposerAttachment) => void;
}) {
  const [slash, setSlash] = useState<SlashQuery | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const documents = useSkillDocuments();
  const { library } = useSkillLibrary();
  const skillNames = useMemo(() => preferableSkills(documents, library.disabled).map((skill) => skill.name), [documents, library.disabled]);
  const [ownCommands, setOwnCommands] = useState<InsertableCommand[]>([]);
  const [pluginCommands, setPluginCommands] = useState<InsertableCommand[]>([]);
  const insertable = useMemo(() => [...ownCommands, ...pluginCommands], [ownCommands, pluginCommands]);
  const menuRequested = slash !== null;
  useEffect(() => {
    if (!menuRequested) return;
    let cancelled = false;
    const bridge = getBridge();
    void (bridge?.getDataDir?.().then((dataDir) => (dataDir && bridge.commandsListDocuments ? bridge.commandsListDocuments(`${dataDir.replace(/[\\/]+$/, "")}/commands`) : [])).catch(() => []) ?? Promise.resolve([])).then((own) => {
      if (!cancelled) setOwnCommands(own.map((command) => ({ name: command.name, detail: [command.argumentHint, command.description].filter(Boolean).join(" · ") || "Command" })));
    });
    void (bridge?.pluginListCommands?.().catch(() => []) ?? Promise.resolve([])).then((plugins) => {
      if (!cancelled) setPluginCommands(plugins.map((command) => ({ name: command.command, detail: command.description || `${command.plugin_name} plugin` })));
    });
    return () => { cancelled = true; };
  }, [menuRequested]);
  const options = useMemo(() => (slash ? slashOptions(slash.query, skillNames, insertable) : []), [insertable, skillNames, slash]);
  const open = options.length > 0;
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const onInputChange = (value: string, caret: number) => {
    const next = slashQueryAt(value, caret);
    setSlash(next);
    if (next?.query !== slash?.query) setActiveIndex(0);
  };

  const pick = (option: SlashCommandOption) => {
    if (!slash) return;
    const { action } = option;
    if (action.kind === "insert") {
      const typed = `/${action.name} `;
      const next = `${input.slice(0, slash.start)}${typed}${input.slice(slash.end)}`;
      const caret = slash.start + typed.length;
      setInput(next);
      setSlash(null);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(caret, caret);
      });
      return;
    }
    const { text, caret } = removeMentionQuery(input, slash);
    setInput(text);
    setSlash(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(caret, caret);
    });
    if (action.kind === "compact") {
      void requestManualCompaction(daemonThreadId);
    } else if (action.kind === "app") {
      handleZoraiAppCommand(action.command);
    } else {
      const content = skillInstruction(action.name);
      addAttachment({ id: `skill-${action.name}-${Date.now()}`, name: `/${action.name}`, size: content.length, kind: "text", mimeType: "text/plain", textContent: content });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      setSlash(null);
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((current) => (current + step + options.length) % options.length);
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      pick(options[Math.min(activeIndex, options.length - 1)]);
      return true;
    }
    return false;
  };

  const menu = open ? (
    <ul ref={listRef} className="zorai-mention-menu" role="listbox" aria-label="Commands">
      {options.map((option, index) => (
        <li
          key={`${option.action.kind}:${option.id}`}
          data-index={index}
          role="option"
          aria-selected={index === activeIndex}
          className={index === activeIndex ? "is-active" : undefined}
          onMouseDown={(event) => {
            event.preventDefault();
            pick(option);
          }}
          onMouseEnter={() => setActiveIndex(index)}
        >
          <span className="zorai-mention-menu__kind" aria-hidden="true">/</span>
          <span className="zorai-mention-menu__label">{option.label}</span>
          <span className="zorai-mention-menu__detail">{option.detail}</span>
        </li>
      ))}
    </ul>
  ) : null;

  return { onInputChange, handleKeyDown, menu, close: () => setSlash(null) };
}
