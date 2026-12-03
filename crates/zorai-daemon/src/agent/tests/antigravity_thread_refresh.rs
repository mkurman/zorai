use super::*;

pub(crate) fn entry(index: usize, item: ImportItem) -> ImportEntry {
    ImportEntry {
        id: format!("ag_s1_{index}"),
        timestamp: 1_000 + index as u64,
        item,
    }
}

pub(crate) fn user(text: &str) -> ImportItem {
    ImportItem::User {
        text: text.to_string(),
    }
}

pub(crate) fn said(text: &str) -> ImportItem {
    ImportItem::Assistant {
        text: text.to_string(),
        reasoning: None,
    }
}

pub(crate) fn entries(items: Vec<ImportItem>) -> Vec<ImportEntry> {
    items
        .into_iter()
        .enumerate()
        .map(|(index, item)| entry(index, item))
        .collect()
}

pub(crate) fn local_user(id: &str, text: &str) -> AgentMessage {
    AgentMessage {
        id: id.to_string(),
        ..AgentMessage::user(text, 1)
    }
}

pub(crate) fn local_assistant(id: &str, text: &str) -> AgentMessage {
    AgentMessage {
        role: MessageRole::Assistant,
        ..local_user(id, text)
    }
}

fn local_tool_call(id: &str, call_id: &str) -> AgentMessage {
    AgentMessage {
        tool_calls: Some(vec![ToolCall {
            id: call_id.to_string(),
            function: ToolFunction {
                name: "Read".to_string(),
                arguments: "{}".to_string(),
            },
            weles_review: None,
        }]),
        ..local_assistant(id, "")
    }
}

fn local_tool_result(id: &str, call_id: &str) -> AgentMessage {
    AgentMessage {
        role: MessageRole::Tool,
        tool_call_id: Some(call_id.to_string()),
        ..local_user(id, "file body")
    }
}

pub(crate) async fn engine_with_thread(
    root: &std::path::Path,
    provider: &str,
    messages: Vec<AgentMessage>,
) -> std::sync::Arc<AgentEngine> {
    let manager = crate::session_manager::SessionManager::new_test(root).await;
    let engine = AgentEngine::new_test(manager, AgentConfig::default(), root).await;
    engine
        .get_or_create_thread_with_target(Some("thread_ag"), "Antigravity work", None)
        .await;
    let mut threads = engine.threads.write().await;
    let thread = threads.get_mut("thread_ag").expect("thread");
    thread.messages = messages;
    thread.upstream_provider = Some(provider.to_string());
    thread.upstream_thread_id = Some("s1".to_string());
    drop(threads);
    engine
}

pub(crate) async fn message_ids(engine: &AgentEngine) -> Vec<String> {
    engine.threads.read().await["thread_ag"]
        .messages
        .iter()
        .map(|message| message.id.clone())
        .collect()
}

#[tokio::test]
async fn turns_finished_outside_zorai_are_appended_after_the_untouched_local_history() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![
            local_user("u1", "Hi"),
            local_assistant("a1", "Hello  there"),
        ],
    )
    .await;
    let replay = entries(vec![
        user("Hi"),
        said("Hello there"),
        user("Read note.txt"),
        ImportItem::ToolCall {
            id: "t1".to_string(),
            name: "Read".to_string(),
            arguments: "{}".to_string(),
        },
        ImportItem::ToolResult {
            id: "t1".to_string(),
            content: "hello".to_string(),
            is_error: false,
        },
        said("It says hello."),
    ]);

    let preview = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, false)
        .await;
    assert_eq!(
        (preview.status, preview.new_count, preview.applied),
        ("stale", 4, false)
    );
    assert_eq!(message_ids(&engine).await, vec!["u1", "a1"]);

    let applied = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, true)
        .await;
    assert_eq!(
        (applied.status, applied.new_count, applied.applied),
        ("stale", 4, true)
    );
    assert_eq!(
        message_ids(&engine).await,
        vec!["u1", "a1", "ag_s1_2", "ag_s1_3", "ag_s1_4", "ag_s1_5"]
    );
    let tool_name = engine.threads.read().await["thread_ag"].messages[4]
        .tool_name
        .clone();
    assert_eq!(tool_name.as_deref(), Some("Read"));

    let again = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, true)
        .await;
    assert_eq!((again.status, again.applied), ("up_to_date", false));
}

