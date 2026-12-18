use super::*;

async fn seed_thread(store: &HistoryStore, thread_id: &str, rows: &[(&str, &str)]) -> Result<()> {
    store
        .create_thread(&AgentDbThread {
            id: thread_id.to_string(),
            workspace_id: None,
            surface_id: None,
            pane_id: None,
            agent_name: Some("test-agent".to_string()),
            title: "User turn window".to_string(),
            created_at: 1,
            updated_at: 1,
            message_count: 0,
            total_tokens: 0,
            last_preview: String::new(),
            metadata_json: None,
        })
        .await?;
    for (index, (id, role)) in rows.iter().enumerate() {
        store
            .add_message(&AgentDbMessage {
                reasoning_tokens: None,
                thinking_ms: None,
                id: id.to_string(),
                thread_id: thread_id.to_string(),
                created_at: index as i64 + 1,
                role: role.to_string(),
                content: format!("{id} content"),
                provider: None,
                model: None,
                input_tokens: Some(0),
                output_tokens: Some(0),
                total_tokens: Some(0),
                cost_usd: None,
                reasoning: None,
                tool_calls_json: None,
                metadata_json: None,
            })
            .await?;
    }
    Ok(())
}

fn ids(messages: &[AgentDbMessage]) -> Vec<&str> {
    messages.iter().map(|message| message.id.as_str()).collect()
}

const LONG_TURN: [(&str, &str); 9] = [
    ("user-1", "user"),
    ("assistant-1", "assistant"),
    ("user-2", "user"),
    ("tool-1", "tool"),
    ("tool-2", "tool"),
    ("tool-3", "tool"),
    ("tool-4", "tool"),
    ("tool-5", "tool"),
    ("assistant-2", "assistant"),
];

#[tokio::test]
async fn thread_page_reaches_back_to_the_user_message_that_started_the_turn() -> Result<()> {
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-latest";
    seed_thread(&store, thread_id, &LONG_TURN).await?;

    let (messages, total, start, end) = store
        .list_message_window_from_user_turn(thread_id, 3, 0)
        .await?;

    assert_eq!(total, 9);
    assert_eq!((start, end), (2, 9));
    assert_eq!(
        ids(&messages),
        vec![
            "user-2",
            "tool-1",
            "tool-2",
            "tool-3",
            "tool-4",
            "tool-5",
            "assistant-2"
        ]
    );

    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn thread_page_keeps_the_limit_when_it_already_holds_a_user_message() -> Result<()> {
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-within-limit";
    seed_thread(&store, thread_id, &LONG_TURN).await?;

    let (messages, _, start, end) = store
        .list_message_window_from_user_turn(thread_id, 3, 6)
        .await?;

    assert_eq!((start, end), (0, 3));
    assert_eq!(ids(&messages), vec!["user-1", "assistant-1", "user-2"]);

    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn older_page_without_a_user_message_extends_to_the_previous_user_message() -> Result<()> {
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-older";
    seed_thread(&store, thread_id, &LONG_TURN).await?;

    let (messages, _, start, end) = store
        .list_message_window_from_user_turn(thread_id, 2, 4)
        .await?;

    assert_eq!((start, end), (2, 5));
    assert_eq!(ids(&messages), vec!["user-2", "tool-1", "tool-2"]);

    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn plain_message_window_still_honours_the_exact_limit_for_history_tools() -> Result<()> {
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-plain";
    seed_thread(&store, thread_id, &LONG_TURN).await?;

    let (messages, _, start, end) = store.list_message_window(thread_id, 3, 0).await?;

    assert_eq!((start, end), (6, 9));
    assert_eq!(ids(&messages), vec!["tool-4", "tool-5", "assistant-2"]);

    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn collapsed_page_without_a_user_message_extends_to_the_previous_user_message() -> Result<()>
{
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-collapsed";
    seed_thread(
        &store,
        thread_id,
        &[
            ("user-1", "user"),
            ("assistant-1", "assistant"),
            ("assistant-2", "assistant"),
            ("assistant-3", "assistant"),
        ],
    )
    .await?;

    let (messages, _, start, end) = store
        .list_message_window_collapsing_tool_runs(thread_id, 1, 0)
        .await?;

    assert_eq!((start, end), (0, 4));
    assert_eq!(
        ids(&messages),
        vec!["user-1", "assistant-1", "assistant-2", "assistant-3"]
    );

    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn page_stays_as_is_when_the_thread_has_no_user_message_before_it() -> Result<()> {
    let (store, root) = make_test_store().await?;
    let thread_id = "thread-user-turn-none";
    seed_thread(
        &store,
        thread_id,
        &[
            ("system-1", "system"),
            ("assistant-1", "assistant"),
            ("assistant-2", "assistant"),
        ],
    )
    .await?;

    let (messages, _, start, end) = store
        .list_message_window_from_user_turn(thread_id, 1, 0)
        .await?;

    assert_eq!((start, end), (2, 3));
    assert_eq!(ids(&messages), vec!["assistant-2"]);

    fs::remove_dir_all(root)?;
    Ok(())
}
