use super::*;
use crate::session_manager::SessionManager;
use tempfile::tempdir;

fn researcher(compaction: Option<AgentCompactionOverride>) -> SubAgentDefinition {
    SubAgentDefinition {
        compaction,
        generation_settings: None,
        base_url: None,
        claude_permission_mode: None,
        id: "researcher".to_string(),
        name: "Researcher".to_string(),
        provider: "openai".to_string(),
        model: "gpt-5.4-mini".to_string(),
        role: None,
        system_prompt: None,
        tool_whitelist: None,
        tool_blacklist: None,
        context_budget_tokens: None,
        context_window_tokens: None,
        max_duration_secs: None,
        supervisor_config: None,
        enabled: true,
        builtin: false,
        immutable_identity: false,
        disable_allowed: true,
        delete_allowed: true,
        protected_reason: None,
        reasoning_effort: None,
        api_transport: None,
        openrouter_provider_order: Vec::new(),
        openrouter_provider_ignore: Vec::new(),
        openrouter_allow_fallbacks: None,
        huggingface_provider: None,
        prompt_tier: None,
        created_at: 1,
    }
}

fn strategy_only(strategy: CompactionStrategy) -> AgentCompactionOverride {
    AgentCompactionOverride {
        strategy: Some(strategy),
        ..Default::default()
    }
}

fn config_with_builtin_overrides() -> AgentConfig {
    let mut config = AgentConfig::default();
    config.compaction.strategy = CompactionStrategy::Weles;
    for agent_id in ["rarog", "weles", "dazhbog", MAIN_AGENT_ID] {
        config.compaction.agents.insert(
            agent_id.to_string(),
            strategy_only(CompactionStrategy::ThreadModel),
        );
    }
    config
}

#[test]
fn builtin_agents_use_their_own_compaction_strategy() {
    let config = config_with_builtin_overrides();
    let (sub_agents, _) = crate::agent::config::effective_sub_agents_from_config(&config);
    for alias in ["rarog", "weles", "dazhbog"] {
        assert_eq!(
            agent_compaction_override(&config, alias, &sub_agents),
            Some(strategy_only(CompactionStrategy::ThreadModel)),
            "{alias} should compact with its own strategy"
        );
    }
    assert_eq!(
        agent_compaction_override(&config, "perun", &sub_agents),
        None,
        "a built-in agent without an override inherits the system strategy"
    );
}

#[test]
fn main_agent_always_follows_the_system_strategy() {
    let config = config_with_builtin_overrides();
    let (sub_agents, _) = crate::agent::config::effective_sub_agents_from_config(&config);
    assert_eq!(
        agent_compaction_override(&config, MAIN_AGENT_ID, &sub_agents),
        None
    );
}

#[test]
fn user_subagent_strategy_comes_from_its_definition() {
    let mut config = AgentConfig::default();
    config.sub_agents.push(researcher(Some(strategy_only(
        CompactionStrategy::CustomModel,
    ))));
    let (sub_agents, _) = crate::agent::config::effective_sub_agents_from_config(&config);
    assert_eq!(
        agent_compaction_override(&config, "researcher", &sub_agents),
        Some(strategy_only(CompactionStrategy::CustomModel))
    );
}