#[tokio::test]
async fn an_interrupted_reply_is_replaced_by_the_complete_one_without_duplicating_tools() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![
            local_user("u1", "Fix the bug"),
            local_tool_call("c1", "t1"),
            local_tool_result("r1", "t1"),
            local_assistant("a1", "Working on"),
        ],
    )
    .await;
    let replay = entries(vec![
        user("(Ask mode: answer directly.)Fix the bug"),
        ImportItem::ToolCall {
            id: "t1".to_string(),
            name: "Read".to_string(),
            arguments: "{}".to_string(),
        },
        ImportItem::ToolResult {
            id: "t1".to_string(),
            content: "file body".to_string(),
            is_error: false,
        },
        said("Working on it. Fixed."),
    ]);

    let outcome = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, true)
        .await;

    assert_eq!(
        (outcome.status, outcome.new_count, outcome.applied),
        ("stale", 1, true)
    );
    let threads = engine.threads.read().await;
    let messages = &threads["thread_ag"].messages;
    assert_eq!(
        messages.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec!["u1", "c1", "r1", "ag_s1_3"]
    );
    assert_eq!(messages[3].content, "Working on it. Fixed.");
}

#[tokio::test]
async fn a_diverged_history_is_reported_and_left_exactly_as_it_was() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![
            local_user("u1", "Hi"),
            local_assistant("a1", "Zorai answer"),
        ],
    )
    .await;
    let replay = entries(vec![user("Hi"), said("A different answer"), user("More")]);

    let outcome = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, true)
        .await;

    assert_eq!(
        (outcome.status, outcome.new_count, outcome.applied),
        ("diverged", 0, false)
    );
    assert_eq!(message_ids(&engine).await, vec!["u1", "a1"]);
    assert_eq!(
        engine.threads.read().await["thread_ag"].messages[1].content,
        "Zorai answer"
    );
}

#[test]
fn a_session_restarted_with_a_recap_aligns_after_the_turns_another_provider_answered() {
    let local = vec![
        local_user("u1", "First question"),
        local_assistant("a1", "Answer from another provider"),
        local_user("u2", "Second question"),
        local_assistant("a2", "Antigravity answer"),
    ];
    let replay = entries(vec![
        user("First questionSecond question"),
        said("Antigravity answer"),
        user("Third"),
        said("More"),
    ]);

    match plan_refresh(&local, &replay) {
        RefreshPlan::Stale {
            replace_last,
            fresh,
        } => {
            assert!(!replace_last);
            assert_eq!(
                fresh.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
                vec!["ag_s1_2", "ag_s1_3"]
            );
        }
        other => panic!("expected stale, got {other:?}"),
    }
}

#[tokio::test]
async fn a_thread_with_a_running_turn_is_refused_before_contacting_antigravity() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![local_user("u1", "Hi")],
    )
    .await;
    let _stream = engine.begin_stream_cancellation("thread_ag").await;

    let outcome = engine
        .refresh_antigravity_thread("thread_ag", RefreshMode::Apply)
        .await;

    assert_eq!((outcome.status, outcome.applied), ("busy", false));
    assert_eq!(message_ids(&engine).await, vec!["u1"]);
}

#[tokio::test]
async fn threads_run_by_other_providers_are_rejected_with_an_explanation() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(root.path(), "openai", vec![local_user("u1", "Hi")]).await;

    let outcome = engine
        .refresh_antigravity_thread("thread_ag", RefreshMode::Apply)
        .await;

    assert_eq!(outcome.status, "unavailable");
    assert!(outcome
        .error
        .as_deref()
        .is_some_and(|error| error.contains("not linked to an Antigravity session")));
}

#[test]
fn turns_zorai_never_delivered_do_not_block_the_reply_antigravity_finished() {
    let local = vec![
        local_user("u1", "Start"),
        local_assistant("a1", "Started"),
        local_user("u2", "Did it finish?"),
        local_user("u3", "Hello?"),
        local_assistant("a3", "Antigravity CLI did not answer"),
        local_user("u4", "Um, didn't it already finish?"),
    ];
    let replay = entries(vec![
        user("Start"),
        said("Started"),
        user("Did it finish?"),
        ImportItem::ToolCall {
            id: "t9".to_string(),
            name: "Read".to_string(),
            arguments: "{}".to_string(),
        },
        ImportItem::ToolResult {
            id: "t9".to_string(),
            content: "log".to_string(),
            is_error: false,
        },
        said("Yes, all 40 steps completed."),
    ]);

    match plan_refresh(&local, &replay) {
        RefreshPlan::Stale {
            replace_last,
            fresh,
        } => {
            assert!(
                !replace_last,
                "Zorai-only turns after it must stay untouched"
            );
            assert_eq!(
                fresh.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
                vec!["ag_s1_3", "ag_s1_4", "ag_s1_5"],
                "only the reply Zorai is missing is added, never a second copy of the question"
            );
        }
        other => panic!("expected stale, got {other:?}"),
    }
}

