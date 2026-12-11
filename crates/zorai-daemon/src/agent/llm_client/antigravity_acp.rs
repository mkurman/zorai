use super::antigravity_acp_protocol::{
    acp_launch, acp_permission_response, acp_prompt_blocks, acp_prompt_with_recap,
    acp_update_items, AcpItem, AcpPermissionPolicy,
};
use super::*;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub(super) const AGY_BINARY: &str = "agy";
const AGY_CANCEL_GRACE: std::time::Duration = std::time::Duration::from_secs(30);

fn antigravity_session_lock(session_id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    static LOCKS: std::sync::LazyLock<
        std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
    > = std::sync::LazyLock::new(Default::default);
    let mut locks = LOCKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    locks.retain(|_, lock| std::sync::Arc::strong_count(lock) > 1);
    locks.entry(session_id.to_string()).or_default().clone()
}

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
        let session_id = params.get("sessionId").cloned();
        self.write(
            &serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        )
        .await?;
        let mut running_tools = std::collections::HashSet::new();
        let mut cancel_sent = false;
        loop {
            let limit = if cancel_sent {
                Some(AGY_CANCEL_GRACE)
            } else if running_tools.is_empty() {
                None
            } else {
                Some(LOCAL_CLI_TOOL_KEEPALIVE)
            };
            let tx = self.tx;
            let read = async {
                match limit {
                    Some(limit) => tokio::time::timeout(limit, self.lines.next_line())
                        .await
                        .ok(),
                    None => Some(self.lines.next_line().await),
                }
            };
            let read = tokio::select! {
                read = read => read,
                _ = tx.closed(), if stream && !cancel_sent => {
                    cancel_sent = true;
                    if let Some(session_id) = session_id.as_ref() {
                        self.write(&serde_json::json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": session_id } })).await?;
                    }
                    continue;
                }
            };
            let next_line = match read {
                Some(line) => line?,
                None if cancel_sent => anyhow::bail!(
                    "Antigravity did not stop {method} within {}s of being cancelled",
                    AGY_CANCEL_GRACE.as_secs()
                ),
                None => {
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
    let _session_guard = match upstream_thread_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(session_id) => Some(antigravity_session_lock(session_id).lock_owned().await),
        None => None,
    };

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
        if upstream_thread_id.map(str::trim) != Some(session_id.as_str()) {
            let _ = tx
                .send(Ok(CompletionChunk::UpstreamSession {
                    upstream_thread_id: session_id.clone(),
                }))
                .await;
        }
        if !config.model.trim().is_empty() {
            set_model(&mut connection, &session_id, config.model.trim()).await?;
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

async fn set_model(
    connection: &mut AcpConnection<'_>,
    session_id: &str,
    model: &str,
) -> Result<()> {
    let mut ignored = String::new();
    match connection
        .request(
            "session/set_model",
            serde_json::json!({ "sessionId": session_id, "modelId": model }),
            false,
            &mut ignored,
        )
        .await
    {
        Ok(_) => Ok(()),
        Err(error) if error.to_string().contains("Unknown model ID") => {
            Err(UpstreamFailureError::new(
                UpstreamFailureClass::TemporaryUpstream,
                error.to_string(),
                serde_json::json!({ "provider": "antigravity-cli", "stage": "session/set_model" }),
            )
            .into())
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod cancel_tests {
    use super::*;

    fn fake_agy(
        script: &str,
    ) -> (
        tokio::process::Child,
        tokio::process::ChildStdin,
        tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    ) {
        let mut child = tokio::process::Command::new("sh")
            .arg("-c")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .expect("spawn fake agy");
        let stdin = child.stdin.take().expect("stdin");
        let lines = BufReader::new(child.stdout.take().expect("stdout")).lines();
        (child, stdin, lines)
    }

    #[tokio::test]
    async fn interrupted_turn_tells_agy_to_cancel_so_it_does_not_keep_running_the_old_turn() {
        let (_child, stdin, lines) = fake_agy(
            r#"read prompt; read cancel; case "$cancel" in *session/cancel*s1*) echo '{"jsonrpc":"2.0","id":1,"result":{"stopReason":"cancelled"}}';; esac; sleep 30"#,
        );
        let (tx, rx) = mpsc::channel(4);
        drop(rx);
        let mut connection = AcpConnection {
            stdin,
            lines,
            next_id: 0,
            policy: AcpPermissionPolicy::RejectAll,
            tx: &tx,
            recorded: None,
        };
        let mut content = String::new();
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            connection.request(
                "session/prompt",
                serde_json::json!({ "sessionId": "s1", "prompt": [] }),
                true,
                &mut content,
            ),
        )
        .await
        .expect("agy was never told to cancel, so the old turn would keep running")
        .expect("cancelled turn should end cleanly");
        assert_eq!(result["stopReason"], "cancelled");
    }

    #[tokio::test]
    async fn next_turn_on_the_same_session_waits_until_the_interrupted_turn_has_stopped() {
        let first = antigravity_session_lock("s-wait").lock_owned().await;
        let second = antigravity_session_lock("s-wait");
        assert!(
            second.try_lock().is_err(),
            "a new turn must not load the session while the old agy process still owns it"
        );
        assert!(antigravity_session_lock("s-other").try_lock().is_ok());
        drop(first);
        assert!(second.try_lock().is_ok());
    }
    #[tokio::test]
    async fn unknown_model_from_agy_is_retried_because_agy_reports_it_while_its_model_list_is_still_offline(
    ) {
        let (_child, stdin, lines) = fake_agy(
            r#"read req; echo '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Unknown model ID: gemini-4-neon-high"}}'; sleep 30"#,
        );
        let (tx, _rx) = mpsc::channel(4);
        let mut connection = AcpConnection {
            stdin,
            lines,
            next_id: 0,
            policy: AcpPermissionPolicy::RejectAll,
            tx: &tx,
            recorded: None,
        };
        let error = set_model(&mut connection, "s1", "gemini-4-neon-high")
            .await
            .expect_err("agy rejected the model");
        let analysis = analyze_retry_failure(&error);
        assert!(
            analysis.is_temporary_upstream,
            "an offline agy must not turn a valid model into a hard failure"
        );
        assert_eq!(
            error.to_string(),
            "Antigravity session/set_model failed: Unknown model ID: gemini-4-neon-high"
        );
    }
}
