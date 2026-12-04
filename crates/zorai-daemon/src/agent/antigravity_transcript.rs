use super::claude_session_parse::{ImportEntry, ImportItem};

const TOOL_OUTPUT_MAX_CHARS: usize = 16_000;

fn gemini_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|home| home.join(".gemini"))
}

pub(crate) fn cli_session_exists(session_id: &str) -> bool {
    gemini_dir().is_some_and(|dir| {
        dir.join("antigravity-cli")
            .join("conversations")
            .join(format!("{session_id}.db"))
            .exists()
    })
}

pub(crate) fn app_transcript_path(session_id: &str) -> Option<std::path::PathBuf> {
    let path = gemini_dir()?
        .join("antigravity")
        .join("brain")
        .join(session_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript_full.jsonl");
    path.is_file().then_some(path)
}

pub(crate) fn is_app_only_session(session_id: &str) -> bool {
    !cli_session_exists(session_id) && app_transcript_path(session_id).is_some()
}

fn app_session_listing(id: &str, title: &str, uris: &str, modified: &str) -> serde_json::Value {
    let cwd = serde_json::from_str::<Vec<String>>(uris)
        .ok()
        .and_then(|uris| uris.into_iter().next())
        .map(|uri| uri.strip_prefix("file://").unwrap_or(&uri).to_string())
        .unwrap_or_default();
    let updated_at = chrono::DateTime::parse_from_str(modified, "%Y-%m-%d %H:%M:%S%.f%:z")
        .map(|time| time.timestamp_millis().max(0) as u64)
        .unwrap_or(0);
    serde_json::json!({ "sessionId": id, "title": title, "cwd": cwd, "updatedAt": updated_at })
}

pub(crate) fn app_session_listings() -> Vec<serde_json::Value> {
    let Some(path) =
        gemini_dir().map(|dir| dir.join("antigravity").join("conversation_summaries.db"))
    else {
        return Vec::new();
    };
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(connection) = rusqlite::Connection::open_with_flags(path, flags) else {
        return Vec::new();
    };
    let rows = connection
        .prepare(
            "SELECT conversation_id, title, workspace_uris, CAST(last_modified_time AS TEXT) FROM conversation_summaries \
             WHERE source != 'CORTEX_TRAJECTORY_SOURCE_CLI' AND nesting_depth = 0 AND killed = 0",
        )
        .and_then(|mut statement| {
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
        });
    match rows {
        Ok(rows) => rows
            .into_iter()
            .filter(|(id, ..)| app_transcript_path(id).is_some())
            .map(|(id, title, uris, modified)| app_session_listing(&id, &title, &uris, &modified))
            .collect(),
        Err(error) => {
            tracing::warn!(%error, "could not read Antigravity app conversations");
            Vec::new()
        }
    }
}

fn user_request(content: &str) -> String {
    match (
        content.find("<USER_REQUEST>"),
        content.find("</USER_REQUEST>"),
    ) {
        (Some(start), Some(end)) if end > start => content[start + "<USER_REQUEST>".len()..end]
            .trim()
            .to_string(),
        _ => content.trim().to_string(),
    }
}

fn tool_output(content: &str) -> String {
    let text = content
        .lines()
        .filter(|line| !line.starts_with("Created At: ") && !line.starts_with("Completed At: "))
        .collect::<Vec<_>>()
        .join("\n");
    let text = text.trim();
    if text.chars().count() > TOOL_OUTPUT_MAX_CHARS {
        format!(
            "{}\n… (truncated)",
            text.chars().take(TOOL_OUTPUT_MAX_CHARS).collect::<String>()
        )
    } else {
        text.to_string()
    }
}

pub(crate) fn transcript_entries(session_id: &str, transcript: &str) -> Vec<ImportEntry> {
    let mut entries = Vec::new();
    let mut pending: std::collections::VecDeque<String> = std::collections::VecDeque::new();
    for line in transcript.lines() {
        let Ok(step) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        let text = |key: &str| {
            step.get(key)
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .to_string()
        };
        let index = step
            .get("step_index")
            .and_then(|value| value.as_u64())
            .unwrap_or(0);
        let timestamp = chrono::DateTime::parse_from_rfc3339(&text("created_at"))
            .map(|time| time.timestamp_millis().max(0) as u64)
            .unwrap_or(0)
            + index % 1000;
        let mut push = |suffix: String, item: ImportItem| {
            entries.push(ImportEntry {
                id: format!("ag_{session_id}_s{index}{suffix}"),
                timestamp,
                item,
            })
        };
        match step.get("type").and_then(|value| value.as_str()) {
            Some("USER_INPUT") => {
                let request = user_request(&text("content"));
                if !request.is_empty() {
                    push(String::new(), ImportItem::User { text: request });
                }
            }
            Some("PLANNER_RESPONSE") => {
                let content = text("content");
                let thinking = text("thinking");
                if !content.trim().is_empty() || !thinking.trim().is_empty() {
                    push(
                        String::new(),
                        ImportItem::Assistant {
                            text: content,
                            reasoning: Some(thinking).filter(|value| !value.trim().is_empty()),
                        },
                    );
                }
                let calls = step
                    .get("tool_calls")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                for (position, call) in calls.iter().enumerate() {
                    let id = format!("ag_{session_id}_s{index}_t{position}");
                    pending.push_back(id.clone());
                    push(
                        format!("_c{position}"),
                        ImportItem::ToolCall {
                            id,
                            name: call
                                .get("name")
                                .and_then(|value| value.as_str())
                                .unwrap_or("tool")
                                .to_string(),
                            arguments: call
                                .get("args")
                                .cloned()
                                .filter(|value| value.is_object())
                                .unwrap_or_else(|| serde_json::json!({}))
                                .to_string(),
                        },
                    );
                }
            }
            Some("GENERIC") => {
                if let Some(id) = pending.pop_front() {
                    let failed = text("status") == "ERROR";
                    let output = tool_output(&text("content"));
                    let content = match (failed, output.is_empty()) {
                        (true, true) => text("error"),
                        _ => output,
                    };
                    push(
                        String::new(),
                        ImportItem::ToolResult {
                            id,
                            content,
                            is_error: failed,
                        },
                    );
                }
            }
            _ => {}
        }
    }
    for id in pending {
        entries.push(ImportEntry {
            id: format!("{id}_open"),
            timestamp: entries.last().map(|entry| entry.timestamp).unwrap_or(0),
            item: ImportItem::ToolResult {
                id,
                content: String::new(),
                is_error: false,
            },
        });
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_conversations_list_with_their_workspace_and_modified_time() {
        let listing = app_session_listing(
            "c1",
            "Grpo Agent Environment Review",
            r#"["file:///mnt/e/gitlab/ai/grpo-llm-evaluator","file:///tmp"]"#,
            "2026-11-23 09:35:30.404551476+00:00",
        );
        assert_eq!(listing["sessionId"], "c1");
        assert_eq!(listing["title"], "Grpo Agent Environment Review");
        assert_eq!(listing["cwd"], "/mnt/e/gitlab/ai/grpo-llm-evaluator");
        assert_eq!(listing["updatedAt"], 1_795_426_530_404u64);
    }

    #[test]
    fn app_transcripts_become_turns_with_tool_outputs_paired_in_order() {
        let transcript = [
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","created_at":"2026-11-24T17:44:10Z","content":"<USER_REQUEST>\nReview msenv2\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-11-24T17:44:11Z","thinking":"Plan the review","tool_calls":[{"name":"read_file","args":{"Path":"a.py"}},{"name":"run_command","args":{"CommandLine":"ls"}}]}"#,
            r#"{"step_index":2,"type":"GENERIC","status":"DONE","created_at":"2026-11-24T17:44:12Z","content":"Created At: x\nCompleted At: y\nfile body"}"#,
            r#"{"step_index":3,"type":"GENERIC","status":"ERROR","created_at":"2026-11-24T17:44:13Z","error":"task is not running","content":"Created At: x\nCompleted At: y"}"#,
            r#"{"step_index":4,"type":"SYSTEM_MESSAGE","status":"DONE","created_at":"2026-11-24T17:44:14Z","content":"Reminder"}"#,
            r#"{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-11-24T17:44:15Z","content":"Verdict: wait","tool_calls":[{"name":"update_focus","args":{}}]}"#,
        ]
        .join("\n");
        let entries = transcript_entries("s1", &transcript);
        let items: Vec<&ImportItem> = entries.iter().map(|entry| &entry.item).collect();
        assert_eq!(
            items[0],
            &ImportItem::User {
                text: "Review msenv2".into()
            }
        );
        assert_eq!(
            items[1],
            &ImportItem::Assistant {
                text: String::new(),
                reasoning: Some("Plan the review".into())
            }
        );
        assert!(matches!(items[2], ImportItem::ToolCall { name, .. } if name == "read_file"));
        assert_eq!(
            items[4],
            &ImportItem::ToolResult {
                id: "ag_s1_s1_t0".into(),
                content: "file body".into(),
                is_error: false
            }
        );
        assert_eq!(
            items[5],
            &ImportItem::ToolResult {
                id: "ag_s1_s1_t1".into(),
                content: "task is not running".into(),
                is_error: true
            }
        );
        assert_eq!(
            items[6],
            &ImportItem::Assistant {
                text: "Verdict: wait".into(),
                reasoning: None
            }
        );
        assert!(
            matches!(items.last().unwrap(), ImportItem::ToolResult { id, .. } if id == "ag_s1_s5_t0")
        );
        let ids: std::collections::HashSet<&str> =
            entries.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(ids.len(), entries.len());
        assert_eq!(transcript_entries("s1", &transcript), entries);
    }
}
