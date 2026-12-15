use super::*;
use crate::agent::agent_identity::resolve_agent_target;

pub(crate) fn agent_compaction_override(
    config: &AgentConfig,
    agent_alias: &str,
    sub_agents: &[SubAgentDefinition],
) -> Option<AgentCompactionOverride> {
    let target = resolve_agent_target(agent_alias, sub_agents);
    target
        .matched_sub_agent
        .as_ref()
        .filter(|def| !def.builtin)
        .and_then(|def| def.compaction.clone())
        .or_else(|| {
            (target.scope_id != MAIN_AGENT_ID)
                .then(|| config.compaction.agents.get(&target.scope_id).cloned())
                .flatten()
        })
}

pub(crate) fn apply_agent_compaction_override(
    config: &mut AgentConfig,
    agent_override: &AgentCompactionOverride,
) {
    let nonempty = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
    };
    if let Some(strategy) = agent_override.strategy {
        config.compaction.strategy = strategy;
    }
    let provider = nonempty(&agent_override.provider);
    let model = nonempty(&agent_override.model);
    let reasoning_effort = nonempty(&agent_override.reasoning_effort);
    match config.compaction.strategy {
        CompactionStrategy::Weles => {
            let weles = &mut config.compaction.weles;
            if let Some(provider) = provider {
                weles.provider = provider;
                weles.api_transport = None;
            }
            if let Some(model) = model {
                weles.model = model;
            }
            if let Some(reasoning_effort) = reasoning_effort {
                weles.reasoning_effort = reasoning_effort;
            }
        }
        CompactionStrategy::CustomModel => {
            if let Some(provider_id) = provider {
                match crate::agent::provider_resolution::resolve_provider_config_for(
                    config,
                    &provider_id,
                    model.as_deref(),
                ) {
                    Ok(resolved) => {
                        config.compaction.custom_model = CustomModelCompactionConfig {
                            provider: provider_id,
                            base_url: resolved.base_url,
                            model: resolved.model,
                            api_key: resolved.api_key,
                            assistant_id: resolved.assistant_id,
                            auth_source: resolved.auth_source,
                            api_transport: resolved.api_transport,
                            reasoning_effort: reasoning_effort.unwrap_or(resolved.reasoning_effort),
                            context_window_tokens: resolved.context_window_tokens,
                        };
                    }
                    Err(error) => {
                        tracing::warn!(
                            provider = %provider_id,
                            %error,
                            "agent compaction provider could not be resolved; using the system custom model"
                        );
                    }
                }
                return;
            }
            let custom = &mut config.compaction.custom_model;
            if let Some(model) = model {
                custom.model = model;
            }
            if let Some(reasoning_effort) = reasoning_effort {
                custom.reasoning_effort = reasoning_effort;
            }
        }
        CompactionStrategy::Heuristic | CompactionStrategy::ThreadModel => {}
    }
}

impl AgentEngine {
    pub(crate) async fn apply_agent_compaction_settings(
        &self,
        config: &mut AgentConfig,
        agent_id: &str,
        task_id: Option<&str>,
    ) {
        let task_def_id = match task_id {
            Some(task_id) => self
                .task_by_id_for_turn_scope(task_id)
                .await
                .and_then(|task| task.sub_agent_def_id),
            None => None,
        };
        let agent_alias = task_def_id.unwrap_or_else(|| agent_turn_scope_id(agent_id));
        let (sub_agents, _) = crate::agent::config::effective_sub_agents_from_config(config);
        if let Some(agent_override) = agent_compaction_override(config, &agent_alias, &sub_agents) {
            apply_agent_compaction_override(config, &agent_override);
        }
    }
}

#[cfg(test)]
#[path = "agent_strategy_tests.rs"]
mod tests;
