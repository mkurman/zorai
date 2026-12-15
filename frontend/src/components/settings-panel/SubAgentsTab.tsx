import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAgentStore, getSupportedApiTransports, PROMPT_TIERS, normalizePromptTier } from "../../lib/agentStore";
import type { SubAgentDefinition, AgentProviderId, GenerationSettings, AgentCompactionOverride } from "../../lib/agentStore";
import { AgentCompactionControls } from "./AgentCompactionControls";
import { getSubAgentCapabilities } from "../../lib/agentStore/providerActions";
import { selectableProviderAuthStates } from "./agentTabHelpers";
import { ModelSelector } from "./shared";
import { SUB_AGENT_ROLE_PRESETS, findSubAgentRolePreset } from "./subAgentRolePresets";
import { OpenRouterProviderRoutingControls } from "./OpenRouterProviderRoutingControls";
import { GenerationSettingsControls } from "./GenerationSettingsControls";
import { displayAgentName } from "../../lib/agentNames";
import { PreferredSkillsEditor } from "../../zorai/features/skills/PreferredSkillsEditor";
import { preferredSkillScopeId } from "../../zorai/features/skills/skillLibrary";
import { PromptEditor } from "@/zorai/features/settings/PromptEditor";
import { AgentMemoryFilesEditor } from "@/zorai/features/settings/AgentMemoryFilesEditor";
import { ViewModeToggle } from "../data-viewers/ViewModeToggle";
import { filterSubAgents, type SubAgentStatusFilter } from "./subAgentFilter";
import { SubAgentSpawnPolicy } from "./SubAgentSpawnPolicy";

const STATUS_FILTERS = [
    { id: "all", label: "All" },
    { id: "enabled", label: "Enabled" },
    { id: "disabled", label: "Disabled" },
] as const;

const WELES_BUILTIN_SUBAGENT_ID = "weles_builtin";

type SubAgentForm = {
    name: string;
    provider: string;
    model: string;
    role: string;
    system_prompt: string;
    enabled: boolean;
    showAdvanced: boolean;
    tool_whitelist: string;
    tool_blacklist: string;
    context_budget_tokens: string;
    context_window_tokens: string;
    max_duration_secs: string;
    reasoning_effort: string;
    prompt_tier: string;
    compaction: AgentCompactionOverride | undefined;
    api_transport: string;
    openrouter_provider_order: string[];
    openrouter_provider_ignore: string[];
    openrouter_allow_fallbacks: boolean | null;
    generation_settings: GenerationSettings | null;
};

const emptyForm: SubAgentForm = {
    name: "",
    provider: "",
    model: "",
    role: "",
    system_prompt: "",
    enabled: true,
    showAdvanced: false,
    tool_whitelist: "",
    tool_blacklist: "",
    context_budget_tokens: "",
    context_window_tokens: "",
    max_duration_secs: "",
    reasoning_effort: "",
    prompt_tier: "",
    compaction: undefined,
    api_transport: "",
    openrouter_provider_order: [],
    openrouter_provider_ignore: [],
    openrouter_allow_fallbacks: null,
    generation_settings: null,
};

