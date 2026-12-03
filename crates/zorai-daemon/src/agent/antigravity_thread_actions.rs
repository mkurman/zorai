use super::antigravity_session_import::IMPORTED_THREAD_PREFIX;
use super::antigravity_thread_refresh::{restamp, AntigravityRefresh};
use super::claude_session_import::{import_message, ImportedSession};
use super::claude_session_parse::{ImportEntry, ImportItem};
use super::*;

pub(super) fn copy_thread_id(thread_id: &str, session_id: &str) -> String {
    let imported = format!("{IMPORTED_THREAD_PREFIX}{session_id}");
    if imported == thread_id {
        format!("{imported}_copy")
    } else {
        imported
    }
}

pub(super) fn replay_messages(entries: &[ImportEntry], after: u64) -> Vec<AgentMessage> {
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
    let mut messages: Vec<AgentMessage> = entries
        .iter()
        .map(|entry| import_message(entry, &tool_names))
        .collect();
    restamp(&mut messages, after);
    messages
}

impl AgentEngine {
    pub(super) async fn open_antigravity_copy(
        &self,
        thread_id: &str,
        session_id: &str,
        entries: &[ImportEntry],
    ) -> AntigravityRefresh {
        let title = self
            .threads
            .read()
            .await
            .get(thread_id)
            .map(|thread| format!("{} (Antigravity copy)", thread.title))
            .unwrap_or_else(|| "Antigravity copy".to_string());
        let copy_id = copy_thread_id(thread_id, session_id);
        self.import_session_entries(ImportedSession {
            thread_id: copy_id.clone(),
            title: &title,
            agent_id: "",
            entries,
            updated_at: now_millis(),
            provider_id: zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI,
            model: "",
            upstream_session: None,
        })
        .await;
        AntigravityRefresh {
            status: "imported",
            new_count: entries.len() as u32,
            applied: true,
            error: None,
            target_thread_id: Some(copy_id),
        }
    }

    pub(super) async fn replace_with_antigravity_copy(
        &self,
        thread_id: &str,
        entries: &[ImportEntry],
    ) -> AntigravityRefresh {
        if self.thread_is_streaming(thread_id).await {
            return AntigravityRefresh::failed("busy", "A turn is running on this thread.");
        }
        if entries.is_empty() {
            return AntigravityRefresh::failed(
                "unavailable",
                "Antigravity's copy of this thread is empty.",
            );
        }
        self.persist_thread_by_id(thread_id).await;
        let last_id = self
            .threads
            .read()
            .await
            .get(thread_id)
            .and_then(|thread| thread.messages.last().map(|message| message.id.clone()));
        let backup = match last_id {
            Some(message_id) => match self
                .session_manager
                .fork_agent_thread(thread_id, &message_id)
                .await
            {
                Ok((backup_id, _)) => Some(backup_id),
                Err(error) => {
                    return AntigravityRefresh::failed(
                        "unavailable",
                        format!("Could not back up the thread before replacing it: {error}"),
                    )
                }
            },
            None => None,
        };
        if self.thread_is_streaming(thread_id).await {
            return AntigravityRefresh::failed("busy", "A turn is running on this thread.");
        }
        let removed: Vec<String> = {
            let mut threads = self.threads.write().await;
            let Some(thread) = threads.get_mut(thread_id) else {
                return AntigravityRefresh::failed("unavailable", "Thread not found.");
            };
            let after = thread
                .messages
                .iter()
                .map(|message| message.timestamp)
                .max()
                .unwrap_or(0);
            let replacement = replay_messages(entries, after);
            let kept: std::collections::HashSet<&str> = replacement
                .iter()
                .map(|message| message.id.as_str())
                .collect();
            let removed = thread
                .messages
                .iter()
                .filter(|message| !kept.contains(message.id.as_str()))
                .map(|message| message.id.clone())
                .collect();
            thread.messages = replacement;
            thread.updated_at = now_millis();
            removed
        };
        let removed_refs: Vec<&str> = removed.iter().map(String::as_str).collect();
        if let Err(error) = self.history.delete_messages(thread_id, &removed_refs).await {
            tracing::warn!(%thread_id, %error, "could not remove replaced messages from history");
        }
        self.persist_thread_by_id(thread_id).await;
        let _ = self.event_tx.send(AgentEvent::ThreadReloadRequired {
            thread_id: thread_id.to_string(),
        });
        AntigravityRefresh {
            status: "replaced",
            new_count: entries.len() as u32,
            applied: true,
            error: None,
            target_thread_id: backup,
        }
    }
}

#[cfg(test)]
#[path = "tests/antigravity_thread_actions.rs"]
mod tests;
