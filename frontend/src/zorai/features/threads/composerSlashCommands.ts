import { zoraiNavItems } from "@/zorai/shell/navigation";

export type SlashCommandAction =
  | { kind: "app"; command: string }
  | { kind: "compact" }
  | { kind: "insert"; name: string }
  | { kind: "skill"; name: string };

export type SlashCommandOption = { id: string; label: string; detail: string; action: SlashCommandAction };

export type SlashQuery = { query: string; start: number; end: number };

export type InsertableCommand = { name: string; detail: string };

const MAX_OPTIONS = 12;

const app = (id: string, detail: string, command: string): SlashCommandOption => ({ id, label: `/${id}`, detail, action: { kind: "app", command } });

export const SLASH_COMMANDS: SlashCommandOption[] = [
  { id: "compact", label: "/compact", detail: "Compact this thread's context now", action: { kind: "compact" } },
  { id: "goal", label: "/goal", detail: "<prompt> · Start a goal supervised by this thread's owner", action: { kind: "insert", name: "goal" } },
  app("new", "Start a new thread", "new-surface"),
  app("participants", "Show thread participants", "thread-panel-participants"),
  app("handoff", "Hand off or return this thread", "thread-panel-handoff"),
  app("gateway", "Continue this thread on a messaging gateway", "thread-panel-gateway"),
  app("operations", "Show this thread's operations", "thread-panel-operations"),
  app("split-right", "Split the thread view to the right", "split-right"),
  app("split-down", "Split the thread view down", "split-down"),
  app("shortcuts", "Show keyboard shortcuts", "keyboard-shortcuts"),
  ...zoraiNavItems.map((item) => app(item.id, `Open ${item.label}`, `go-${item.id}`)),
];

export function slashQueryAt(text: string, caret: number): SlashQuery | null {
  const match = /(^|\s)\/([\w.:-]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { query: match[2], start: caret - match[2].length - 1, end: caret };
}

function score(name: string, query: string): number {
  const lower = name.toLowerCase();
  const needle = query.toLowerCase();
  if (lower.startsWith(needle)) return 0;
  if (lower.includes(needle)) return 1;
  return -1;
}

export function slashOptions(query: string, skillNames: string[], insertable: InsertableCommand[] = []): SlashCommandOption[] {
  const commandIds = new Set(SLASH_COMMANDS.map((command) => command.id));
  const commands = insertable
    .map((command) => ({ ...command, name: command.name.replace(/^\/+/, "") }))
    .filter((command) => command.name && !commandIds.has(command.name))
    .map((command): SlashCommandOption => ({ id: command.name, label: `/${command.name}`, detail: command.detail, action: { kind: "insert", name: command.name } }));
  for (const command of commands) commandIds.add(command.id);
  const skills = skillNames
    .filter((name) => !commandIds.has(name))
    .map((name): SlashCommandOption => ({ id: name, label: `/${name}`, detail: "Skill", action: { kind: "skill", name } }));
  return [...SLASH_COMMANDS, ...commands, ...skills]
    .map((option, order) => ({ option, order, rank: score(option.id, query) }))
    .filter((entry) => entry.rank >= 0)
    .sort((left, right) => left.rank - right.rank || left.order - right.order)
    .slice(0, MAX_OPTIONS)
    .map((entry) => entry.option);
}

export function goalPromptFrom(text: string): string | null {
  const match = /^\s*\/goal(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  return match[1]?.trim() ?? "";
}

export function skillInstruction(name: string): string {
  return `Use the "${name}" skill for this request: read it with read_skill first, then follow it.`;
}
