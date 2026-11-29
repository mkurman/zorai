use super::super::*;
use crate::agent::{types::AgentConfig, AgentEngine};
use crate::session_manager::SessionManager;
use tempfile::tempdir;
use tokio::sync::broadcast;

const ANTIGRAVITY: &str = zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI;

async fn spawn_with(config: AgentConfig, args: serde_json::Value) -> (Result<String>, usize) {
    let root = tempdir().expect("tempdir should succeed");
    let manager = SessionManager::new_test(root.path()).await;
    let engine = AgentEngine::new_test(manager.clone(), config, root.path()).await;
    let (event_tx, _) = broadcast::channel(8);
    let result = execute_spawn_subagent(
        &args,
        &engine,
        "thread-parent",
        None,
        &manager,
        None,
        &event_tx,
    )
    .await;
    (result, engine.list_tasks().await.len())
}

#[tokio::test]
async fn antigravity_cannot_be_named_as_a_spawn_provider_because_google_forbids_third_party_subagents(
) {
    let (result, tasks) = spawn_with(
        AgentConfig::default(),
        serde_json::json!({
            "title": "Review the env",
            "description": "Review it.",
            "provider": ANTIGRAVITY
        }),
    )
    .await;

    let message = result
        .expect_err("antigravity spawn must be refused")
        .to_string();
    assert!(message.contains(ANTIGRAVITY));
    assert_eq!(
        tasks, 0,
        "a refused spawn must not leave a queued task behind"
    );
}

#[tokio::test]
async fn a_lead_running_on_antigravity_cannot_spawn_children_that_inherit_it() {
    let mut config = AgentConfig::default();
    config.provider = ANTIGRAVITY.to_string();

    let (result, tasks) = spawn_with(
        config,
        serde_json::json!({ "title": "Review the env", "description": "Review it." }),
    )
    .await;

    assert!(result.is_err());
    assert_eq!(tasks, 0);
}

#[test]
fn antigravity_is_blocked_until_the_operator_clears_the_setting() {
    let saved_before_the_setting_existed: AgentConfig =
        serde_json::from_value(serde_json::json!({})).expect("config");
    assert!(saved_before_the_setting_existed.subagent_spawn_disallowed(ANTIGRAVITY));
    assert!(!saved_before_the_setting_existed
        .subagent_spawn_disallowed(zorai_shared::providers::PROVIDER_ID_OPENAI));

    let cleared: AgentConfig =
        serde_json::from_value(serde_json::json!({ "subagent_disallowed_providers": [] }))
            .expect("config");
    assert!(!cleared.subagent_spawn_disallowed(ANTIGRAVITY));
}
