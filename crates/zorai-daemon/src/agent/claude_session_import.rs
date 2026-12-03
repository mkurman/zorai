use super::claude_session_parse::{
    imported_thread_id, list_session_summaries, session_entries, ImportEntry, ImportItem,
    IMPORTED_THREAD_PREFIX,
};
use super::*;

pub(super) fn import_message(
    entry: &ImportEntry,
    tool_names: &std::collections::HashMap<String, (String, String)>,
) -> AgentMessage {
    let base = AgentMessage {
        id: entry.id.clone(),
        ..AgentMessage::user(String::new(), entry.timestamp)
    };
    match &entry.item {
        ImportItem::User { text } => AgentMessage {
            content: text.clone(),
            ..base
        },
        ImportItem::Assistant { text, reasoning } => AgentMessage {
            role: MessageRole::Assistant,
            content: text.clone(),
            reasoning: reasoning.clone(),
            ..base
        },
        ImportItem::ToolCall {
            id,
            name,
            arguments,
        } => AgentMessage {
            role: MessageRole::Assistant,
            tool_calls: Some(vec![ToolCall {
                id: id.clone(),
                function: ToolFunction {
                    name: name.clone(),
                    arguments: arguments.clone(),
                },
                weles_review: None,
            }]),
            ..base
        },
        ImportItem::ToolResult {
            id,
            content,
            is_error,
        } => {
            let (name, arguments) = tool_names
                .get(id)
                .cloned()
                .unwrap_or_else(|| ("tool".to_string(), "{}".to_string()));
            AgentMessage {
                role: MessageRole::Tool,
                content: content.clone(),
                tool_call_id: Some(id.clone()),
                tool_name: Some(name),
                tool_arguments: Some(arguments),
                tool_status: Some(if *is_error { "error" } else { "done" }.to_string()),
                ..base
            }
        }
    }
}

impl AgentEngine {
    pub(crate) async fn zorai_owned_external_sessions(&self) -> std::collections::HashSet<String> {
        self.threads
            .read()
            .await
            .values()
            .filter_map(|thread| {
                let upstream = thread.upstream_thread_id.clone()?;
                let imported_from_it = thread.id.ends_with(upstream.as_str())
                    && (thread.id.starts_with(IMPORTED_THREAD_PREFIX)
                        || thread.id.starts_with(
                            super::antigravity_session_import::IMPORTED_THREAD_PREFIX,
                        ));
                (!imported_from_it).then_some(upstream)
            })
            .collect()
    }

    pub(crate) async fn list_claude_sessions(&self) -> serde_json::Value {
        let summaries = tokio::task::spawn_blocking(list_session_summaries)
            .await
            .unwrap_or_default();
        let owned = self.zorai_owned_external_sessions().await;
        let mut sessions = Vec::new();
        for summary in summaries {
            if owned.contains(&summary.session_id) {
                continue;
            }
            let imported = self
                .get_thread(&imported_thread_id(&summary.session_id))
                .await
                .map(|thread| {
                    thread
                        .messages
                        .iter()
                        .filter(|message| {
                            message.id.starts_with("cc_")
                                && matches!(
                                    message.role,
                                    MessageRole::User | MessageRole::Assistant
                                )
                                && !message.content.is_empty()
                        })
                        .count()
                });
            let status = match imported {
                None => "new",
                Some(count) if count < summary.message_count => "updated",
                Some(_) => "imported",
            };
            let mut value = serde_json::to_value(&summary).unwrap_or_default();
            value["status"] = serde_json::Value::String(status.to_string());
            sessions.push(value);
        }
        serde_json::json!({ "sessions": sessions })
    }

    pub(crate) async fn import_claude_sessions(
        &self,
        agent_id: &str,
        session_ids: &[String],
        model: &str,
    ) -> serde_json::Value {
        let summaries = tokio::task::spawn_blocking(list_session_summaries)
            .await
            .unwrap_or_default();
        let mut tally = ImportTally::default();
        for summary in summaries
            .into_iter()
            .filter(|summary| session_ids.contains(&summary.session_id))
        {
            let path = summary.path.clone();
            let entries = tokio::task::spawn_blocking(move || session_entries(&path))
                .await
                .unwrap_or_default();
            let outcome = self
                .import_session_entries(ImportedSession {
                    thread_id: imported_thread_id(&summary.session_id),
                    title: &summary.title,
                    agent_id,
                    entries: &entries,
                    updated_at: summary.updated_at,
                    provider_id: zorai_shared::providers::PROVIDER_ID_CLAUDE_CODE_CLI,
                    model,
                    upstream_session: Some(&summary.session_id),
                })
                .await;
            tally.record(outcome);
        }
        tally.to_json()
    }

