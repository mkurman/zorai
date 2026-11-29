import { describe, expect, it } from "vitest";
import { normalizeAgentSettingsFromSource } from "../../lib/agentStore/settings";
import { spawnAllowed, toggleSpawnAllowed } from "./SubAgentSpawnPolicy";

describe("sub-agent spawn policy", () => {
  it("keeps Antigravity out of spawned sub-agents until the operator allows it, since Google forbids third-party subagents", () => {
    const settings = normalizeAgentSettingsFromSource({});
    expect(spawnAllowed(settings.subagent_disallowed_providers, "antigravity-cli")).toBe(false);
    expect(spawnAllowed(settings.subagent_disallowed_providers, "openai")).toBe(true);
  });

  it("remembers an operator who cleared the list instead of re-blocking Antigravity on load", () => {
    const settings = normalizeAgentSettingsFromSource({ subagent_disallowed_providers: [] });
    expect(settings.subagent_disallowed_providers).toEqual([]);
  });

  it("toggles a provider in and out of the disallowed list", () => {
    const blocked = toggleSpawnAllowed([], "Antigravity-CLI");
    expect(spawnAllowed(blocked, "antigravity-cli")).toBe(false);
    expect(toggleSpawnAllowed(blocked, "antigravity-cli")).toEqual([]);
  });
});
