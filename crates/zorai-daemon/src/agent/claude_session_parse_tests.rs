use super::*;

fn line(value: serde_json::Value) -> String {
    value.to_string()
}

#[test]
fn converts_a_claude_turn_into_user_reply_tool_call_and_result_with_stable_ids() {
    let user = serde_json::json!({ "type": "user", "uuid": "u1", "timestamp": "2026-11-27T10:00:00Z", "message": { "content": "find releases" } });
    let assistant = serde_json::json!({ "type": "assistant", "uuid": "a1", "message": { "content": [
        { "type": "thinking", "thinking": "plan" },
        { "type": "text", "text": "Searching." },
        { "type": "tool_use", "id": "t1", "name": "WebSearch", "input": { "query": "llm" } }
    ] } });
    let result = serde_json::json!({ "type": "user", "uuid": "r1", "message": { "content": [{ "type": "tool_result", "tool_use_id": "t1", "content": "3 hits" }] } });
    assert_eq!(
        session_entry_items(&user),
        vec![ImportEntry {
            id: "cc_u1_0".into(),
            timestamp: 1795773600000,
            item: ImportItem::User {
                text: "find releases".into()
            }
        }]
    );
    let items: Vec<ImportItem> = session_entry_items(&assistant)
        .into_iter()
        .map(|entry| entry.item)
        .collect();
    assert_eq!(
        items,
        vec![
            ImportItem::Assistant {
                text: "Searching.".into(),
                reasoning: Some("plan".into())
            },
            ImportItem::ToolCall {
                id: "t1".into(),
                name: "WebSearch".into(),
                arguments: r#"{"query":"llm"}"#.into()
            },
        ]
    );
    assert_eq!(
        session_entry_items(&result)[0].item,
        ImportItem::ToolResult {
            id: "t1".into(),
            content: "3 hits".into(),
            is_error: false
        }
    );
}

#[test]
fn skips_subagent_internals_meta_entries_and_slash_command_noise() {
    for entry in [
        serde_json::json!({ "type": "user", "uuid": "x", "isSidechain": true, "message": { "content": "sub" } }),
        serde_json::json!({ "type": "user", "uuid": "x", "isMeta": true, "message": { "content": "meta" } }),
        serde_json::json!({ "type": "user", "uuid": "x", "message": { "content": "<command-name>/clear</command-name>" } }),
        serde_json::json!({ "type": "attachment", "uuid": "x" }),
    ] {
        assert!(session_entry_items(&entry).is_empty(), "{entry}");
    }
}

#[test]
fn summary_prefers_custom_title_counts_visible_messages_and_tracks_last_activity() {
    let lines = vec![
        line(
            serde_json::json!({ "type": "user", "uuid": "u1", "cwd": "/w", "timestamp": "2026-11-27T10:00:00Z", "message": { "content": "hello there" } }),
        ),
        line(serde_json::json!({ "type": "ai-title", "aiTitle": "Greeting" })),
        line(
            serde_json::json!({ "type": "assistant", "uuid": "a1", "timestamp": "2026-11-27T10:05:00Z", "message": { "content": [{ "type": "text", "text": "hi" }, { "type": "tool_use", "id": "t", "name": "Bash", "input": {} }] } }),
        ),
        line(serde_json::json!({ "type": "custom-title", "customTitle": "My chat" })),
        line(
            serde_json::json!({ "type": "api-request-blob", "message": { "content": "ignored" } }),
        ),
    ];
    let summary = summarize_session_lines("s1", lines.into_iter()).unwrap();
    assert_eq!(
        (
            summary.title.as_str(),
            summary.project.as_str(),
            summary.message_count,
            summary.updated_at
        ),
        ("My chat", "/w", 2, 1795773900000)
    );
    assert!(summarize_session_lines(
        "empty",
        vec![line(serde_json::json!({ "type": "summary" }))].into_iter()
    )
    .is_none());
}

#[test]
fn resumed_sessions_run_in_the_folder_claude_recorded_so_resume_finds_them() {
    let config = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let sessions = config.path().join("projects").join("-some-project");
    std::fs::create_dir_all(&sessions).unwrap();
    let entry = serde_json::json!({ "type": "user", "cwd": project.path().to_string_lossy(), "message": { "content": "hi" } });
    std::fs::write(
        sessions.join("sess-1.jsonl"),
        format!("{{\"type\":\"mode\"}}\n{entry}\n"),
    )
    .unwrap();
    std::env::set_var("CLAUDE_CONFIG_DIR", config.path());
    assert_eq!(
        claude_session_cwd("sess-1").as_deref(),
        Some(project.path().to_string_lossy().as_ref())
    );
    assert_eq!(claude_session_cwd("missing"), None);
    std::env::remove_var("CLAUDE_CONFIG_DIR");
}

#[test]
fn imported_threads_have_a_deterministic_id_so_reimports_update_instead_of_duplicating() {
    assert_eq!(imported_thread_id("abc"), "thread_claude_abc");
}
