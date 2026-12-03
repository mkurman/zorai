use super::antigravity_session_import::replay_entries;
use super::claude_session_import::import_message;
use super::claude_session_parse::{ImportEntry, ImportItem};
use super::*;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AntigravityRefresh {
    pub status: &'static str,
    pub new_count: u32,
    pub applied: bool,
    pub error: Option<String>,
    pub target_thread_id: Option<String>,
}

impl AntigravityRefresh {
    pub(super) fn failed(status: &'static str, error: impl Into<String>) -> Self {
        Self {
            status,
            new_count: 0,
            applied: false,
            error: Some(error.into()),
            target_thread_id: None,
        }
    }
}

#[derive(Debug)]
enum RefreshPlan {
    UpToDate,
    Stale {
        replace_last: bool,
        fresh: Vec<AgentMessage>,
    },
    Diverged(Mismatch),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum RefreshMode {
    Check,
    Apply,
    OpenCopy,
    Replace,
}

impl RefreshMode {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "check" => Some(Self::Check),
            "apply" => Some(Self::Apply),
            "import_copy" => Some(Self::OpenCopy),
            "replace" => Some(Self::Replace),
            _ => None,
        }
    }
}

pub(super) fn restamp(messages: &mut [AgentMessage], after: u64) {
    let base = now_millis().max(after.saturating_add(1));
    for (index, message) in messages.iter_mut().enumerate() {
        message.timestamp = base + index as u64;
    }
}

struct Turn {
    user: String,
    text: String,
    entries: std::ops::Range<usize>,
}

fn normalize(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn zorai_turns(messages: &[AgentMessage]) -> Vec<Turn> {
    let mut turns: Vec<Turn> = Vec::new();
    for message in messages
        .iter()
        .filter(|message| message.message_kind == AgentMessageKind::Normal)
    {
        match message.role {
            MessageRole::User => turns.push(Turn {
                user: normalize(&message.content),
                text: String::new(),
                entries: 0..0,
            }),
            MessageRole::Assistant => {
                if let Some(turn) = turns.last_mut() {
                    turn.text.push_str(&message.content);
                }
            }
            _ => {}
        }
    }
    for turn in &mut turns {
        turn.text = normalize(&turn.text);
    }
    turns
}

fn replay_turns(entries: &[ImportEntry]) -> Vec<Turn> {
    let mut turns: Vec<Turn> = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        match &entry.item {
            ImportItem::User { text } => turns.push(Turn {
                user: normalize(text),
                text: String::new(),
                entries: index..index + 1,
            }),
            item => {
                if let Some(turn) = turns.last_mut() {
                    if let ImportItem::Assistant { text, .. } = item {
                        turn.text.push_str(text);
                    }
                    turn.entries.end = index + 1;
                }
            }
        }
    }
    for turn in &mut turns {
        turn.text = normalize(&turn.text);
    }
    turns
}