#[tokio::test]
async fn manual_compaction_uses_the_owning_agent_strategy() {
    let root = tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let mut config = config_with_builtin_overrides();
    config.sub_agents.push(researcher(Some(strategy_only(
        CompactionStrategy::Heuristic,
    ))));
    let engine = AgentEngine::new_test(manager, config, root.path()).await;
    let task = engine
        .enqueue_task(
            "Research".to_string(),
            "Investigate".to_string(),
            "normal",
            None,
            None,
            Vec::new(),
            None,
            "subagent",
            None,
            None,
            Some("thread_manual_compaction".to_string()),
            Some("subagent".to_string()),
        )
        .await;
    engine
        .tasks
        .lock()
        .await
        .iter_mut()
        .find(|entry| entry.id == task.id)
        .expect("enqueued task should be present")
        .sub_agent_def_id = Some("researcher".to_string());
    engine.persist_tasks().await;

    let mut task_config = engine.config.read().await.clone();
    engine
        .apply_agent_compaction_settings(&mut task_config, MAIN_AGENT_ID, Some(&task.id))
        .await;
    assert_eq!(
        task_config.compaction.strategy,
        CompactionStrategy::Heuristic,
        "manual compaction of a sub-agent task thread should use that sub-agent's strategy"
    );

    let mut persona_config = engine.config.read().await.clone();
    engine
        .apply_agent_compaction_settings(&mut persona_config, "dazhbog", None)
        .await;
    assert_eq!(
        persona_config.compaction.strategy,
        CompactionStrategy::ThreadModel
    );

    let mut main_config = engine.config.read().await.clone();
    engine
        .apply_agent_compaction_settings(&mut main_config, MAIN_AGENT_ID, None)
        .await;
    assert_eq!(main_config.compaction.strategy, CompactionStrategy::Weles);
    assert_eq!(
        engine.config.read().await.compaction.strategy,
        CompactionStrategy::Weles,
        "per-agent strategies must never change the system setting"
    );
}

#[test]
fn agent_weles_compaction_uses_its_own_model() {
    let mut config = AgentConfig::default();
    config.compaction.strategy = CompactionStrategy::Weles;
    config.compaction.weles.provider = "openai".to_string();
    config.compaction.weles.model = "gpt-5.4-mini".to_string();
    let agent_override = AgentCompactionOverride {
        strategy: None,
        provider: Some("anthropic".to_string()),
        model: Some("claude-sonnet-4-6".to_string()),
        reasoning_effort: Some("low".to_string()),
    };
    let mut turn = config.clone();
    apply_agent_compaction_override(&mut turn, &agent_override);
    assert_eq!(turn.compaction.strategy, CompactionStrategy::Weles);
    assert_eq!(turn.compaction.weles.provider, "anthropic");
    assert_eq!(turn.compaction.weles.model, "claude-sonnet-4-6");
    assert_eq!(turn.compaction.weles.reasoning_effort, "low");
    assert_eq!(
        config.compaction.weles.model, "gpt-5.4-mini",
        "the system WELES compaction model stays untouched"
    );
}

#[test]
fn agent_custom_model_compaction_reuses_saved_provider_credentials() {
    let mut config = AgentConfig::default();
    config.compaction.strategy = CompactionStrategy::Heuristic;
    config.compaction.custom_model.provider = "openai".to_string();
    config.compaction.custom_model.api_key = "system-custom-key".to_string();
    config.providers.insert(
        "anthropic".to_string(),
        serde_json::from_value(serde_json::json!({
            "base_url": "https://api.anthropic.com",
            "model": "claude-sonnet-4-6",
            "api_key": "saved-anthropic-key"
        }))
        .expect("provider config"),
    );
    let agent_override = AgentCompactionOverride {
        strategy: Some(CompactionStrategy::CustomModel),
        provider: Some("anthropic".to_string()),
        model: Some("claude-haiku-4-5".to_string()),
        reasoning_effort: None,
    };
    apply_agent_compaction_override(&mut config, &agent_override);
    let custom = &config.compaction.custom_model;
    assert_eq!(config.compaction.strategy, CompactionStrategy::CustomModel);
    assert_eq!(custom.provider, "anthropic");
    assert_eq!(custom.model, "claude-haiku-4-5");
    assert_eq!(
        custom.api_key, "saved-anthropic-key",
        "the key comes from the provider's saved settings, not the system custom model"
    );
}

#[test]
fn agent_model_is_ignored_for_strategies_without_a_compaction_model() {
    let mut config = AgentConfig::default();
    config.compaction.strategy = CompactionStrategy::Heuristic;
    let before = config.compaction.clone();
    apply_agent_compaction_override(
        &mut config,
        &AgentCompactionOverride {
            strategy: None,
            provider: Some("anthropic".to_string()),
            model: Some("claude-haiku-4-5".to_string()),
            reasoning_effort: None,
        },
    );
    assert_eq!(config.compaction, before);
}
