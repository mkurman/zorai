use super::*;
use std::io::BufRead;
use std::path::{Path, PathBuf};

pub(crate) const IMPORTED_THREAD_PREFIX: &str = "thread_claude_";
const MAX_LISTED_SESSIONS: usize = 1000;
const TOOL_RESULT_MAX_CHARS: usize = 16_000;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub(crate) struct ClaudeSessionSummary {
    pub session_id: String,
    pub title: String,
    pub project: String,
    pub updated_at: u64,
    pub message_count: usize,
    #[serde(skip)]
    pub path: PathBuf,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ImportItem {
    User {
        text: String,
    },
    Assistant {
        text: String,
        reasoning: Option<String>,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: String,
    },
    ToolResult {
        id: String,
        content: String,
        is_error: bool,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ImportEntry {
    pub id: String,
    pub timestamp: u64,
    pub item: ImportItem,
}

pub(crate) fn imported_thread_id(session_id: &str) -> String {
    format!("{IMPORTED_THREAD_PREFIX}{session_id}")
}

pub(crate) fn claude_projects_dir() -> Option<PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".claude")))
        .map(|dir| dir.join("projects"))
}

pub(crate) fn claude_session_cwd(session_id: &str) -> Option<String> {
    let file_name = format!("{session_id}.jsonl");
    let projects = claude_projects_dir()?;
    let path = std::fs::read_dir(projects)
        .ok()?
        .flatten()
        .map(|project| project.path().join(&file_name))
        .find(|path| path.is_file())?;
    read_lines(&path)?
        .filter(|line| line.contains("\"cwd\""))
        .find_map(|line| {
            serde_json::from_str::<serde_json::Value>(&line)
                .ok()?
                .get("cwd")?
                .as_str()
                .map(ToOwned::to_owned)
        })
        .filter(|cwd| Path::new(cwd).is_dir())
}

fn parse_timestamp(value: Option<&serde_json::Value>) -> Option<u64> {
    let text = value?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|time| time.timestamp_millis().max(0) as u64)
}

fn is_command_noise(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.is_empty()
        || [
            "<command-",
            "<local-command",
            "Caveat: ",
            "<system-reminder>",
            "[Request interrupted",
        ]
        .iter()
        .any(|prefix| trimmed.starts_with(prefix))
}

fn clip(text: String) -> String {
    if text.chars().count() > TOOL_RESULT_MAX_CHARS {
        format!(
            "{}\n… (truncated)",
            text.chars().take(TOOL_RESULT_MAX_CHARS).collect::<String>()
        )
    } else {
        text
    }
}

