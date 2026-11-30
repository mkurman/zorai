use super::claude_code_usage::{
    claude_context_tokens, claude_context_window, claude_rate_limits, claude_turn_cost,
};
use super::*;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const CLAUDE_BINARY: &str = "claude";
const MODEL_ONLY_MARKER: &str = "model-only";
const PERMISSION_MODE_ENV: &str = "ZORAI_CLAUDE_CODE_PERMISSION_MODE";

pub(crate) fn claude_cli_available() -> bool {
    which::which(CLAUDE_BINARY).is_ok()
}

fn claude_permission_mode() -> Option<String> {
    std::env::var(PERMISSION_MODE_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

const EXTERNAL_TOOL_RESULT_MAX_CHARS: usize = 16_000;

#[derive(Debug, PartialEq)]
enum ClaudeUserInput {
    Text(String),
    Message(serde_json::Value),
}

fn claude_working_dir(
    resume_session: Option<&str>,
    working_dir: Option<&str>,
) -> Option<std::path::PathBuf> {
    resume_session
        .and_then(crate::agent::claude_session_parse::claude_session_cwd)
        .map(std::path::PathBuf::from)
        .or_else(|| {
            working_dir
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(std::path::PathBuf::from)
        })
        .or_else(|| {
            let scratch = zorai_protocol::ensure_zorai_data_dir()
                .ok()?
                .join("claude-code");
            std::fs::create_dir_all(&scratch).ok()?;
            Some(scratch)
        })
}

fn read_only_mode_block(system_prompt: &str) -> Option<&'static str> {
    [
        crate::agent::composer_mode::ComposerMode::Ask,
        crate::agent::composer_mode::ComposerMode::Plan,
    ]
    .into_iter()
    .filter_map(crate::agent::composer_mode::mode_prompt_block)
    .find(|block| system_prompt.contains(block))
}

fn image_media_type(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => "image/png",
    }
}

fn claude_image_block(image_url: &str) -> Option<serde_json::Value> {
    use base64::Engine as _;
    let url = image_url.trim();
    if let Some(data) = url.strip_prefix("data:") {
        let (header, payload) = data.split_once(',')?;
        let media_type = header
            .split(';')
            .next()
            .filter(|value| !value.is_empty())
            .unwrap_or("image/png");
        return header.contains(";base64").then(|| {
            serde_json::json!({
                "type": "image",
                "source": { "type": "base64", "media_type": media_type, "data": payload },
            })
        });
    }
    if url.starts_with("http://") || url.starts_with("https://") {
        return Some(
            serde_json::json!({ "type": "image", "source": { "type": "url", "url": url } }),
        );
    }
    let path = url.strip_prefix("file://").unwrap_or(url);
    let bytes = std::fs::read(path).ok()?;
    Some(serde_json::json!({
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": image_media_type(path),
            "data": base64::engine::general_purpose::STANDARD.encode(bytes),
        },
    }))
}

fn claude_user_input(message: &ApiMessage) -> Option<ClaudeUserInput> {
    let ApiContent::Blocks(blocks) = &message.content else {
        return api_message_to_text(message)
            .filter(|text| !text.trim().is_empty())
            .map(ClaudeUserInput::Text);
    };
    let images: Vec<serde_json::Value> = blocks
        .iter()
        .filter(|block| {
            matches!(
                block.get("type").and_then(|value| value.as_str()),
                Some("input_image" | "image_url")
            )
        })
        .filter_map(|block| {
            block.get("image_url").and_then(|value| {
                value
                    .as_str()
                    .or_else(|| value.get("url").and_then(|url| url.as_str()))
            })
        })
        .filter_map(claude_image_block)
        .collect();
    if images.is_empty() {
        return api_message_to_text(message)
            .filter(|text| !text.trim().is_empty())
            .map(ClaudeUserInput::Text);
    }
    let mut content: Vec<serde_json::Value> = blocks
        .iter()
        .filter_map(|block| block.get("text").and_then(|value| value.as_str()))
        .filter(|text| !text.trim().is_empty())
        .map(|text| serde_json::json!({ "type": "text", "text": text }))
        .collect();
    content.extend(images);
    Some(ClaudeUserInput::Message(serde_json::json!({
        "type": "user",
        "message": { "role": "user", "content": content },
    })))
}