#[test]
fn an_earlier_reply_zorai_lost_is_tolerated_so_later_turns_still_sync() {
    let local = vec![
        local_user("u1", "First"),
        local_user("u2", "Second"),
        local_assistant("a2", "Two"),
    ];
    let replay = entries(vec![
        user("First"),
        said("One"),
        user("Second"),
        said("Two"),
        user("Third"),
        said("Three"),
    ]);

    match plan_refresh(&local, &replay) {
        RefreshPlan::Stale { fresh, .. } => assert_eq!(
            fresh.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["ag_s1_4", "ag_s1_5"]
        ),
        other => panic!("expected stale, got {other:?}"),
    }
}

#[test]
fn a_turn_only_antigravity_has_in_the_middle_is_diverged_with_a_reason_and_no_text() {
    let local = vec![
        local_user("u1", "First"),
        local_assistant("a1", "One"),
        local_user("u3", "Third"),
        local_assistant("a3", "Three"),
    ];
    let replay = entries(vec![
        user("First"),
        said("One"),
        user("Second question"),
        said("Two"),
        user("Third"),
        said("Three"),
    ]);

    match plan_refresh(&local, &replay) {
        RefreshPlan::Diverged(found) => {
            assert_eq!(found.reason, "replay_turn_missing_locally");
            assert_eq!((found.start, found.index), (1, 1));
            assert_eq!((found.local_len, found.replay_len), (5, 15));
        }
        other => panic!("expected diverged, got {other:?}"),
    }
}

#[test]
fn a_prompt_zorai_retried_after_a_timeout_maps_to_its_single_local_turn() {
    let local = vec![
        local_user("u1", "Run the eval"),
        local_user("u2", "Status?"),
        local_assistant("a2", "Done"),
    ];
    let replay = entries(vec![
        user("Run the eval"),
        said("Starting"),
        user("Run the eval"),
        said("Still running"),
        user("Run the eval"),
        said("Finished"),
        user("Status?"),
        said("Done"),
        user("Next"),
        said("Ok"),
    ]);

    match plan_refresh(&local, &replay) {
        RefreshPlan::Stale { fresh, .. } => assert_eq!(
            fresh.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["ag_s1_8", "ag_s1_9"],
            "agy records each automatic retry as a turn; they must not read as divergence"
        ),
        other => panic!("expected stale, got {other:?}"),
    }
}

#[tokio::test]
async fn applied_updates_and_replaced_partials_survive_a_reload_from_history() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![local_user("u1", "Fix it"), local_assistant("a1", "Working")],
    )
    .await;
    engine.persist_thread_by_id("thread_ag").await;
    let replay = entries(vec![user("Fix it"), said("Working on it. Done.")]);

    let outcome = engine
        .merge_antigravity_replay("thread_ag", "s1", &replay, true)
        .await;
    assert_eq!((outcome.status, outcome.applied), ("stale", true));

    let persisted = engine
        .history
        .list_messages("thread_ag", None)
        .await
        .expect("persisted messages");
    assert_eq!(
        persisted
            .iter()
            .map(|m| (m.id.as_str(), m.content.as_str()))
            .collect::<Vec<_>>(),
        vec![("u1", "Fix it"), ("ag_s1_1", "Working on it. Done.")],
        "the partial reply must not come back on reload and the complete one must be saved"
    );
}

#[test]
fn only_known_refresh_modes_are_accepted() {
    assert_eq!(RefreshMode::parse("apply"), Some(RefreshMode::Apply));
    assert_eq!(
        RefreshMode::parse("import_copy"),
        Some(RefreshMode::OpenCopy)
    );
    assert_eq!(RefreshMode::parse("replace"), Some(RefreshMode::Replace));
    assert_eq!(RefreshMode::parse("delete"), None);
}