fn block_text(content: Option<&serde_json::Value>) -> String {
    match content {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|value| value.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

fn is_conversation_entry(entry: &serde_json::Value) -> bool {
    let flag = |key: &str| {
        entry
            .get(key)
            .and_then(|value| value.as_bool())
            .unwrap_or(false)
    };
    matches!(
        entry.get("type").and_then(|value| value.as_str()),
        Some("user" | "assistant")
    ) && !flag("isSidechain")
        && !flag("isMeta")
        && !flag("isCompactSummary")
        && !flag("isVisibleInTranscriptOnly")
}

pub(crate) fn session_entry_items(entry: &serde_json::Value) -> Vec<ImportEntry> {
    if !is_conversation_entry(entry) {
        return Vec::new();
    }
    let uuid = entry
        .get("uuid")
        .and_then(|value| value.as_str())
        .unwrap_or_default();
    let timestamp = parse_timestamp(entry.get("timestamp")).unwrap_or(0);
    let content = entry.pointer("/message/content");
    let is_user = entry.get("type").and_then(|value| value.as_str()) == Some("user");
    let mut items = Vec::new();
    match content {
        Some(serde_json::Value::String(text)) if is_user && !is_command_noise(text) => {
            items.push(ImportItem::User { text: text.clone() });
        }
        Some(serde_json::Value::Array(blocks)) => {
            let mut reasoning: Option<String> = None;
            for block in blocks {
                match (is_user, block.get("type").and_then(|value| value.as_str())) {
                    (true, Some("text")) => {
                        let text = block
                            .get("text")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default();
                        if !is_command_noise(text) {
                            items.push(ImportItem::User {
                                text: text.to_string(),
                            });
                        }
                    }
                    (true, Some("tool_result")) => items.push(ImportItem::ToolResult {
                        id: block
                            .get("tool_use_id")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        content: clip(block_text(block.get("content"))),
                        is_error: block
                            .get("is_error")
                            .and_then(|value| value.as_bool())
                            .unwrap_or(false),
                    }),
                    (false, Some("thinking")) => {
                        if let Some(text) = block
                            .get("thinking")
                            .and_then(|value| value.as_str())
                            .filter(|text| !text.trim().is_empty())
                        {
                            reasoning.get_or_insert_with(String::new).push_str(text);
                        }
                    }
                    (false, Some("text")) => {
                        let text = block
                            .get("text")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default();
                        if !text.trim().is_empty() {
                            items.push(ImportItem::Assistant {
                                text: text.to_string(),
                                reasoning: reasoning.take(),
                            });
                        }
                    }
                    (false, Some("tool_use")) => items.push(ImportItem::ToolCall {
                        id: block
                            .get("id")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        name: block
                            .get("name")
                            .and_then(|value| value.as_str())
                            .unwrap_or("tool")
                            .to_string(),
                        arguments: block
                            .get("input")
                            .map(|input| input.to_string())
                            .unwrap_or_else(|| "{}".to_string()),
                    }),
                    _ => {}
                }
            }
        }
        _ => {}
    }
    items
        .into_iter()
        .enumerate()
        .map(|(index, item)| ImportEntry {
            id: format!("cc_{uuid}_{index}"),
            timestamp,
            item,
        })
        .collect()
}

fn is_visible_message(item: &ImportItem) -> bool {
    matches!(item, ImportItem::User { .. } | ImportItem::Assistant { .. })
}

pub(crate) fn summarize_session_lines<I: Iterator<Item = String>>(
    session_id: &str,
    lines: I,
) -> Option<ClaudeSessionSummary> {
    let mut custom_title = None;
    let mut ai_title = None;
    let mut first_prompt = None;
    let mut project = String::new();
    let mut updated_at = 0;
    let mut message_count = 0;
    for line in lines {
        if line.contains("\"custom-title\"") || line.contains("\"ai-title\"") {
            if let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line) {
                if let Some(title) = entry.get("customTitle").and_then(|value| value.as_str()) {
                    custom_title = Some(title.to_string());
                }
                if let Some(title) = entry.get("aiTitle").and_then(|value| value.as_str()) {
                    ai_title = Some(title.to_string());
                }
            }
            continue;
        }
        if !(line.contains("\"type\":\"user\"") || line.contains("\"type\":\"assistant\"")) {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let items = session_entry_items(&entry);
        if items.is_empty() {
            continue;
        }
        if project.is_empty() {
            project = entry
                .get("cwd")
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .to_string();
        }
        for item in &items {
            updated_at = updated_at.max(item.timestamp);
            if is_visible_message(&item.item) {
                message_count += 1;
            }
            if first_prompt.is_none() {
                if let ImportItem::User { text } = &item.item {
                    first_prompt = Some(
                        text.lines()
                            .next()
                            .unwrap_or_default()
                            .chars()
                            .take(80)
                            .collect::<String>(),
                    );
                }
            }
        }
    }
    if message_count == 0 {
        return None;
    }
    Some(ClaudeSessionSummary {
        session_id: session_id.to_string(),
        title: custom_title
            .or(ai_title)
            .or(first_prompt)
            .unwrap_or_else(|| session_id.to_string()),
        project,
        updated_at,
        message_count,
        path: PathBuf::new(),
    })
}

fn read_lines(path: &Path) -> Option<impl Iterator<Item = String>> {
    let file = std::fs::File::open(path).ok()?;
    Some(std::io::BufReader::new(file).lines().map_while(Result::ok))
}

fn session_files() -> Vec<(String, PathBuf, std::fs::Metadata)> {
    let Some(projects) = claude_projects_dir() else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for project in std::fs::read_dir(projects).into_iter().flatten().flatten() {
        for file in std::fs::read_dir(project.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            let path = file.path();
            if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                continue;
            }
            let (Some(stem), Ok(meta)) = (
                path.file_stem()
                    .and_then(|value| value.to_str())
                    .map(ToOwned::to_owned),
                file.metadata(),
            ) else {
                continue;
            };
            files.push((stem, path, meta));
        }
    }
    files.sort_by_key(|(_, _, meta)| std::cmp::Reverse(meta.modified().ok()));
    files.truncate(MAX_LISTED_SESSIONS);
    files
}

type SummaryCache =
    std::collections::HashMap<PathBuf, (u64, std::time::SystemTime, Option<ClaudeSessionSummary>)>;

fn summary_cache() -> &'static std::sync::Mutex<SummaryCache> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<SummaryCache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub(crate) fn list_session_summaries() -> Vec<ClaudeSessionSummary> {
    session_files()
        .into_iter()
        .filter_map(|(session_id, path, meta)| {
            let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            if let Some((size, time, cached)) = summary_cache().lock().ok()?.get(&path) {
                if *size == meta.len() && *time == modified {
                    return cached.clone();
                }
            }
            let summary = read_lines(&path)
                .and_then(|lines| summarize_session_lines(&session_id, lines))
                .map(|summary| ClaudeSessionSummary {
                    path: path.clone(),
                    ..summary
                });
            if let Ok(mut cache) = summary_cache().lock() {
                cache.insert(path, (meta.len(), modified, summary.clone()));
            }
            summary
        })
        .collect()
}

pub(crate) fn session_entries(path: &Path) -> Vec<ImportEntry> {
    read_lines(path)
        .into_iter()
        .flatten()
        .filter(|line| {
            line.contains("\"type\":\"user\"") || line.contains("\"type\":\"assistant\"")
        })
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(&line).ok())
        .flat_map(|entry| session_entry_items(&entry))
        .collect()
}

#[cfg(test)]
#[path = "claude_session_parse_tests.rs"]
mod tests;
