import { isRunActive, type AgentRun } from "@/lib/agentRuns";
import type { CodeToolbarMenuItem } from "@/zorai/features/code/CodeToolbarMenu";

export type SpawnedRunMenuActions = {
  canOpen: boolean;
  open: () => void;
  stop: ((taskId: string) => void) | null;
  copy: (text: string) => void;
  copyFull: (field: "result" | "error", preview: string) => void;
};

export function spawnedRunMenuItems(run: AgentRun, actions: SpawnedRunMenuActions): CodeToolbarMenuItem[] {
  const items: CodeToolbarMenuItem[] = [
    { key: "open", label: "Open Thread", disabled: !actions.canOpen, onSelect: actions.open },
  ];
  if (actions.stop && isRunActive(run)) {
    const stop = actions.stop;
    items.push({ key: "stop", label: "Stop Agent", danger: true, onSelect: () => stop(run.task_id) });
  }
  const copies: Array<[string, string, string | null | undefined]> = [
    ["copy-title", "Copy Title", run.title],
    ["copy-model", "Copy Model", run.model],
    ["copy-session", "Copy Session ID", run.session_id],
    ["copy-thread", "Copy Thread ID", run.thread_id],
    ["copy-result", "Copy Result", run.result],
    ["copy-error", "Copy Error", run.error ?? run.last_error],
  ];
  const fullFields: Record<string, "result" | "error"> = { "copy-result": "result", "copy-error": "error" };
  copies
    .filter(([, , value]) => Boolean(value?.trim()))
    .forEach(([key, label, value], index) => {
      const field = fullFields[key];
      items.push({ key, label, separatorBefore: index === 0, onSelect: () => field ? actions.copyFull(field, value!) : actions.copy(value!) });
    });
  return items;
}
