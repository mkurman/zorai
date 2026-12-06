use super::antigravity_transcript::{
    app_session_listings, app_transcript_path, is_app_only_session, transcript_entries,
};
use super::claude_session_import::{ImportTally, ImportedSession};
use super::claude_session_parse::{ImportEntry, ImportItem};
use super::*;

pub(crate) const IMPORTED_THREAD_PREFIX: &str = "thread_antigravity_";

fn imported_thread_id(session_id: &str) -> String {
    format!("{IMPORTED_THREAD_PREFIX}{session_id}")
}

#[derive(Debug, Clone, PartialEq)]
struct AntigravitySessionSummary {
    session_id: String,
    title: String,
    project: String,
    updated_at: u64,
}

fn session_summary(value: &serde_json::Value) -> Option<AntigravitySessionSummary> {
    let session_id = value.get("sessionId")?.as_str()?.trim().to_string();
    if session_id.is_empty() {
        return None;
    }
    let text = |key: &str| {
        value
            .get(key)
            .and_then(|value| value.as_str())
            .map(str::trim)
            .unwrap_or_default()
            .to_string()
    };
    let title = Some(text("title"))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| "Antigravity session".to_string());
    let updated_at = match value.get("updatedAt") {
        Some(serde_json::Value::String(stamp)) => chrono::DateTime::parse_from_rfc3339(stamp)
            .map(|time| time.timestamp_millis().max(0) as u64)
            .unwrap_or(0),
        Some(serde_json::Value::Number(number)) => number
            .as_u64()
            .map(|value| {
                if value < 100_000_000_000 {
                    value * 1000
                } else {
                    value
                }
            })
            .unwrap_or(0),
        _ => 0,
    };
    Some(AntigravitySessionSummary {
        session_id,
        title,
        project: text("cwd"),
        updated_at,
    })
}

async fn with_app_sessions(mut listed: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let app = tokio::task::spawn_blocking(app_session_listings)
        .await
        .unwrap_or_default();
    for session in app {
        let id = session.get("sessionId").and_then(|value| value.as_str());
        if !listed
            .iter()
            .any(|known| known.get("sessionId").and_then(|value| value.as_str()) == id)
        {
            listed.push(session);
        }
    }
    listed
}

