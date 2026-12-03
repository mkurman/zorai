use super::super::antigravity_thread_refresh::tests::{
    engine_with_thread, entries, local_assistant, local_user, message_ids, said, user,
};
use super::*;

#[tokio::test]
async fn replacing_backs_up_the_thread_first_and_keeps_the_session_link() {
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
    let replay = entries(vec![user("Hi"), said("Antigravity answer")]);

    let outcome = engine
        .replace_with_antigravity_copy("thread_ag", &replay)
        .await;

    assert_eq!((outcome.status, outcome.applied), ("replaced", true));
    let backup = outcome.target_thread_id.expect("backup fork id");
    let backed_up = engine
        .history
        .list_messages(&backup, None)
        .await
        .expect("backup messages");
    assert_eq!(
        backed_up
            .iter()
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>(),
        vec!["Hi", "Zorai answer"]
    );
    let persisted = engine
        .history
        .list_messages("thread_ag", None)
        .await
        .expect("persisted messages");
    assert_eq!(
        persisted
            .iter()
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>(),
        vec!["Hi", "Antigravity answer"],
        "the old messages must not come back after a reload"
    );
    engine.threads.write().await.remove("thread_ag");
    let restored = engine
        .restore_thread_from_db("thread_ag")
        .await
        .expect("thread restored");
    assert_eq!(restored.upstream_thread_id.as_deref(), Some("s1"));
    assert_eq!(
        restored.upstream_provider.as_deref(),
        Some(zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI)
    );
}

#[tokio::test]
async fn replacing_is_refused_while_a_turn_runs() {
    let root = tempfile::tempdir().expect("tempdir");
    let engine = engine_with_thread(
        root.path(),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
        vec![local_user("u1", "Hi")],
    )
    .await;
    let _stream = engine.begin_stream_cancellation("thread_ag").await;

    let outcome = engine
        .replace_with_antigravity_copy("thread_ag", &entries(vec![user("Other")]))
        .await;

    assert_eq!((outcome.status, outcome.applied), ("busy", false));
    assert_eq!(message_ids(&engine).await, vec!["u1"]);
}

#[tokio::test]
async fn opening_antigravitys_copy_leaves_the_original_thread_untouched() {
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
    let replay = entries(vec![user("Hi"), said("Antigravity answer")]);

    let outcome = engine
        .open_antigravity_copy("thread_ag", "s1", &replay)
        .await;

    let copy_id = outcome.target_thread_id.expect("copy id");
    assert_eq!(copy_id, "thread_antigravity_s1");
    assert_eq!(message_ids(&engine).await, vec!["u1", "a1"]);
    let copy = engine.get_thread(&copy_id).await.expect("copy thread");
    assert_eq!(
        copy.messages
            .iter()
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>(),
        vec!["Hi", "Antigravity answer"]
    );
    assert_eq!(
        copy.upstream_thread_id, None,
        "the copy must not claim the live session"
    );
    assert_eq!(
        copy_thread_id("thread_antigravity_s1", "s1"),
        "thread_antigravity_s1_copy"
    );
}