#[derive(Debug, PartialEq)]
enum ClaudeStreamItem {
    Text(String),
    Reasoning(String),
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

fn tool_result_text(content: Option<&serde_json::Value>) -> String {
    let text = match content {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|value| value.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        Some(other) => other.to_string(),
        None => String::new(),
    };
    if text.chars().count() > EXTERNAL_TOOL_RESULT_MAX_CHARS {
        let clipped: String = text.chars().take(EXTERNAL_TOOL_RESULT_MAX_CHARS).collect();
        format!("{clipped}\n… (truncated)")
    } else {
        text
    }
}

fn claude_stream_items(event: &serde_json::Value) -> Vec<ClaudeStreamItem> {
    let kind = event.get("type").and_then(|value| value.as_str());
    let Some(blocks) = event
        .pointer("/message/content")
        .and_then(|value| value.as_array())
    else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter_map(
            |block| match (kind, block.get("type").and_then(|value| value.as_str())) {
                (Some("assistant"), Some("thinking")) => block
                    .get("thinking")
                    .and_then(|value| value.as_str())
                    .filter(|text| !text.trim().is_empty())
                    .map(|text| ClaudeStreamItem::Reasoning(text.to_string())),
                (Some("assistant"), Some("text")) => block
                    .get("text")
                    .and_then(|value| value.as_str())
                    .filter(|text| !text.is_empty())
                    .map(|text| ClaudeStreamItem::Text(text.to_string())),
                (Some("assistant"), Some("tool_use")) => Some(ClaudeStreamItem::ToolCall {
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
                (Some("user"), Some("tool_result")) => Some(ClaudeStreamItem::ToolResult {
                    id: block
                        .get("tool_use_id")
                        .and_then(|value| value.as_str())
                        .unwrap_or_default()
                        .to_string(),
                    content: tool_result_text(block.get("content")),
                    is_error: block
                        .get("is_error")
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false),
                }),
                _ => None,
            },
        )
        .collect()
}

pub(crate) struct ClaudeCompactOutcome {
    pub input_tokens: u64,
    pub output_tokens: u64,
}

pub(crate) async fn compact_claude_code_cli_session(
    session_id: &str,
    model: Option<&str>,
    working_dir: Option<&str>,
) -> Result<ClaudeCompactOutcome> {
    let binary = which::which(CLAUDE_BINARY)
        .map_err(|_| anyhow::anyhow!("claude CLI binary not found on PATH"))?;

    let mut command = tokio::process::Command::new(&binary);
    command
        .arg("-p")
        .arg("--resume")
        .arg(session_id)
        .arg("--output-format")
        .arg("json");
    if let Some(mode) = claude_permission_mode() {
        command.arg("--permission-mode").arg(mode);
    }
    if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
        command.arg("--model").arg(model);
    }
    if let Some(dir) = claude_working_dir(Some(session_id), working_dir) {
        command.current_dir(dir);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = command
        .spawn()
        .with_context(|| format!("failed to spawn claude CLI ({})", binary.display()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(b"/compact").await?;
        let _ = stdin.shutdown().await;
    }

    let output = child.wait_with_output().await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow::anyhow!(
            "claude /compact exited with status {}: {}",
            output.status,
            stderr.trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let value: serde_json::Value = serde_json::from_str(stdout.trim()).map_err(|err| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::anyhow!(
            "claude /compact returned unparseable output ({err}); stdout: {}; stderr: {}",
            stdout.trim().chars().take(240).collect::<String>(),
            stderr.trim().chars().take(240).collect::<String>()
        )
    })?;
    if value
        .get("is_error")
        .and_then(|field| field.as_bool())
        .unwrap_or(false)
    {
        let detail = value
            .get("result")
            .and_then(|field| field.as_str())
            .unwrap_or("unknown error");
        return Err(anyhow::anyhow!(
            "claude /compact reported an error: {detail}"
        ));
    }

    let usage = value.get("usage");
    Ok(ClaudeCompactOutcome {
        input_tokens: usage
            .and_then(|usage| usage.get("input_tokens"))
            .and_then(|field| field.as_u64())
            .unwrap_or(0),
        output_tokens: usage
            .and_then(|usage| usage.get("output_tokens"))
            .and_then(|field| field.as_u64())
            .unwrap_or(0),
    })
}

static THINKING_DISPLAY_UNSUPPORTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn rejected_thinking_display_flag(error: &anyhow::Error) -> bool {
    let message = error.to_string();
    message.contains("--thinking-display")
        && (message.contains("unknown option") || message.contains("Unknown option"))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_claude_code_cli(
    provider: &str,
    config: &ProviderConfig,
    system_prompt: &str,
    messages: &[ApiMessage],
    upstream_thread_id: Option<&str>,
    working_dir: Option<&str>,
    permission_mode: Option<&str>,
    tx: &mpsc::Sender<Result<CompletionChunk>>,
) -> Result<()> {
    use std::sync::atomic::Ordering;
    let summaries = !THINKING_DISPLAY_UNSUPPORTED.load(Ordering::Relaxed);
    let result = run_claude_code_cli_once(
        provider,
        config,
        system_prompt,
        messages,
        upstream_thread_id,
        working_dir,
        permission_mode,
        summaries,
        tx,
    )
    .await;
    match result {
        Err(error) if summaries && rejected_thinking_display_flag(&error) => {
            THINKING_DISPLAY_UNSUPPORTED.store(true, Ordering::Relaxed);
            run_claude_code_cli_once(
                provider,
                config,
                system_prompt,
                messages,
                upstream_thread_id,
                working_dir,
                permission_mode,
                false,
                tx,
            )
            .await
        }
        other => other,
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_claude_code_cli_once(
    provider: &str,
    config: &ProviderConfig,
    system_prompt: &str,
    messages: &[ApiMessage],
    upstream_thread_id: Option<&str>,
    working_dir: Option<&str>,
    permission_mode: Option<&str>,
    thinking_summaries: bool,
    tx: &mpsc::Sender<Result<CompletionChunk>>,
) -> Result<()> {
    let binary = which::which(CLAUDE_BINARY).map_err(|_| {
        transport_incompatibility_error(
            provider,
            "claude CLI binary not found on PATH; install Claude Code to use this provider",
        )
    })?;

    let user_message = messages
        .iter()
        .rev()
        .find(|message| message.role == "user")
        .ok_or_else(|| anyhow::anyhow!("claude code cli requires a user message"))?;
    let user_input = claude_user_input(user_message)
        .ok_or_else(|| anyhow::anyhow!("claude code cli requires a user message"))?;

    let resuming = upstream_thread_id
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false);
    let session_id = upstream_thread_id
        .filter(|value| !value.trim().is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let model_only = config
        .assistant_id
        .trim()
        .eq_ignore_ascii_case(MODEL_ONLY_MARKER);

    let mut command = tokio::process::Command::new(&binary);
    command
        .arg("-p")
        .arg("--output-format")
        .arg("stream-json")
        .arg("--verbose");
    if resuming {
        command.arg("--resume").arg(&session_id);
    } else {
        command.arg("--session-id").arg(&session_id);
    }
    if !config.model.trim().is_empty() {
        command.arg("--model").arg(&config.model);
    }
    if thinking_summaries {
        command.arg("--thinking-display").arg("summarized");
    }
    let effort = config.reasoning_effort.trim().to_ascii_lowercase();
    if matches!(effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
        command.arg("--effort").arg(&effort);
    }
    if model_only {
        command.arg("--tools").arg("");
        if !system_prompt.trim().is_empty() {
            command.arg("--append-system-prompt").arg(system_prompt);
        }
    } else {
        let mode_block = read_only_mode_block(system_prompt);
        if let Some(block) = mode_block {
            command.arg("--append-system-prompt").arg(block);
        }
        if let Some(mode) = mode_block
            .map(|_| "plan".to_string())
            .or_else(|| {
                permission_mode
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(ToOwned::to_owned)
            })
            .or_else(claude_permission_mode)
        {
            command.arg("--permission-mode").arg(mode);
        }
    }
    if matches!(user_input, ClaudeUserInput::Message(_)) {
        command.arg("--input-format").arg("stream-json");
    }
    if let Some(dir) = claude_working_dir(resuming.then_some(session_id.as_str()), working_dir) {
        command.current_dir(dir);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = command.spawn().with_context(|| {
        format!(
            "failed to spawn claude CLI ({}) for provider '{provider}'",
            binary.display()
        )
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        let payload = match &user_input {
            ClaudeUserInput::Text(text) => text.clone(),
            ClaudeUserInput::Message(message) => format!("{message}\n"),
        };
        stdin.write_all(payload.as_bytes()).await?;
        let _ = stdin.shutdown().await;
    }

    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buffer = String::new();
            let _ = stderr.read_to_string(&mut buffer).await;
            buffer
        })
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("claude CLI produced no stdout stream"))?;
    let mut reader = BufReader::new(stdout).lines();

    let mut assembled = String::new();
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cache_creation_input_tokens: Option<u64> = None;
    let mut cache_read_input_tokens: Option<u64> = None;
    let mut upstream_model: Option<String> = None;
    let mut stop_reason: Option<String> = None;
    let mut total_cost_usd: Option<f64> = None;
    let mut result_text: Option<String> = None;
    let mut result_error: Option<String> = None;

    let mut running_tools = std::collections::HashSet::new();
    loop {
        let next_line = if running_tools.is_empty() {
            reader.next_line().await?
        } else {
            match tokio::time::timeout(LOCAL_CLI_TOOL_KEEPALIVE, reader.next_line()).await {
                Ok(line) => line?,
                Err(_) => {
                    let _ = tx
                        .send(Ok(CompletionChunk::UpstreamStatus {
                            context_tokens: None,
                            context_window: None,
                            limits: Vec::new(),
                        }))
                        .await;
                    continue;
                }
            }
        };
        let Some(line) = next_line else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        match event.get("type").and_then(|value| value.as_str()) {
            Some("assistant") | Some("user") => {
                if let Some(model) = event
                    .pointer("/message/model")
                    .and_then(|value| value.as_str())
                {
                    upstream_model = Some(model.to_string());
                }
                if let Some(context_tokens) = claude_context_tokens(&event) {
                    let _ = tx
                        .send(Ok(CompletionChunk::UpstreamStatus {
                            context_tokens: Some(context_tokens),
                            context_window: None,
                            limits: Vec::new(),
                        }))
                        .await;
                }
                for item in claude_stream_items(&event) {
                    let chunk = match item {
                        ClaudeStreamItem::Reasoning(text) => CompletionChunk::Delta {
                            content: String::new(),
                            reasoning: Some(text),
                        },
                        ClaudeStreamItem::Text(text) => {
                            assembled.push_str(&text);
                            CompletionChunk::Delta {
                                content: text,
                                reasoning: None,
                            }
                        }
                        ClaudeStreamItem::ToolCall {
                            id,
                            name,
                            arguments,
                        } => {
                            running_tools.insert(id.clone());
                            CompletionChunk::ExternalToolCall {
                                id,
                                name,
                                arguments,
                            }
                        }
                        ClaudeStreamItem::ToolResult {
                            id,
                            content,
                            is_error,
                        } => {
                            running_tools.remove(&id);
                            CompletionChunk::ExternalToolResult {
                                id,
                                content,
                                is_error,
                            }
                        }
                    };
                    let _ = tx.send(Ok(chunk)).await;
                }
            }
            Some("rate_limit_event") => {
                let limits = claude_rate_limits(&event);
                if !limits.is_empty() {
                    let _ = tx
                        .send(Ok(CompletionChunk::UpstreamStatus {
                            context_tokens: None,
                            context_window: None,
                            limits,
                        }))
                        .await;
                }
            }
            Some("result") => {
                if let Some(context_window) = claude_context_window(&event) {
                    let _ = tx
                        .send(Ok(CompletionChunk::UpstreamStatus {
                            context_tokens: None,
                            context_window: Some(context_window),
                            limits: Vec::new(),
                        }))
                        .await;
                }
                if let Some(usage) = event.get("usage") {
                    input_tokens = usage
                        .get("input_tokens")
                        .and_then(|value| value.as_u64())
                        .unwrap_or(input_tokens);
                    output_tokens = usage
                        .get("output_tokens")
                        .and_then(|value| value.as_u64())
                        .unwrap_or(output_tokens);
                    cache_creation_input_tokens = usage
                        .get("cache_creation_input_tokens")
                        .and_then(|value| value.as_u64())
                        .or(cache_creation_input_tokens);
                    cache_read_input_tokens = usage
                        .get("cache_read_input_tokens")
                        .and_then(|value| value.as_u64())
                        .or(cache_read_input_tokens);
                }
                stop_reason = event
                    .get("stop_reason")
                    .and_then(|value| value.as_str())
                    .map(ToOwned::to_owned);
                total_cost_usd = event
                    .get("total_cost_usd")
                    .and_then(|value| value.as_f64())
                    .or(total_cost_usd);
                if event
                    .get("is_error")
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false)
                {
                    result_error = event
                        .get("result")
                        .and_then(|value| value.as_str())
                        .or_else(|| event.get("subtype").and_then(|value| value.as_str()))
                        .map(ToOwned::to_owned);
                } else {
                    result_text = event
                        .get("result")
                        .and_then(|value| value.as_str())
                        .map(ToOwned::to_owned);
                }
            }
            _ => {}
        }
    }

    let status = child.wait().await?;
    let stderr_text = match stderr_handle {
        Some(handle) => handle.await.unwrap_or_default(),
        None => String::new(),
    };

    if let Some(error) = result_error {
        return Err(anyhow::anyhow!("claude CLI reported an error: {error}"));
    }
    if !status.success() {
        let detail = stderr_text.trim();
        let detail = if detail.is_empty() {
            format!("claude CLI exited with status {status}")
        } else {
            format!("claude CLI exited with status {status}: {detail}")
        };
        return Err(anyhow::anyhow!(detail));
    }

    let content = result_text
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(assembled);

    let _ = tx
        .send(Ok(CompletionChunk::Done {
            reasoning_tokens: None,
            content,
            reasoning: None,
            input_tokens: input_tokens
                + cache_creation_input_tokens.unwrap_or(0)
                + cache_read_input_tokens.unwrap_or(0),
            output_tokens,
            cost_usd: total_cost_usd
                .and_then(|total| claude_turn_cost(&session_id, resuming, total)),
            stop_reason,
            stop_sequence: None,
            cache_creation_input_tokens,
            cache_read_input_tokens,
            server_tool_use: None,
            response_id: None,
            request_id: None,
            upstream_model,
            upstream_role: None,
            upstream_message_type: None,
            upstream_container: None,
            upstream_message: None,
            provider_final_result: None,
            upstream_thread_id: Some(session_id),
        }))
        .await;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        claude_stream_items, claude_user_input, read_only_mode_block,
        rejected_thinking_display_flag, ApiContent, ApiMessage, ClaudeStreamItem, ClaudeUserInput,
        EXTERNAL_TOOL_RESULT_MAX_CHARS,
    };

    fn user(content: ApiContent) -> ApiMessage {
        ApiMessage {
            role: "user".to_string(),
            content,
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        }
    }

    #[test]
    fn ask_and_plan_modes_turn_into_claude_plan_mode_with_their_instruction() {
        use crate::agent::composer_mode::{mode_prompt_block, ComposerMode};
        let plan = mode_prompt_block(ComposerMode::Plan).unwrap();
        let ask = mode_prompt_block(ComposerMode::Ask).unwrap();
        assert_eq!(
            read_only_mode_block(&format!("base prompt\n\n{plan}")),
            Some(plan)
        );
        assert_eq!(read_only_mode_block(&format!("base\n\n{ask}")), Some(ask));
        assert_eq!(read_only_mode_block("base prompt in agent mode"), None);
    }

    #[test]
    fn images_are_sent_as_real_image_blocks_so_claude_can_see_them() {
        let message = user(ApiContent::Blocks(vec![
            serde_json::json!({ "type": "input_text", "text": "what is wrong here?" }),
            serde_json::json!({ "type": "input_image", "image_url": "data:image/png;base64,iVBORw0K" }),
        ]));
        let Some(ClaudeUserInput::Message(input)) = claude_user_input(&message) else {
            panic!("expected a structured message")
        };
        assert_eq!(input["type"], "user");
        assert_eq!(
            input["message"]["content"][0],
            serde_json::json!({ "type": "text", "text": "what is wrong here?" })
        );
        assert_eq!(
            input["message"]["content"][1]["source"],
            serde_json::json!({ "type": "base64", "media_type": "image/png", "data": "iVBORw0K" })
        );
    }

    #[test]
    fn local_and_web_images_are_supported_and_text_only_stays_plain() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shot.jpg");
        std::fs::write(&path, [1u8, 2, 3]).unwrap();
        let message = user(ApiContent::Blocks(vec![
            serde_json::json!({ "type": "input_image", "image_url": format!("file://{}", path.display()) }),
            serde_json::json!({ "type": "input_image", "image_url": "https://example.com/a.png" }),
        ]));
        let Some(ClaudeUserInput::Message(input)) = claude_user_input(&message) else {
            panic!()
        };
        assert_eq!(
            input["message"]["content"][0]["source"],
            serde_json::json!({ "type": "base64", "media_type": "image/jpeg", "data": "AQID" })
        );
        assert_eq!(
            input["message"]["content"][1]["source"],
            serde_json::json!({ "type": "url", "url": "https://example.com/a.png" })
        );
        assert_eq!(
            claude_user_input(&user(ApiContent::Text("hi".into()))),
            Some(ClaudeUserInput::Text("hi".into()))
        );
    }

    #[test]
    fn claude_tool_use_becomes_a_native_tool_call_instead_of_markdown_text() {
        let event = serde_json::json!({ "type": "assistant", "message": { "content": [
            { "type": "text", "text": "Let me search." },
            { "type": "tool_use", "id": "toolu_1", "name": "WebSearch", "input": { "query": "frontier llm releases" } }
        ] } });
        assert_eq!(
            claude_stream_items(&event),
            vec![
                ClaudeStreamItem::Text("Let me search.".to_string()),
                ClaudeStreamItem::ToolCall {
                    id: "toolu_1".to_string(),
                    name: "WebSearch".to_string(),
                    arguments: r#"{"query":"frontier llm releases"}"#.to_string()
                },
            ]
        );
    }

    #[test]
    fn claude_thinking_summaries_become_reasoning_and_empty_signatures_are_dropped() {
        let event = serde_json::json!({ "type": "assistant", "message": { "content": [
            { "type": "thinking", "thinking": "Working out the recurrence.", "signature": "sig" },
            { "type": "thinking", "thinking": "", "signature": "sig" },
            { "type": "text", "text": "144" }
        ] } });
        assert_eq!(
            claude_stream_items(&event),
            vec![
                ClaudeStreamItem::Reasoning("Working out the recurrence.".to_string()),
                ClaudeStreamItem::Text("144".to_string()),
            ]
        );
    }

    #[test]
    fn an_older_cli_rejecting_the_thinking_flag_is_detected_for_a_retry() {
        assert!(rejected_thinking_display_flag(&anyhow::anyhow!(
            "claude CLI exited with status 1: error: unknown option '--thinking-display'"
        )));
        assert!(!rejected_thinking_display_flag(&anyhow::anyhow!(
            "claude CLI exited with status 1: rate limited"
        )));
    }

    #[test]
    fn claude_tool_results_from_user_events_keep_text_and_error_state() {
        let event = serde_json::json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "tool_use_id": "toolu_1", "is_error": true, "content": [{ "type": "text", "text": "Permission denied" }] }
        ] } });
        assert_eq!(
            claude_stream_items(&event),
            vec![ClaudeStreamItem::ToolResult {
                id: "toolu_1".to_string(),
                content: "Permission denied".to_string(),
                is_error: true
            },]
        );
        let plain = serde_json::json!({ "type": "user", "message": { "content": [{ "type": "text", "text": "user text is not replayed" }] } });
        assert!(claude_stream_items(&plain).is_empty());
    }

    #[test]
    fn huge_tool_results_are_truncated_so_threads_stay_small() {
        let event = serde_json::json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "tool_use_id": "t", "content": "x".repeat(EXTERNAL_TOOL_RESULT_MAX_CHARS + 10) }
        ] } });
        match claude_stream_items(&event).as_slice() {
            [ClaudeStreamItem::ToolResult { content, .. }] => {
                assert!(content.ends_with("… (truncated)"))
            }
            other => panic!("unexpected items: {other:?}"),
        }
    }
}
