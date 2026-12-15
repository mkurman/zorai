use super::normalize_provider_auth_source_falls_back_for_invalid_values_to_apply::*;
use crate::state::DaemonCommand;

fn sent_agents_map(
    daemon_rx: &mut tokio::sync::mpsc::UnboundedReceiver<DaemonCommand>,
) -> serde_json::Value {
    let mut sent = None;
    while let Ok(command) = daemon_rx.try_recv() {
        if let DaemonCommand::SetConfigItem {
            key_path,
            value_json,
        } = command
        {
            if key_path == "/compaction/agents" {
                sent = Some(serde_json::from_str(&value_json).expect("agents map json"));
            }
        }
    }
    sent.expect("per-agent compaction change should be sent to the daemon")
}

#[test]
fn builtin_agent_compaction_strategy_cycles_and_inherit_removes_it() {
    let (mut model, mut daemon_rx) = make_model_with_daemon_rx();
    model.apply_config_json(&serde_json::json!({
        "compaction": { "strategy": "weles", "agents": { "weles": { "strategy": "thread_model" } } }
    }));

    model.activate_compaction_settings_field("compaction_agent_strategy_rarog");
    assert_eq!(
        sent_agents_map(&mut daemon_rx),
        serde_json::json!({
            "rarog": { "strategy": "heuristic" },
            "weles": { "strategy": "thread_model" }
        })
    );

    model.update_compaction_agent("weles", |agent| agent.strategy.clear());
    assert_eq!(
        sent_agents_map(&mut daemon_rx),
        serde_json::json!({ "rarog": { "strategy": "heuristic" } }),
        "an agent with nothing set is removed so it inherits the system settings"
    );
    assert_eq!(model.config.compaction_strategy, "weles");
}

#[test]
fn builtin_agent_can_compact_with_its_own_model() {
    let (mut model, mut daemon_rx) = make_model_with_daemon_rx();
    model.apply_config_json(&serde_json::json!({ "compaction": { "strategy": "weles" } }));

    model.update_compaction_agent("dazhbog", |agent| {
        agent.provider = "anthropic".to_string();
        agent.model = "claude-haiku-4-5".to_string();
    });
    assert_eq!(
        sent_agents_map(&mut daemon_rx),
        serde_json::json!({
            "dazhbog": { "provider": "anthropic", "model": "claude-haiku-4-5" }
        }),
        "the agent keeps inheriting the WELES strategy but compacts with its own model"
    );
}

#[test]
fn config_patch_keeps_per_agent_overrides() {
    let mut model = make_model();
    let agents = serde_json::json!({
        "dazhbog": { "strategy": "custom_model", "provider": "anthropic", "model": "claude-haiku-4-5" }
    });
    model.apply_config_json(&serde_json::json!({ "compaction": { "agents": agents.clone() } }));
    let patch = model.build_config_patch_value();
    assert_eq!(
        patch["compaction"]["agents"], agents,
        "saving other settings must not drop per-agent compaction overrides"
    );
}

fn picker_models() -> Vec<crate::state::config::FetchedModel> {
    ["claude-sonnet-4-6", "claude-haiku-4-5"]
        .into_iter()
        .map(|id| crate::state::config::FetchedModel {
            id: id.to_string(),
            name: None,
            context_window: Some(200_000),
            pricing: None,
            metadata: None,
        })
        .collect()
}

fn pick_second_model(model: &mut crate::app::TuiModel) {
    model
        .config
        .reduce(crate::state::config::ConfigAction::ModelsFetched(
            picker_models(),
        ));
    model
        .modal
        .reduce(crate::state::modal::ModalAction::Navigate(1));
    model.handle_key_modal(
        crossterm::event::KeyCode::Enter,
        crossterm::event::KeyModifiers::NONE,
        crate::state::modal::ModalKind::ModelPicker,
    );
}

#[test]
fn builtin_agent_compaction_model_is_picked_from_the_provider_model_list() {
    let (mut model, mut daemon_rx) = make_model_with_daemon_rx();
    model.apply_config_json(&serde_json::json!({
        "compaction": { "strategy": "weles", "agents": { "dazhbog": { "provider": "anthropic" } } }
    }));

    model.activate_compaction_settings_field("compaction_agent_model_dazhbog");
    pick_second_model(&mut model);

    assert_eq!(
        sent_agents_map(&mut daemon_rx),
        serde_json::json!({
            "dazhbog": { "provider": "anthropic", "model": "claude-haiku-4-5" }
        })
    );
}

#[test]
fn subagent_compaction_model_is_picked_from_the_provider_model_list() {
    let (mut model, _daemon_rx) = make_model_with_daemon_rx();
    let mut editor = crate::state::subagents::SubAgentEditorState::new(
        None,
        1,
        "openai".to_string(),
        "gpt-5.4-mini".to_string(),
    );
    editor.compaction.provider = "anthropic".to_string();
    model.subagents.editor = Some(editor);

    model.open_subagent_compaction_model_picker();
    pick_second_model(&mut model);

    let editor = model.subagents.editor.as_ref().expect("editor stays open");
    assert_eq!(editor.compaction.model, "claude-haiku-4-5");
    assert_eq!(editor.compaction.provider, "anthropic");
}
