use super::antigravity_acp_protocol::{
    acp_launch, acp_permission_response, acp_prompt_blocks, acp_prompt_with_recap,
    acp_update_items, AcpItem, AcpPermissionPolicy,
};
use super::*;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub(super) const AGY_BINARY: &str = "agy";

pub(crate) fn antigravity_cli_available() -> bool {
    which::which(AGY_BINARY).is_ok()
}

pub(crate) async fn check_antigravity_sign_in() -> Result<()> {
    let binary = which::which(AGY_BINARY).map_err(|_| {
        anyhow::anyhow!(
            "Antigravity CLI (`agy`) was not found on PATH. Install it and sign in with `agy`."
        )
    })?;
    let (tx, _rx) = mpsc::channel(1);
    let (mut child, mut connection) = spawn_acp_client(&binary, &tx)?;
    let cwd = acp_working_dir(None)
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| ".".to_string());
    let check = async {
        let mut ignored = String::new();
        connection.initialize().await?;
        connection
            .request(
                "session/new",
                serde_json::json!({ "cwd": cwd, "mcpServers": [] }),
                false,
                &mut ignored,
            )
            .await?;
        Ok::<(), anyhow::Error>(())
    };
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(45), check).await;
    let _ = child.kill().await;
    match outcome {
        Ok(result) => result.map_err(|error| {
            if error.to_string().contains("Authentication required") {
                anyhow::anyhow!("Antigravity is not signed in. Run `agy` once (or `agy acp --login`) to sign in.")
            } else {
                error
            }
        }),
        Err(_) => anyhow::bail!("Antigravity CLI did not respond within 45 seconds."),
    }
}

pub(super) fn acp_working_dir(working_dir: Option<&str>) -> Option<std::path::PathBuf> {
    working_dir
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            let scratch = zorai_protocol::ensure_zorai_data_dir()
                .ok()?
                .join("antigravity");
            std::fs::create_dir_all(&scratch).ok()?;
            Some(scratch)
        })
}

pub(super) struct AcpConnection<'a> {
    stdin: tokio::process::ChildStdin,
    lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    next_id: u64,
    policy: AcpPermissionPolicy,
    tx: &'a mpsc::Sender<Result<CompletionChunk>>,
    pub(super) recorded: Option<Vec<serde_json::Value>>,
}

pub(super) fn spawn_acp_client<'a>(
    binary: &std::path::Path,
    tx: &'a mpsc::Sender<Result<CompletionChunk>>,
) -> Result<(tokio::process::Child, AcpConnection<'a>)> {
    let mut child = tokio::process::Command::new(binary)
        .arg("acp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("failed to spawn Antigravity CLI ({})", binary.display()))?;
    let connection = AcpConnection {
        stdin: child
            .stdin
            .take()
            .ok_or_else(|| anyhow::anyhow!("Antigravity CLI has no stdin"))?,
        lines: BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| anyhow::anyhow!("Antigravity CLI has no stdout"))?,
        )
        .lines(),
        next_id: 0,
        policy: AcpPermissionPolicy::RejectAll,
        tx,
        recorded: None,
    };
    Ok((child, connection))
}

