use super::*;
use tempfile::TempDir;
use zorai_shared::providers::PROVIDER_ID_CLAUDE_CODE_CLI;

const FAKE_CLI_TURN: &[&str] = &[
    r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Checking the file."}]}}"#,
    r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"read_file","input":{"path":"a.py"}}]}}"#,
    r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#,
    r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Scheduling a check-in."}]}}"#,
    r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"schedule","input":{}}]}}"#,
    r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Final verdict."}]}}"#,
    r#"{"type":"result","usage":{"input_tokens":3,"output_tokens":4}}"#,
];

fn install_fake_claude(bin_dir: &std::path::Path) {
    std::fs::create_dir_all(bin_dir).expect("create bin");
    let lines = FAKE_CLI_TURN
        .iter()
        .map(|line| format!("printf '%s\\n' '{line}'"))
        .collect::<Vec<_>>()
        .join("\n");
    let script = bin_dir.join("claude");
    std::fs::write(&script, format!("#!/bin/sh\ncat >/dev/null\n{lines}\n"))
        .expect("write fake claude");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("chmod fake claude");
    }
}

#[tokio::test]
async fn external_agent_text_between_tool_calls_survives_in_history_in_order_without_duplicates() {
    let _lock = crate::agent::provider_auth_store::provider_auth_test_env_lock();
    let temp_dir = TempDir::new().expect("temp dir");
    let bin_dir = temp_dir.path().join("bin");
    install_fake_claude(&bin_dir);
    let saved_path = std::env::var_os("PATH");
    let mut search_path = vec![bin_dir.clone()];
    search_path.extend(std::env::split_paths(
        &saved_path.clone().unwrap_or_default(),
    ));
    std::env::set_var(
        "PATH",
        std::env::join_paths(search_path).expect("join PATH"),
    );

    let mut config = AgentConfig::default();
    config.provider = PROVIDER_ID_CLAUDE_CODE_CLI.to_string();
    config.model = "sonnet".to_string();
    config.api_transport = ApiTransport::NativeAssistant;
    config.auto_retry = false;
    config.max_retries = 0;
    let session_manager = SessionManager::new_test(temp_dir.path()).await;
    let history = HistoryStore::new_test_store(temp_dir.path())
        .await
        .expect("history store");
    let data_dir = temp_dir.path().join("agent");
    std::fs::create_dir_all(&data_dir).expect("create agent data dir");
    let engine = AgentEngine::new_with_storage_and_http_client(
        session_manager,
        config,
        history,
        data_dir,
        reqwest::Client::new(),
    );

    let result = engine.send_message(None, "review it").await;
    match saved_path {
        Some(path) => std::env::set_var("PATH", path),
        None => std::env::remove_var("PATH"),
    }
    let thread_id = result.expect("external turn");
    let thread = engine.get_thread(&thread_id).await.expect("thread");

    let texts = thread
        .messages
        .iter()
        .filter(|message| {
            message.role == MessageRole::Assistant && !message.content.trim().is_empty()
        })
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        texts,
        vec!["Checking the file.", "Scheduling a check-in.", "Final verdict."],
        "each piece of text the agent streamed between tool calls must be stored once, in order, so a reload shows what the operator saw live"
    );

    let first_text = thread
        .messages
        .iter()
        .position(|message| message.content == "Checking the file.")
        .expect("first text");
    let first_call = thread
        .messages
        .iter()
        .position(|message| {
            message
                .tool_calls
                .as_ref()
                .is_some_and(|calls| calls.iter().any(|call| call.id == "t1"))
        })
        .expect("first call");
    assert!(
        first_text < first_call,
        "text written before a tool call must stay before it"
    );

    assert!(
        thread.messages.iter().any(|message| {
            message.role == MessageRole::Tool
                && message.tool_call_id.as_deref() == Some("t2")
                && message.tool_status.as_deref() == Some("done")
        }),
        "a tool the agent never reported as finished must be closed when the turn ends, or the UI shows it running forever"
    );
}
