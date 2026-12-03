import { useEffect, useMemo } from "react";
import { getBridge } from "@/lib/bridge";
import { useAgentStore } from "@/lib/agentStore";
import type { SubAgentDefinition } from "@/lib/agentStore/types";
import { visibleItemIds, type ItemLayout } from "@/lib/itemLayout";
import { useSettingsStore } from "@/lib/settingsStore";
import { useAgentDisplayName } from "@/lib/useAgentDisplayName";
import { buildThreadAgentOptions, builtinThreadAgentOptions, type ThreadAgentOption } from "@/zorai/features/threads/threadHandoffModel";
import { RAIL_ITEM_IDS, zoraiNavItems } from "./navigation";

export type TrayMenuPayload = {
  agents: ThreadAgentOption[];
  views: Array<{ id: string; label: string }>;
};

let trayAgents: ThreadAgentOption[] = [];

export function trayAgentById(id: string): ThreadAgentOption | null {
  return trayAgents.find((agent) => agent.id === id) ?? null;
}

export function buildTrayMenuPayload(
  displayName: (name: string) => string,
  subAgents: readonly Pick<SubAgentDefinition, "id" | "name" | "enabled">[],
  railLayout: ItemLayout | undefined,
): TrayMenuPayload {
  const agents = buildThreadAgentOptions(
    builtinThreadAgentOptions(displayName),
    subAgents.filter((agent) => agent.enabled).map((agent) => ({ id: agent.id, name: agent.name })),
    null,
  );
  const views = [...visibleItemIds(RAIL_ITEM_IDS, railLayout), "settings" as const].flatMap((id) => {
    const item = zoraiNavItems.find((entry) => entry.id === id);
    return item ? [{ id: item.id, label: item.label }] : [];
  });
  return { agents, views };
}

export function useTrayMenuSync() {
  const subAgents = useAgentStore((state) => state.subAgents);
  const railLayout = useSettingsStore((state) => state.settings.railLayout);
  const displayName = useAgentDisplayName();
  const payload = useMemo(() => buildTrayMenuPayload(displayName, subAgents, railLayout), [displayName, subAgents, railLayout]);
  const key = JSON.stringify(payload);

  useEffect(() => {
    trayAgents = payload.agents;
    getBridge()?.setTrayMenu?.(payload);
  }, [key]);
}