export function SubAgentsTab({ fixedAgentId }: { fixedAgentId?: string } = {}) {
    const subAgents = useAgentStore((s) => s.subAgents);
    const providerAuthStates = useAgentStore((s) => s.providerAuthStates);
    const systemCompactionStrategy = useAgentStore((s) => s.agentSettings.compaction.strategy);
    const refreshSubAgents = useAgentStore((s) => s.refreshSubAgents);
    const refreshProviderAuthStates = useAgentStore((s) => s.refreshProviderAuthStates);
    const addSubAgent = useAgentStore((s) => s.addSubAgent);
    const removeSubAgent = useAgentStore((s) => s.removeSubAgent);
    const updateSubAgent = useAgentStore((s) => s.updateSubAgent);
    const agentAliases = useAgentStore((s) => s.agentSettings.agent_aliases);
    const updateAgentSetting = useAgentStore((s) => s.updateAgentSetting);

    const [showForm, setShowForm] = useState(false);
    const [query, setQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState<SubAgentStatusFilter>("all");
    const [editingId, setEditingId] = useState<string | null>(null);
    const [form, setForm] = useState<SubAgentForm>(emptyForm);
    const savedFormRef = useRef<SubAgentForm | null>(null);
    const selectableProviders = selectableProviderAuthStates(providerAuthStates);
    const openRouterProviderState = providerAuthStates.find((state) => state.provider_id === "openrouter");
    const listedSubAgents = subAgents.filter((sa) => sa.id !== WELES_BUILTIN_SUBAGENT_ID);
    const fixedAgent = fixedAgentId ? subAgents.find((sa) => sa.id === fixedAgentId) : undefined;

    useEffect(() => {
        refreshSubAgents();
        refreshProviderAuthStates();
    }, []);

    const handleSave = async () => {
        const def: Omit<SubAgentDefinition, "id" | "created_at"> = {
            name: form.name,
            provider: form.provider,
            model: form.model,
            role: form.role || undefined,
            system_prompt: form.system_prompt || undefined,
            enabled: form.enabled,
            tool_whitelist: form.tool_whitelist ? form.tool_whitelist.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
            tool_blacklist: form.tool_blacklist ? form.tool_blacklist.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
            context_budget_tokens: form.context_budget_tokens ? Number(form.context_budget_tokens) : undefined,
            context_window_tokens: form.context_window_tokens ? Number(form.context_window_tokens) : undefined,
            max_duration_secs: form.max_duration_secs ? Number(form.max_duration_secs) : undefined,
            reasoning_effort: form.reasoning_effort || undefined,
            prompt_tier: normalizePromptTier(form.prompt_tier) || undefined,
            compaction: form.compaction ?? null,
            api_transport: form.api_transport ? (form.api_transport as SubAgentDefinition["api_transport"]) : undefined,
            generation_settings: form.generation_settings,
            ...(form.provider === "openrouter"
                ? {
                    openrouter_provider_order: form.openrouter_provider_order,
                    openrouter_provider_ignore: form.openrouter_provider_ignore,
                    openrouter_allow_fallbacks: form.openrouter_allow_fallbacks,
                }
                : {}),
        };

        if (editingId) {
            const existing = subAgents.find((s) => s.id === editingId);
            await updateSubAgent({
                ...def,
                id: editingId,
                created_at: existing?.created_at ?? Math.floor(Date.now() / 1000),
            });
        } else {
            await addSubAgent(def);
        }

        if (fixedAgentId) return;
        setForm(emptyForm);
        setShowForm(false);
        setEditingId(null);
    };

    const handleEdit = (sa: SubAgentDefinition) => {
        const next: SubAgentForm = {
            name: sa.name,
            provider: sa.provider,
            model: sa.model,
            role: sa.role || "",
            system_prompt: sa.system_prompt || "",
            enabled: sa.enabled,
            showAdvanced: false,
            tool_whitelist: sa.tool_whitelist?.join(", ") || "",
            tool_blacklist: sa.tool_blacklist?.join(", ") || "",
            context_budget_tokens: sa.context_budget_tokens ? String(sa.context_budget_tokens) : "",
            context_window_tokens: sa.context_window_tokens ? String(sa.context_window_tokens) : "",
            max_duration_secs: sa.max_duration_secs ? String(sa.max_duration_secs) : "",
            reasoning_effort: sa.reasoning_effort || "",
            prompt_tier: sa.prompt_tier ?? "",
            compaction: sa.compaction ?? undefined,
            api_transport: sa.api_transport ?? "",
            openrouter_provider_order: sa.openrouter_provider_order ?? [],
            openrouter_provider_ignore: sa.openrouter_provider_ignore ?? [],
            openrouter_allow_fallbacks: sa.openrouter_allow_fallbacks ?? null,
            generation_settings: sa.generation_settings ?? null,
        };
        savedFormRef.current = next;
        setForm(next);
        setEditingId(sa.id);
        setShowForm(true);
    };

    useEffect(() => {
        if (fixedAgent && editingId !== fixedAgent.id) handleEdit(fixedAgent);
    }, [fixedAgent, editingId]);

    const saveRef = useRef(handleSave);
    useEffect(() => {
        saveRef.current = handleSave;
    });

    useEffect(() => {
        if (!fixedAgentId || !editingId || form === savedFormRef.current || !form.provider || !form.model) return;
        const timer = window.setTimeout(() => {
            savedFormRef.current = form;
            void saveRef.current();
        }, 600);
        return () => window.clearTimeout(timer);
    }, [form, editingId, fixedAgentId]);

    const handleDelete = async (id: string) => {
        await removeSubAgent(id);
    };

    const handleRoleChange = (nextRole: string) => {
        const preset = findSubAgentRolePreset(nextRole);
        const previousPreset = findSubAgentRolePreset(form.role);
        const shouldReplacePrompt = !form.system_prompt || (previousPreset && form.system_prompt === previousPreset.system_prompt);
        setForm({
            ...form,
            role: preset?.id ?? nextRole,
            system_prompt: preset && shouldReplacePrompt ? preset.system_prompt : form.system_prompt,
        });
    };

    const handleToggle = async (sa: SubAgentDefinition) => {
        await updateSubAgent({ ...sa, enabled: !sa.enabled });
    };

    const providerName = (id: string) => {
        const state = providerAuthStates.find((p) => p.provider_id === id);
        return state?.provider_name || id;
    };

    const closeForm = () => {
        setShowForm(false);
        setEditingId(null);
        setForm(emptyForm);
    };

    const title = showForm ? (editingId ? "Edit Sub-Agent" : "Add Sub-Agent") : "Sub-Agent Registry";
    const agentDisplayName = (sa: SubAgentDefinition) => sa.id === WELES_BUILTIN_SUBAGENT_ID ? displayAgentName(sa.name, agentAliases) : sa.name;
    const visibleSubAgents = filterSubAgents(listedSubAgents, query, statusFilter, providerName, agentDisplayName);

    if (fixedAgentId && !showForm) {
        return <p className="zorai-subagents__empty">Loading…</p>;
    }

    return (
        <section className="zorai-subagents">
            {fixedAgentId ? null : <header className="zorai-subagents__header">
                <div>
                    <div className="zorai-section-label">Sub-Agents</div>
                    <h2>{title}</h2>
                </div>
                {showForm ? (
                    <button type="button" className="zorai-ghost-button" onClick={closeForm}>
                        Back
                    </button>
                ) : (
                    <button
                        type="button"
                        className="zorai-primary-button"
                        onClick={() => { setShowForm(true); setEditingId(null); setForm(emptyForm); }}
                    >
                        Add Sub-Agent
                    </button>
                )}
            </header>}

            {showForm ? null : listedSubAgents.length === 0 ? (
                <p className="zorai-subagents__empty">
                    No sub-agents configured. Add one to enable orchestration dispatch.
                </p>
            ) : null}

            {!showForm && listedSubAgents.length > 0 && (
                <>
                    <div className="zorai-subagents__toolbar">
                        <input
                            className="zorai-input zorai-subagents__search"
                            type="search"
                            placeholder="Search name, provider, model, role…"
                            aria-label="Search sub-agents"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <ViewModeToggle modes={STATUS_FILTERS} value={statusFilter} onChange={setStatusFilter} label="Status" />
                        <span className="zorai-subagents__count">{visibleSubAgents.length} of {listedSubAgents.length}</span>
                    </div>
                    {visibleSubAgents.length === 0 ? (
                        <p className="zorai-subagents__empty">No sub-agents match.</p>
                    ) : (
                        <div className="zorai-subagent-table" role="table" aria-label="Sub-agents">
                            <div className="zorai-subagent-table__row zorai-subagent-table__row--head" role="row">
                                <span role="columnheader" />
                                <span role="columnheader">Name</span>
                                <span role="columnheader">Provider / Model</span>
                                <span role="columnheader">Role</span>
                                <span role="columnheader">Effort</span>
                                <span role="columnheader">On</span>
                                <span role="columnheader" />
                            </div>
                            {visibleSubAgents.map((sa) => {
                                const capabilities = getSubAgentCapabilities(sa);
                                const modelLabel = `${providerName(sa.provider)} / ${sa.model}`;
                                return (
                                    <div
                                        key={sa.id}
                                        role="row"
                                        className={["zorai-subagent-table__row", sa.enabled ? "is-enabled" : "is-disabled"].join(" ")}
                                    >
                                        <span role="cell" className={["zorai-subagent-card__status", sa.enabled ? "is-enabled" : ""].filter(Boolean).join(" ")} aria-label={sa.enabled ? "Enabled" : "Disabled"} />
                                        <span role="cell" className="zorai-subagent-table__name">
                                            <strong title={agentDisplayName(sa)}>{agentDisplayName(sa)}</strong>
                                            {capabilities.isProtected ? (
                                                <span className="zorai-subagent-card__pill zorai-subagent-card__pill--warning" title={capabilities.protectedReason ?? undefined}>Built-in</span>
                                            ) : null}
                                        </span>
                                        <span role="cell" className="zorai-subagent-table__model" title={modelLabel}>{modelLabel}</span>
                                        <span role="cell" className="zorai-subagent-table__role">{sa.role || "—"}</span>
                                        <span role="cell" className="zorai-subagent-table__muted">{sa.reasoning_effort || "—"}</span>
                                        <span role="cell">
                                            {capabilities.canToggle ? (
                                                <button
                                                    type="button"
                                                    className={["zorai-switch", sa.enabled ? "zorai-switch--on" : ""].filter(Boolean).join(" ")}
                                                    aria-pressed={sa.enabled}
                                                    aria-label={`${sa.enabled ? "Disable" : "Enable"} ${agentDisplayName(sa)}`}
                                                    title={sa.enabled ? "Disable" : "Enable"}
                                                    onClick={() => void handleToggle(sa)}
                                                >
                                                    <span />
                                                </button>
                                            ) : <span className="zorai-subagent-table__muted">—</span>}
                                        </span>
                                        <span role="cell" className="zorai-subagent-table__actions">
                                            <button type="button" className="zorai-subagent-table__icon" title="Edit" aria-label={`Edit ${agentDisplayName(sa)}`} onClick={() => handleEdit(sa)}>
                                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" /></svg>
                                            </button>
                                            {capabilities.canDelete ? (
                                                <button type="button" className="zorai-subagent-table__icon zorai-subagent-table__icon--danger" title="Delete" aria-label={`Delete ${agentDisplayName(sa)}`} onClick={() => {
                                                    if (window.confirm(`Delete sub-agent "${agentDisplayName(sa)}"? This cannot be undone.`)) void handleDelete(sa.id);
                                                }}>
                                                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></svg>
                                                </button>
                                            ) : null}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </>
            )}

            {showForm || fixedAgentId ? null : <SubAgentSpawnPolicy providers={selectableProviders} />}

            {showForm ? (
                <div className="zorai-subagents__form">
                    <Field label={editingId === WELES_BUILTIN_SUBAGENT_ID ? "Name (alias)" : "Name"}>
                        <input
                            className="zorai-input"
                            value={editingId === WELES_BUILTIN_SUBAGENT_ID ? agentAliases.weles : form.name}
                            onChange={(e) => editingId === WELES_BUILTIN_SUBAGENT_ID
                                ? updateAgentSetting("agent_aliases", { ...agentAliases, weles: e.target.value })
                                : setForm({ ...form, name: e.target.value })}
                            placeholder={editingId === WELES_BUILTIN_SUBAGENT_ID ? "Weles" : "e.g., Code Reviewer"}
                        />
                    </Field>
                    <Field label="Provider">
                        <select
                            className="zorai-input"
                            value={form.provider}
                            onChange={(e) => setForm({
                                ...form,
                                provider: e.target.value,
                                model: "",
                                openrouter_provider_order: [],
                                openrouter_provider_ignore: [],
                                openrouter_allow_fallbacks: null,
                            })}
                        >
                            <option value="">Select provider...</option>
                            {selectableProviders.map((p) => (
                                <option key={p.provider_id} value={p.provider_id}>
                                    {p.provider_name}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label="Model">
                        {form.provider ? (
                            <ModelSelector
                                providerId={form.provider as AgentProviderId}
                                value={form.model}
                                onChange={(model, _name, details) => setForm({
                                    ...form,
                                    model,
                                    context_window_tokens: details?.contextWindow ? String(details.contextWindow) : form.context_window_tokens,
                                })}
                                allowProviderAuthFetch={Boolean(providerAuthStates.find((p) => p.provider_id === form.provider)?.authenticated)}
                            />
                        ) : (
                            <span className="zorai-subagents__hint">Select a provider first</span>
                        )}
                    </Field>
                    <Field label="Context">
                        <input
                            className="zorai-input"
                            type="number"
                            value={form.context_window_tokens}
                            onChange={(e) => setForm({ ...form, context_window_tokens: e.target.value })}
                            placeholder="256000"
                        />
                    </Field>
                    <Field label="Reasoning Effort">
                        <select
                            className="zorai-input"
                            value={form.reasoning_effort}
                            onChange={(e) => setForm({ ...form, reasoning_effort: e.target.value })}
                        >
                            <option value="">None</option>
                            <option value="minimal">Minimal</option>
                            <option value="low">Low</option>
                            <option value="medium">Medium</option>
                            <option value="high">High</option>
                            <option value="xhigh">Extra High</option>
                            <option value="max">Max</option>
                            <option value="persistent">Persistent</option>
                        </select>
                    </Field>
                    <Field label="Prompt Size">
                        <select
                            className="zorai-input"
                            value={form.prompt_tier}
                            onChange={(e) => setForm({ ...form, prompt_tier: e.target.value })}
                        >
                            <option value="">Auto</option>
                            {PROMPT_TIERS.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
                        </select>
                    </Field>
                    {editingId !== WELES_BUILTIN_SUBAGENT_ID ? (
                        <AgentCompactionControls
                            label="Compaction"
                            value={form.compaction}
                            systemStrategy={systemCompactionStrategy}
                            onChange={(compaction) => setForm({ ...form, compaction })}
                            Row={Field}
                            variant="editor"
                        />
                    ) : null}
                    <Field label="API Transport">
                        <select
                            className="zorai-input"
                            value={form.api_transport}
                            onChange={(e) => setForm({ ...form, api_transport: e.target.value })}
                        >
                            <option value="">Provider default</option>
                            {form.provider
                                ? getSupportedApiTransports(form.provider as AgentProviderId).map((transport) => (
                                    <option key={transport} value={transport}>{transport}</option>
                                ))
                                : null}
                        </select>
                    </Field>
                    {form.provider === "openrouter" ? (
                        <OpenRouterProviderRoutingControls
                            config={{
                                model: form.model,
                                openrouter_provider_order: form.openrouter_provider_order,
                                openrouter_provider_ignore: form.openrouter_provider_ignore,
                                openrouter_allow_fallbacks: form.openrouter_allow_fallbacks,
                            }}
                            baseUrl={openRouterProviderState?.base_url || "https://openrouter.ai/api/v1"}
                            onChange={(next) => setForm({
                                ...form,
                                openrouter_provider_order: next.openrouter_provider_order ?? [],
                                openrouter_provider_ignore: next.openrouter_provider_ignore ?? [],
                                openrouter_allow_fallbacks: next.openrouter_allow_fallbacks ?? null,
                            })}
                        />
                    ) : null}
                    {editingId !== WELES_BUILTIN_SUBAGENT_ID ? (
                        <GenerationSettingsControls
                            providerId={form.provider}
                            model={form.model}
                            transport={form.api_transport || undefined}
                            value={form.generation_settings}
                            onChange={(next) => setForm({ ...form, generation_settings: next })}
                        />
                    ) : null}
                    <Field label="Role">
                        <select
                            className="zorai-input"
                            value={form.role}
                            onChange={(e) => handleRoleChange(e.target.value)}
                        >
                            <option value="">None</option>
                            {SUB_AGENT_ROLE_PRESETS.map((preset) => (
                                <option key={preset.id} value={preset.id}>{preset.label}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label="System Prompt" stacked>
                        <PromptEditor
                            label="Sub-agent system prompt"
                            path={`settings/subagent-${editingId ?? "new"}-system-prompt.md`}
                            value={form.system_prompt}
                            onChange={(value) => setForm((current) => ({ ...current, system_prompt: value }))}
                        />
                    </Field>
                    {editingId ? (
                        <Field label="Preferred Skills" stacked>
                            <PreferredSkillsEditor agentId={preferredSkillScopeId(editingId)} agentName={form.name || editingId} />
                        </Field>
                    ) : null}
                    {editingId ? (
                        <Field label="Memory Files" stacked>
                            <AgentMemoryFilesEditor agentId={preferredSkillScopeId(editingId)} agentName={form.name || editingId} />
                        </Field>
                    ) : null}
                    <div className="zorai-subagents__advanced">
                        <button
                            type="button"
                            className="zorai-ghost-button"
                            onClick={() => setForm({ ...form, showAdvanced: !form.showAdvanced })}
                        >
                            {form.showAdvanced ? "Hide Advanced" : "Show Advanced"}
                        </button>
                        {form.showAdvanced && (
                            <div>
                                <Field label="Tool Whitelist">
                                    <input
                                        className="zorai-input"
                                        value={form.tool_whitelist}
                                        onChange={(e) => setForm({ ...form, tool_whitelist: e.target.value })}
                                        placeholder="tool1, tool2"
                                    />
                                </Field>
                                <Field label="Tool Blacklist">
                                    <input
                                        className="zorai-input"
                                        value={form.tool_blacklist}
                                        onChange={(e) => setForm({ ...form, tool_blacklist: e.target.value })}
                                        placeholder="tool1, tool2"
                                    />
                                </Field>
                                <Field label="Budget (tokens)">
                                    <input
                                        className="zorai-input"
                                        type="number"
                                        value={form.context_budget_tokens}
                                        onChange={(e) => setForm({ ...form, context_budget_tokens: e.target.value })}
                                        placeholder="100000"
                                    />
                                </Field>
                                <Field label="Max Duration (s)">
                                    <input
                                        className="zorai-input"
                                        type="number"
                                        value={form.max_duration_secs}
                                        onChange={(e) => setForm({ ...form, max_duration_secs: e.target.value })}
                                        placeholder="300"
                                    />
                                </Field>
                            </div>
                        )}
                    </div>
                    {fixedAgentId ? null : <div className="zorai-subagents__actions">
                        <button
                            type="button"
                            className="zorai-primary-button"
                            onClick={handleSave}
                            disabled={!form.name || !form.provider || !form.model}
                        >
                            {editingId ? "Update" : "Add"}
                        </button>
                        <button type="button" className="zorai-ghost-button" onClick={closeForm}>
                            Cancel
                        </button>
                    </div>}
                </div>
            ) : null}
        </section>
    );
}

function Field({ label, children, stacked = false }: { label: string; children: ReactNode; stacked?: boolean }) {
    return (
        <div className={stacked ? "zorai-subagents__row zorai-subagents__row--stacked" : "zorai-subagents__row"}>
            <span>{label}</span>
            {children}
        </div>
    );
}
