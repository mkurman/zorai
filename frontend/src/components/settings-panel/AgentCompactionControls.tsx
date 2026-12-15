import type { ComponentType, ReactNode } from "react";
import { useAgentStore } from "../../lib/agentStore";
import type { AgentCompactionOverride, AgentProviderId, CompactionStrategy } from "../../lib/agentStore";
import { selectableProviderAuthStates } from "./agentTabHelpers";
import { ModelSelector, inputStyle } from "./shared";

const STRATEGY_OPTIONS: ReadonlyArray<readonly [CompactionStrategy, string]> = [
    ["heuristic", "Heuristic"],
    ["weles", "WELES"],
    ["custom_model", "Custom model"],
    ["thread_model", "Thread's own model"],
];

const EFFORT_OPTIONS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function normalizeAgentCompactionOverride(value: AgentCompactionOverride): AgentCompactionOverride | undefined {
    const normalized: AgentCompactionOverride = {};
    if (value.strategy) normalized.strategy = value.strategy;
    if (value.provider) normalized.provider = value.provider;
    if (value.model) normalized.model = value.model;
    if (value.reasoning_effort) normalized.reasoning_effort = value.reasoning_effort;
    return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function AgentCompactionControls({ label, value, systemStrategy, onChange, Row, variant }: {
    label: string;
    value: AgentCompactionOverride | null | undefined;
    systemStrategy: CompactionStrategy;
    onChange: (value: AgentCompactionOverride | undefined) => void;
    Row: ComponentType<{ label: string; children: ReactNode }>;
    variant: "settings" | "editor";
}) {
    const controlProps = variant === "settings" ? { style: inputStyle } : { className: "zorai-input" };
    const providerAuthStates = useAgentStore((s) => s.providerAuthStates);
    const providers = selectableProviderAuthStates(providerAuthStates);
    const current = value ?? {};
    const effectiveStrategy = current.strategy ?? systemStrategy;
    const usesModel = effectiveStrategy === "weles" || effectiveStrategy === "custom_model";
    const update = (patch: AgentCompactionOverride) => onChange(normalizeAgentCompactionOverride({ ...current, ...patch }));

    return (
        <>
            <Row label={label}>
                <select
                    {...controlProps}
                    value={current.strategy ?? ""}
                    onChange={(e) => update({ strategy: (e.target.value || undefined) as CompactionStrategy | undefined })}
                >
                    <option value="">Inherit system setting</option>
                    {STRATEGY_OPTIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
            </Row>
            {usesModel ? (
                <>
                    <Row label={`${label} Provider`}>
                        <select
                            {...controlProps}
                            value={current.provider ?? ""}
                            onChange={(e) => update({ provider: e.target.value || undefined, model: undefined })}
                        >
                            <option value="">Inherit system setting</option>
                            {providers.map((p) => <option key={p.provider_id} value={p.provider_id}>{p.provider_name}</option>)}
                        </select>
                    </Row>
                    <Row label={`${label} Model`}>
                        {current.provider ? (
                            <ModelSelector
                                providerId={current.provider as AgentProviderId}
                                value={current.model ?? ""}
                                onChange={(model) => update({ model: model || undefined })}
                                allowProviderAuthFetch={Boolean(providerAuthStates.find((p) => p.provider_id === current.provider)?.authenticated)}
                            />
                        ) : (
                            <input
                                {...controlProps}
                                value={current.model ?? ""}
                                placeholder="Inherit system setting"
                                onChange={(e) => update({ model: e.target.value || undefined })}
                            />
                        )}
                    </Row>
                    <Row label={`${label} Reasoning`}>
                        <select
                            {...controlProps}
                            value={current.reasoning_effort ?? ""}
                            onChange={(e) => update({ reasoning_effort: e.target.value || undefined })}
                        >
                            <option value="">Inherit system setting</option>
                            {EFFORT_OPTIONS.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
                        </select>
                    </Row>
                </>
            ) : null}
        </>
    );
}