    pub(crate) async fn import_session_entries(
        &self,
        session: ImportedSession<'_>,
    ) -> ImportOutcome {
        let ImportedSession {
            thread_id,
            title,
            agent_id,
            entries,
            updated_at,
            provider_id,
            model,
            upstream_session,
        } = session;
        let exists = self.get_thread(&thread_id).await.is_some();
        let target = if exists || agent_id.trim().is_empty() {
            None
        } else {
            Some(agent_id)
        };
        let (_, created) = self
            .get_or_create_thread_with_target(Some(&thread_id), title, target)
            .await;
        let added = {
            let mut threads = self.threads.write().await;
            let Some(thread) = threads.get_mut(&thread_id) else {
                return ImportOutcome::Unchanged;
            };
            let known_ids: std::collections::HashSet<String> = thread
                .messages
                .iter()
                .flat_map(|message| {
                    std::iter::once(message.id.clone()).chain(message.tool_call_id.clone())
                })
                .collect();
            let known_texts: std::collections::HashSet<(bool, String)> = thread
                .messages
                .iter()
                .filter(|message| !message.content.trim().is_empty())
                .map(|message| {
                    (
                        message.role == MessageRole::User,
                        message.content.trim().to_string(),
                    )
                })
                .collect();
            let tool_names: std::collections::HashMap<String, (String, String)> = entries
                .iter()
                .filter_map(|entry| match &entry.item {
                    ImportItem::ToolCall {
                        id,
                        name,
                        arguments,
                    } => Some((id.clone(), (name.clone(), arguments.clone()))),
                    _ => None,
                })
                .collect();
            let fresh: Vec<AgentMessage> = entries
                .iter()
                .filter(|entry| !known_ids.contains(&entry.id))
                .filter(|entry| match &entry.item {
                    ImportItem::User { text } => {
                        !known_texts.contains(&(true, text.trim().to_string()))
                    }
                    ImportItem::Assistant { text, .. } => {
                        text.trim().is_empty()
                            || !known_texts.contains(&(false, text.trim().to_string()))
                    }
                    ImportItem::ToolCall { id, .. } | ImportItem::ToolResult { id, .. } => {
                        !known_ids.contains(id)
                    }
                })
                .map(|entry| import_message(entry, &tool_names))
                .collect();
            let added = fresh.len();
            thread.messages.extend(fresh);
            if created {
                thread.created_at = thread
                    .messages
                    .first()
                    .map(|message| message.timestamp)
                    .unwrap_or(thread.created_at);
            }
            thread.updated_at = updated_at.max(thread.created_at);
            added
        };
        let outcome = if created {
            self.rename_thread(&thread_id, title).await;
            ImportOutcome::Imported
        } else if added > 0 {
            let _ = self.event_tx.send(AgentEvent::ThreadReloadRequired {
                thread_id: thread_id.clone(),
            });
            ImportOutcome::Updated
        } else {
            ImportOutcome::Unchanged
        };
        match upstream_session {
            Some(session_id) => {
                self.update_thread_upstream_state(
                    &thread_id,
                    provider_id,
                    model,
                    ApiTransport::NativeAssistant,
                    None,
                    Some(session_id.to_string()),
                )
                .await
            }
            None => self.persist_thread_by_id(&thread_id).await,
        }
        outcome
    }
}

pub(crate) struct ImportedSession<'a> {
    pub thread_id: String,
    pub title: &'a str,
    pub agent_id: &'a str,
    pub entries: &'a [ImportEntry],
    pub updated_at: u64,
    pub provider_id: &'a str,
    pub model: &'a str,
    pub upstream_session: Option<&'a str>,
}

pub(crate) enum ImportOutcome {
    Imported,
    Updated,
    Unchanged,
}

#[derive(Default)]
pub(crate) struct ImportTally {
    imported: usize,
    updated: usize,
    unchanged: usize,
    failed: usize,
}

impl ImportTally {
    pub(crate) fn record(&mut self, outcome: ImportOutcome) {
        match outcome {
            ImportOutcome::Imported => self.imported += 1,
            ImportOutcome::Updated => self.updated += 1,
            ImportOutcome::Unchanged => self.unchanged += 1,
        }
    }

    pub(crate) fn fail(&mut self) {
        self.failed += 1;
    }

    pub(crate) fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "imported": self.imported, "updated": self.updated, "unchanged": self.unchanged, "failed": self.failed })
    }
}
