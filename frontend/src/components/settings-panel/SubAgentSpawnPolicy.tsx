import { useAgentStore } from "../../lib/agentStore";
import type { ProviderAuthState } from "../../lib/agentStore";

export function spawnAllowed(disallowed: readonly string[], providerId: string): boolean {
    return !disallowed.some((id) => id.toLowerCase() === providerId.toLowerCase());
}

export function toggleSpawnAllowed(disallowed: readonly string[], providerId: string): string[] {
    return spawnAllowed(disallowed, providerId)
        ? [...disallowed, providerId]
        : disallowed.filter((id) => id.toLowerCase() !== providerId.toLowerCase());
}

export function SubAgentSpawnSwitch({ providerId, providerName }: { providerId: string; providerName: string }) {
    const disallowed = useAgentStore((s) => s.agentSettings.subagent_disallowed_providers);
    const updateAgentSetting = useAgentStore((s) => s.updateAgentSetting);
    const allowed = spawnAllowed(disallowed, providerId);
    return (
        <button
            type="button"
            className={["zorai-switch", allowed ? "zorai-switch--on" : ""].filter(Boolean).join(" ")}
            aria-pressed={allowed}
            aria-label={`${allowed ? "Disallow" : "Allow"} ${providerName} as a spawned sub-agent`}
            title={allowed ? "Allowed as a spawned sub-agent" : "Not allowed as a spawned sub-agent"}
            onClick={() => updateAgentSetting("subagent_disallowed_providers", toggleSpawnAllowed(disallowed, providerId))}
        >
            <span />
        </button>
    );
}

export function SubAgentSpawnPolicy({ providers }: { providers: ProviderAuthState[] }) {
    if (providers.length === 0) return null;

    return (
        <section className="zorai-subagents__spawn-policy" aria-label="Spawning">
            <h3>Spawning</h3>
            <p className="zorai-subagents__empty">
                Providers switched off here never run spawned sub-agents, whether picked by a sub-agent or named directly by an agent.
            </p>
            {providers.map((provider) => (
                <div key={provider.provider_id} className="zorai-subagents__row">
                    <span>{provider.provider_name || provider.provider_id}</span>
                    <SubAgentSpawnSwitch providerId={provider.provider_id} providerName={provider.provider_name || provider.provider_id} />
                </div>
            ))}
        </section>
    );
}