fn sent_as(replayed: &str, local: &str) -> bool {
    replayed == local || (!local.is_empty() && replayed.contains(local))
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Mismatch {
    pub start: usize,
    pub index: usize,
    pub reason: &'static str,
    pub local_len: usize,
    pub replay_len: usize,
    pub common_prefix: usize,
}

fn common_prefix(left: &str, right: &str) -> usize {
    left.chars()
        .zip(right.chars())
        .take_while(|(a, b)| a == b)
        .count()
}

fn mismatch(
    start: usize,
    index: usize,
    reason: &'static str,
    ours: &str,
    theirs: &str,
) -> Mismatch {
    Mismatch {
        start,
        index,
        reason,
        local_len: ours.chars().count(),
        replay_len: theirs.chars().count(),
        common_prefix: common_prefix(ours, theirs),
    }
}

fn compatible(ours: &Turn, theirs: &Turn) -> bool {
    sent_as(&theirs.user, &ours.user) && theirs.text.starts_with(&ours.text)
}

struct Alignment {
    last_local: usize,
    last_replay: usize,
}

fn align(local: &[Turn], replay: &[Turn]) -> Result<Option<Alignment>, Mismatch> {
    let mut cursor = 0;
    let mut last: Option<Alignment> = None;
    for (index, theirs) in replay.iter().enumerate() {
        let retried = index > 0 && replay[index - 1].user == theirs.user;
        if let Some(previous) = last.as_ref().filter(|_| retried) {
            if compatible(&local[previous.last_local], theirs) {
                last = Some(Alignment {
                    last_local: previous.last_local,
                    last_replay: index,
                });
                continue;
            }
        }
        match (cursor..local.len()).find(|&candidate| compatible(&local[candidate], theirs)) {
            Some(found) => {
                last = Some(Alignment {
                    last_local: found,
                    last_replay: index,
                });
                cursor = found + 1;
            }
            None => {
                let later = replay[index + 1..]
                    .iter()
                    .any(|next| local[cursor..].iter().any(|ours| compatible(ours, next)));
                if later {
                    let ours = local
                        .get(cursor)
                        .map(|turn| turn.user.as_str())
                        .unwrap_or("");
                    return Err(mismatch(
                        cursor,
                        index,
                        "replay_turn_missing_locally",
                        ours,
                        &theirs.user,
                    ));
                }
                break;
            }
        }
    }
    if last.is_none() && !local.is_empty() {
        let first = replay.first().map(|turn| turn.user.as_str()).unwrap_or("");
        return Err(mismatch(0, 0, "no_common_turn", &local[0].user, first));
    }
    Ok(last)
}

fn known_tool_ids(messages: &[AgentMessage]) -> std::collections::HashSet<String> {
    messages
        .iter()
        .flat_map(|message| {
            message
                .tool_calls
                .iter()
                .flatten()
                .map(|call| call.id.clone())
                .chain(message.tool_call_id.clone())
        })
        .collect()
}

fn plan_refresh(messages: &[AgentMessage], entries: &[ImportEntry]) -> RefreshPlan {
    let local = zorai_turns(messages);
    let replay = replay_turns(entries);
    let alignment = match align(&local, &replay) {
        Ok(alignment) => alignment,
        Err(found) => return RefreshPlan::Diverged(found),
    };
    let (matched, partial, local_tail, partial_text) = match &alignment {
        Some(found) => (
            found.last_replay + 1,
            replay[found.last_replay].text != local[found.last_local].text,
            found.last_local + 1 == local.len(),
            !local[found.last_local].text.is_empty(),
        ),
        None => (0, false, true, false),
    };
    if !partial && matched == replay.len() {
        return RefreshPlan::UpToDate;
    }
    let replace_last = partial
        && partial_text
        && local_tail
        && messages.last().is_some_and(|message| {
            message.role == MessageRole::Assistant
                && message.message_kind == AgentMessageKind::Normal
                && !message.content.trim().is_empty()
        });
    let first_new = if partial { matched - 1 } else { matched };
    let known = &known_tool_ids(messages);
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
    let fresh: Vec<AgentMessage> = replay[first_new..]
        .iter()
        .enumerate()
        .flat_map(|(index, turn)| {
            let skip_user = partial && index == 0;
            entries[turn.entries.clone()]
                .iter()
                .filter(move |entry| match &entry.item {
                    ImportItem::User { .. } => !skip_user,
                    ImportItem::ToolCall { id, .. } | ImportItem::ToolResult { id, .. } => {
                        !known.contains(id)
                    }
                    ImportItem::Assistant { .. } => true,
                })
                .collect::<Vec<_>>()
        })
        .map(|entry| import_message(entry, &tool_names))
        .collect();
    RefreshPlan::Stale {
        replace_last,
        fresh,
    }
}

impl AgentEngine {
    pub(super) async fn thread_is_streaming(&self, thread_id: &str) -> bool {
        self.stream_cancellations
            .lock()
            .await
            .contains_key(thread_id)
    }

    pub(crate) async fn refresh_antigravity_thread(
        &self,
        thread_id: &str,
        mode: RefreshMode,
    ) -> AntigravityRefresh {
        self.ensure_thread_messages_loaded(thread_id).await;
        let session_id = {
            let threads = self.threads.read().await;
            let Some(thread) = threads.get(thread_id) else {
                return AntigravityRefresh::failed("unavailable", "Thread not found.");
            };
            let upstream = thread
                .upstream_thread_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            match (thread.upstream_provider.as_deref(), upstream) {
                (Some(zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI), Some(session)) => {
                    session.to_string()
                }
                _ => {
                    return AntigravityRefresh::failed(
                        "unavailable",
                        "This thread is not linked to an Antigravity session.",
                    )
                }
            }
        };
        if mode != RefreshMode::OpenCopy && self.thread_is_streaming(thread_id).await {
            return AntigravityRefresh::failed("busy", "A turn is running on this thread.");
        }
        let replay = match llm_client::antigravity_sessions(std::slice::from_ref(&session_id)).await
        {
            Ok((_, replays)) => replays.into_iter().find(|(id, _)| id == &session_id),
            Err(error) => return AntigravityRefresh::failed("unavailable", error.to_string()),
        };
        let Some((_, updates)) = replay else {
            return AntigravityRefresh::failed(
                "unavailable",
                "Antigravity could not load this session.",
            );
        };
        let entries = replay_entries(&session_id, &updates, now_millis());
        match mode {
            RefreshMode::Check => {
                self.merge_antigravity_replay(thread_id, &session_id, &entries, false)
                    .await
            }
            RefreshMode::Apply => {
                self.merge_antigravity_replay(thread_id, &session_id, &entries, true)
                    .await
            }
            RefreshMode::OpenCopy => {
                self.open_antigravity_copy(thread_id, &session_id, &entries)
                    .await
            }
            RefreshMode::Replace => {
                self.replace_with_antigravity_copy(thread_id, &entries)
                    .await
            }
        }
    }

    async fn merge_antigravity_replay(
        &self,
        thread_id: &str,
        session_id: &str,
        entries: &[ImportEntry],
        apply: bool,
    ) -> AntigravityRefresh {
        if apply && self.thread_is_streaming(thread_id).await {
            return AntigravityRefresh::failed("busy", "A turn is running on this thread.");
        }
        let (new_count, status, removed) = {
            let mut threads = self.threads.write().await;
            let Some(thread) = threads.get_mut(thread_id) else {
                return AntigravityRefresh::failed("unavailable", "Thread not found.");
            };
            match plan_refresh(&thread.messages, entries) {
                RefreshPlan::UpToDate => (0, "up_to_date", None),
                RefreshPlan::Diverged(found) => {
                    tracing::info!(
                        %thread_id,
                        %session_id,
                        zorai_turns = zorai_turns(&thread.messages).len(),
                        replay_turns = replay_turns(entries).len(),
                        local_turn = found.start,
                        replay_turn = found.index,
                        reason = found.reason,
                        local_len = found.local_len,
                        replay_len = found.replay_len,
                        common_prefix = found.common_prefix,
                        "Antigravity's copy diverged from the Zorai thread"
                    );
                    (0, "diverged", None)
                }
                RefreshPlan::Stale {
                    replace_last,
                    mut fresh,
                } => {
                    let count = fresh.len() as u32;
                    let mut removed = None;
                    if apply {
                        let after = thread
                            .messages
                            .iter()
                            .map(|message| message.timestamp)
                            .max()
                            .unwrap_or(0);
                        restamp(&mut fresh, after);
                        if replace_last {
                            removed = thread.messages.pop().map(|message| message.id);
                        }
                        thread.messages.extend(fresh);
                        thread.updated_at = now_millis();
                    }
                    (count, "stale", apply.then_some(removed))
                }
            }
        };
        let applied = removed.is_some();
        if let Some(Some(message_id)) = removed {
            if let Err(error) = self
                .history
                .delete_messages(thread_id, &[message_id.as_str()])
                .await
            {
                tracing::warn!(%thread_id, %error, "could not remove the replaced partial reply");
            }
        }
        if applied {
            self.persist_thread_by_id(thread_id).await;
            let _ = self.event_tx.send(AgentEvent::ThreadReloadRequired {
                thread_id: thread_id.to_string(),
            });
        }
        AntigravityRefresh {
            status,
            new_count,
            applied,
            error: None,
            target_thread_id: None,
        }
    }
}

#[cfg(test)]
#[path = "tests/antigravity_thread_refresh.rs"]
pub(crate) mod tests;