pub(super) fn replay_entries(
    session_id: &str,
    updates: &[serde_json::Value],
    updated_at: u64,
) -> Vec<ImportEntry> {
    let mut items: Vec<ImportItem> = Vec::new();
    for update in updates {
        if update.get("sessionUpdate").and_then(|value| value.as_str())
            == Some("user_message_chunk")
        {
            let text = update
                .pointer("/content/text")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            match items.last_mut() {
                Some(ImportItem::User { text: current }) => current.push_str(text),
                _ if !text.is_empty() => items.push(ImportItem::User {
                    text: text.to_string(),
                }),
                _ => {}
            }
            continue;
        }
        for item in llm_client::acp_update_items(update) {
            match item {
                llm_client::AcpItem::Text(text) => match items.last_mut() {
                    Some(ImportItem::Assistant { text: current, .. }) => current.push_str(&text),
                    _ => items.push(ImportItem::Assistant {
                        text,
                        reasoning: None,
                    }),
                },
                llm_client::AcpItem::Reasoning(text) => match items.last_mut() {
                    Some(ImportItem::Assistant {
                        text: current,
                        reasoning,
                    }) if current.is_empty() => {
                        reasoning.get_or_insert_with(String::new).push_str(&text)
                    }
                    _ => items.push(ImportItem::Assistant {
                        text: String::new(),
                        reasoning: Some(text),
                    }),
                },
                llm_client::AcpItem::ToolCall {
                    id,
                    name,
                    arguments,
                } => items.push(ImportItem::ToolCall {
                    id,
                    name,
                    arguments,
                }),
                llm_client::AcpItem::ToolResult {
                    id,
                    content,
                    is_error,
                } => items.push(ImportItem::ToolResult {
                    id,
                    content,
                    is_error,
                }),
            }
        }
    }
    let answered: std::collections::HashSet<String> = items
        .iter()
        .filter_map(|item| match item {
            ImportItem::ToolResult { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect();
    let items: Vec<ImportItem> = items
        .into_iter()
        .flat_map(|item| match &item {
            ImportItem::ToolCall { id, .. } if !answered.contains(id) => {
                let result = ImportItem::ToolResult {
                    id: id.clone(),
                    content: String::new(),
                    is_error: false,
                };
                vec![item, result]
            }
            _ => vec![item],
        })
        .collect();
    let count = items.len() as u64;
    items
        .into_iter()
        .enumerate()
        .map(|(index, item)| ImportEntry {
            id: format!("ag_{session_id}_{index}"),
            timestamp: updated_at.saturating_sub(count - index as u64),
            item,
        })
        .collect()
}

impl AgentEngine {
    pub(crate) async fn list_antigravity_sessions(&self) -> Result<serde_json::Value> {
        let (listed, _) = llm_client::antigravity_sessions(&[]).await?;
        let listed = with_app_sessions(listed).await;
        let owned = self.zorai_owned_external_sessions().await;
        let mut sessions = Vec::new();
        for summary in listed.iter().filter_map(session_summary) {
            if owned.contains(&summary.session_id) {
                continue;
            }
            let status = match self
                .get_thread(&imported_thread_id(&summary.session_id))
                .await
            {
                None => "new",
                Some(thread) if thread.updated_at < summary.updated_at => "updated",
                Some(_) => "imported",
            };
            sessions.push(serde_json::json!({
                "session_id": summary.session_id,
                "title": summary.title,
                "project": summary.project,
                "updated_at": summary.updated_at,
                "message_count": 0,
                "status": status,
                "resumable": !is_app_only_session(&summary.session_id),
            }));
        }
        sessions
            .sort_by_key(|session| std::cmp::Reverse(session["updated_at"].as_u64().unwrap_or(0)));
        Ok(serde_json::json!({ "sessions": sessions }))
    }

    pub(crate) async fn import_antigravity_sessions(
        &self,
        agent_id: &str,
        session_ids: &[String],
    ) -> Result<serde_json::Value> {
        let (app_ids, cli_ids): (Vec<String>, Vec<String>) = session_ids
            .iter()
            .cloned()
            .partition(|session_id| is_app_only_session(session_id));
        let (listed, replays) = llm_client::antigravity_sessions(&cli_ids).await?;
        let listed = with_app_sessions(listed).await;
        let summaries: Vec<AntigravitySessionSummary> =
            listed.iter().filter_map(session_summary).collect();
        let mut sources: Vec<(String, Vec<ImportEntry>, bool)> = Vec::new();
        for (session_id, updates) in replays {
            let updated_at = summaries
                .iter()
                .find(|summary| summary.session_id == session_id)
                .map(|summary| summary.updated_at)
                .unwrap_or(0);
            let entries = replay_entries(&session_id, &updates, updated_at);
            sources.push((session_id, entries, true));
        }
        for session_id in app_ids {
            let id = session_id.clone();
            let entries = tokio::task::spawn_blocking(move || {
                app_transcript_path(&id)
                    .and_then(|path| std::fs::read_to_string(path).ok())
                    .map(|text| transcript_entries(&id, &text))
                    .unwrap_or_default()
            })
            .await
            .unwrap_or_default();
            sources.push((session_id, entries, false));
        }
        let mut tally = ImportTally::default();
        for session_id in session_ids {
            let source = sources
                .iter()
                .find(|(id, entries, _)| id == session_id && !entries.is_empty());
            let summary = summaries
                .iter()
                .find(|summary| &summary.session_id == session_id);
            let (Some((_, entries, resumable)), Some(summary)) = (source, summary) else {
                tracing::warn!(%session_id, "Antigravity session could not be imported");
                tally.fail();
                continue;
            };
            let outcome = self
                .import_session_entries(ImportedSession {
                    thread_id: imported_thread_id(session_id),
                    title: &summary.title,
                    agent_id,
                    entries,
                    updated_at: summary.updated_at,
                    provider_id: zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
                    model: "",
                    upstream_session: resumable.then_some(session_id.as_str()),
                })
                .await;
            tally.record(outcome);
        }
        Ok(tally.to_json())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn app_conversations_without_a_resumable_session_are_still_saved_to_history() {
        let root = tempfile::tempdir().expect("tempdir");
        let manager = crate::session_manager::SessionManager::new_test(root.path()).await;
        let engine = AgentEngine::new_test(manager, AgentConfig::default(), root.path()).await;
        let thread_id = imported_thread_id("app-only");
        let entries = vec![ImportEntry {
            id: "ag_app-only_s0".to_string(),
            timestamp: 1_000,
            item: ImportItem::User {
                text: "Review msenv2".to_string(),
            },
        }];
        engine
            .import_session_entries(ImportedSession {
                thread_id: thread_id.clone(),
                title: "Grpo Agent Environment Review",
                agent_id: "",
                entries: &entries,
                updated_at: 2_000,
                provider_id: zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
                model: "",
                upstream_session: None,
            })
            .await;
        engine.threads.write().await.remove(&thread_id);
        let restored = engine
            .restore_thread_from_db(&thread_id)
            .await
            .expect("imported thread must survive outside daemon memory");
        assert_eq!(restored.title, "Grpo Agent Environment Review");
        assert_eq!(restored.upstream_thread_id, None);
    }

    #[test]
    fn listed_sessions_parse_iso_timestamps_and_fall_back_to_a_generic_title() {
        let summary = session_summary(&serde_json::json!({
            "sessionId": "s1", "cwd": "/work/app", "title": "", "updatedAt": "2026-11-27T16:42:23Z"
        }))
        .expect("summary");
        assert_eq!(summary.title, "Antigravity session");
        assert_eq!(summary.project, "/work/app");
        assert_eq!(summary.updated_at, 1_795_797_743_000);
        assert!(session_summary(&serde_json::json!({ "title": "no id" })).is_none());
    }

    #[test]
    fn replayed_chunks_merge_into_turns_and_unanswered_tools_still_close() {
        let updates = vec![
            serde_json::json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "Read " } }),
            serde_json::json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "note.txt" } }),
            serde_json::json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "Need the file." } }),
            serde_json::json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read note.txt", "kind": "read", "rawInput": {} }),
            serde_json::json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "It says " } }),
            serde_json::json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "hello." } }),
        ];
        let entries = replay_entries("s1", &updates, 10_000);
        let items: Vec<&ImportItem> = entries.iter().map(|entry| &entry.item).collect();
        assert_eq!(items.len(), 5);
        assert_eq!(
            items[0],
            &ImportItem::User {
                text: "Read note.txt".to_string()
            }
        );
        assert_eq!(
            items[1],
            &ImportItem::Assistant {
                text: String::new(),
                reasoning: Some("Need the file.".to_string())
            }
        );
        assert!(matches!(items[2], ImportItem::ToolCall { id, .. } if id == "t1"));
        assert!(
            matches!(items[3], ImportItem::ToolResult { id, is_error: false, .. } if id == "t1")
        );
        assert_eq!(
            items[4],
            &ImportItem::Assistant {
                text: "It says hello.".to_string(),
                reasoning: None
            }
        );
        assert_eq!(entries[0].id, "ag_s1_0");
        assert!(entries
            .windows(2)
            .all(|pair| pair[0].timestamp < pair[1].timestamp));
        assert_eq!(replay_entries("s1", &updates, 10_000), entries);
    }
}