impl AcpConnection<'_> {
    pub(super) async fn initialize(&mut self) -> Result<()> {
        let mut ignored = String::new();
        self.request("initialize", serde_json::json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "zorai", "version": env!("CARGO_PKG_VERSION") } }), false, &mut ignored)
            .await?;
        Ok(())
    }

    async fn write(&mut self, message: &serde_json::Value) -> Result<()> {
        self.stdin
            .write_all(format!("{message}\n").as_bytes())
            .await?;
        self.stdin.flush().await?;
        Ok(())
    }

    pub(super) async fn request(
        &mut self,
        method: &str,
        params: serde_json::Value,
        stream: bool,
        assembled: &mut String,
    ) -> Result<serde_json::Value> {
        self.next_id += 1;
        let id = self.next_id;
        self.write(
            &serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        )
        .await?;
        let mut running_tools = std::collections::HashSet::new();
        loop {
            let next_line = if running_tools.is_empty() {
                self.lines.next_line().await?
            } else {
                match tokio::time::timeout(LOCAL_CLI_TOOL_KEEPALIVE, self.lines.next_line()).await {
                    Ok(line) => line?,
                    Err(_) => {
                        let _ = self
                            .tx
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
                anyhow::bail!("Antigravity CLI exited before answering {method}");
            };
            let Ok(message) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                continue;
            };
            match (
                message.get("method").and_then(|value| value.as_str()),
                message.get("id"),
            ) {
                (Some("session/update"), _) if self.recorded.is_some() => {
                    if let (Some(recorded), Some(update)) =
                        (self.recorded.as_mut(), message.pointer("/params/update"))
                    {
                        recorded.push(update.clone());
                    }
                }
                (Some("session/update"), _) if stream => {
                    let Some(update) = message.pointer("/params/update") else {
                        continue;
                    };
                    if update.get("sessionUpdate").and_then(|value| value.as_str())
                        == Some("usage_update")
                    {
                        let _ = self
                            .tx
                            .send(Ok(CompletionChunk::UpstreamStatus {
                                context_tokens: update.get("used").and_then(|value| value.as_u64()),
                                context_window: update.get("size").and_then(|value| value.as_u64()),
                                limits: Vec::new(),
                            }))
                            .await;
                        continue;
                    }
                    for item in acp_update_items(update) {
                        let chunk = match item {
                            AcpItem::Text(text) => {
                                assembled.push_str(&text);
                                CompletionChunk::Delta {
                                    content: text,
                                    reasoning: None,
                                }
                            }
                            AcpItem::Reasoning(text) => CompletionChunk::Delta {
                                content: String::new(),
                                reasoning: Some(text),
                            },
                            AcpItem::ToolCall {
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
                            AcpItem::ToolResult {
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
                        let _ = self.tx.send(Ok(chunk)).await;
                    }
                }
                (Some("session/request_permission"), Some(_)) => {
                    self.write(&acp_permission_response(&message, self.policy))
                        .await?;
                }
                (Some(_), Some(request_id)) => {
                    let request_id = request_id.clone();
                    self.write(&serde_json::json!({ "jsonrpc": "2.0", "id": request_id, "error": { "code": -32601, "message": "Method not supported by Zorai" } })).await?;
                }
                (None, Some(response_id)) if response_id.as_u64() == Some(id) => {
                    if let Some(error) = message.get("error") {
                        let text = error
                            .get("message")
                            .and_then(|value| value.as_str())
                            .unwrap_or("unknown error");
                        anyhow::bail!("Antigravity {method} failed: {text}");
                    }
                    return Ok(message
                        .get("result")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null));
                }
                _ => {}
            }
        }
    }
}

struct AcpTurn {
    session_id: String,
    content: String,
    result: serde_json::Value,
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_antigravity_acp(
    provider: &str,
    config: &ProviderConfig,
    system_prompt: &str,
    messages: &[ApiMessage],
    upstream_thread_id: Option<&str>,
    working_dir: Option<&str>,
    permission_mode: Option<&str>,
    tx: &mpsc::Sender<Result<CompletionChunk>>,
) -> Result<()> {
    let binary = which::which(AGY_BINARY).map_err(|_| {
        transport_incompatibility_error(provider, "Antigravity CLI (`agy`) not found on PATH; install it and sign in with `agy` to use this provider")
    })?;
    let user_message = messages
        .iter()
        .rev()
        .find(|message| message.role == "user")
        .ok_or_else(|| anyhow::anyhow!("antigravity acp requires a user message"))?;
    let launch = acp_launch(system_prompt, permission_mode);
    let prompt = acp_prompt_blocks(user_message, launch.ask_instruction);
    if prompt.is_empty() {
        anyhow::bail!("antigravity acp requires a user message");
    }
    let cwd = acp_working_dir(working_dir);

    let mut command = tokio::process::Command::new(&binary);
    command.arg("acp");
    if launch.skip_permissions {
        command.arg("--dangerously-skip-permissions");
    }
    if let Some(dir) = cwd.as_ref() {
        command.current_dir(dir);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .with_context(|| format!("failed to spawn Antigravity CLI ({})", binary.display()))?;
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buffer = String::new();
            let _ = stderr.read_to_string(&mut buffer).await;
            buffer
        })
    });
    let mut connection = AcpConnection {
        stdin: child
            .stdin
            .take()
            .ok_or_else(|| anyhow::anyhow!("Antigravity CLI has no stdin"))?,
        lines: BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| anyhow::anyhow!("Antigravity CLI has no stdout"))?,
        )
        .lines(),
        next_id: 0,
        policy: launch.policy,
        tx,
        recorded: None,
    };
    let cwd_text = cwd
        .as_ref()
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| ".".to_string());

    let outcome: Result<AcpTurn> = async {
        let mut ignored = String::new();
        connection.initialize().await?;
        let mut resumed = None;
        if let Some(session_id) = upstream_thread_id.map(str::trim).filter(|value| !value.is_empty()) {
            match connection.request("session/load", serde_json::json!({ "sessionId": session_id, "cwd": cwd_text, "mcpServers": [] }), false, &mut ignored).await {
                Ok(_) => resumed = Some(session_id.to_string()),
                Err(error) => tracing::warn!(session_id, %error, "Antigravity could not restore the session; starting a new one with a recap of this thread"),
            }
        }
        let prompt = if resumed.is_some() { prompt } else { acp_prompt_with_recap(messages, prompt) };
        let session_id = match resumed {
            Some(session_id) => session_id,
            None => connection
                .request("session/new", serde_json::json!({ "cwd": cwd_text, "mcpServers": [] }), false, &mut ignored)
                .await?
                .get("sessionId")
                .and_then(|value| value.as_str())
                .ok_or_else(|| anyhow::anyhow!("Antigravity session/new returned no sessionId"))?
                .to_string(),
        };
        if !config.model.trim().is_empty() {
            connection.request("session/set_model", serde_json::json!({ "sessionId": session_id, "modelId": config.model.trim() }), false, &mut ignored).await?;
        }
        if let Err(error) = connection.request("session/set_mode", serde_json::json!({ "sessionId": session_id, "modeId": launch.mode }), false, &mut ignored).await {
            tracing::warn!(mode = launch.mode, %error, "Antigravity refused the session mode; continuing in its current mode");
        }
        let mut content = String::new();
        let result = connection.request("session/prompt", serde_json::json!({ "sessionId": session_id, "prompt": prompt }), true, &mut content).await?;
        Ok(AcpTurn { session_id, content, result })
    }
    .await;

    let _ = child.kill().await;
    let stderr_text = match stderr_handle {
        Some(handle) => handle.await.unwrap_or_default(),
        None => String::new(),
    };
    let AcpTurn {
        session_id,
        content,
        result,
    } = outcome.map_err(|error| {
        let detail = stderr_text.trim();
        if detail.is_empty() {
            error
        } else {
            anyhow::anyhow!("{error}: {}", detail.chars().take(400).collect::<String>())
        }
    })?;
    let usage = result.get("usage");
    let tokens = |key: &str| {
        usage
            .and_then(|usage| usage.get(key))
            .and_then(|value| value.as_u64())
    };
    let _ = tx
        .send(Ok(CompletionChunk::Done {
            reasoning_tokens: None,
            content,
            reasoning: None,
            input_tokens: tokens("inputTokens").unwrap_or(0),
            output_tokens: tokens("outputTokens").unwrap_or(0),
            cost_usd: None,
            stop_reason: result
                .get("stopReason")
                .and_then(|value| value.as_str())
                .map(ToOwned::to_owned),
            stop_sequence: None,
            cache_creation_input_tokens: tokens("cachedWriteTokens"),
            cache_read_input_tokens: tokens("cachedReadTokens"),
            server_tool_use: None,
            response_id: None,
            request_id: None,
            upstream_model: Some(config.model.clone()),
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
