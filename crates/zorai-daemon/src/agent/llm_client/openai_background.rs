use super::*;

const BACKGROUND_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);
const MAX_CONSECUTIVE_POLL_FAILURES: u32 = 5;
pub(crate) const PERSISTENT_DEADLINE_EXCEEDED_MESSAGE: &str =
    "Persistent reasoning reached its 24-hour deadline before finishing. Send a follow-up message to start a new turn with a fresh deadline.";

struct BackgroundCancelGuard {
    request: Option<reqwest::RequestBuilder>,
}

impl Drop for BackgroundCancelGuard {
    fn drop(&mut self) {
        let Some(request) = self.request.take() else {
            return;
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let _ = request.send().await;
            });
        }
    }
}

fn background_status(response: &serde_json::Value) -> &str {
    response
        .get("status")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
}

fn background_response_pending(response: &serde_json::Value) -> bool {
    matches!(background_status(response), "queued" | "in_progress")
}

async fn fetch_openai_background_response(
    client: &reqwest::Client,
    provider: &str,
    config: &ProviderConfig,
    copilot_initiator: CopilotInitiator,
    response_url: &str,
) -> Result<serde_json::Value> {
    let response = apply_openai_auth_headers(
        client.get(response_url),
        provider,
        config,
        copilot_initiator,
    )
    .send()
    .await?;
    if !response.status().is_success() {
        let status = response.status();
        let retry_after_ms = extract_retry_after_ms(Some(response.headers()), "");
        let text = response.text().await.unwrap_or_default();
        return Err(classify_http_failure_with_retry_after(
            status,
            provider,
            &text,
            retry_after_ms.or_else(|| extract_retry_after_ms(None, &text)),
        ));
    }
    Ok(response.json().await?)
}

pub(crate) async fn poll_openai_background_response(
    client: &reqwest::Client,
    provider: &str,
    config: &ProviderConfig,
    copilot_initiator: CopilotInitiator,
    url: &str,
    response: reqwest::Response,
    tx: &mpsc::Sender<Result<CompletionChunk>>,
) -> Result<()> {
    let mut current: serde_json::Value = response
        .json()
        .await
        .context("failed to read background Responses payload")?;
    let Some(id) = current
        .get("id")
        .and_then(|value| value.as_str())
        .map(ToOwned::to_owned)
    else {
        return Err(openai_responses_stream_parse_error(
            provider,
            "background response did not include an id",
            serde_json::json!({ "provider": provider }),
        ));
    };
    let response_url = format!("{}/{id}", url.trim_end_matches('/'));
    let mut guard = BackgroundCancelGuard {
        request: Some(apply_openai_auth_headers(
            client
                .post(format!("{response_url}/cancel"))
                .header("Content-Type", "application/json"),
            provider,
            config,
            copilot_initiator,
        )),
    };
    let mut failures = 0u32;
    while background_response_pending(&current) {
        let keepalive = CompletionChunk::Delta {
            content: String::new(),
            reasoning: None,
        };
        if tx.send(Ok(keepalive)).await.is_err() {
            return Ok(());
        }
        tokio::time::sleep(BACKGROUND_POLL_INTERVAL).await;
        match fetch_openai_background_response(
            client,
            provider,
            config,
            copilot_initiator,
            &response_url,
        )
        .await
        {
            Ok(next) => {
                current = next;
                failures = 0;
            }
            Err(error) => {
                failures += 1;
                if failures >= MAX_CONSECUTIVE_POLL_FAILURES {
                    return Err(error);
                }
                tracing::warn!(
                    provider,
                    response_id = %id,
                    error = %error,
                    "background response poll failed"
                );
            }
        }
    }
    guard.request = None;
    emit_openai_background_terminal(provider, current, tx).await;
    Ok(())
}

pub(crate) async fn emit_openai_background_terminal(
    provider: &str,
    response: serde_json::Value,
    tx: &mpsc::Sender<Result<CompletionChunk>>,
) {
    let response_id = response
        .get("id")
        .and_then(|value| value.as_str())
        .map(ToOwned::to_owned);
    let status = background_status(&response).to_owned();
    if status != "completed" && status != "incomplete" {
        let error = response.get("error");
        let failure = classify_openai_responses_stream_failure(
            provider,
            "response.failed",
            error
                .and_then(|value| value.get("code"))
                .and_then(|value| value.as_str()),
            error
                .and_then(|value| value.get("message"))
                .and_then(|value| value.as_str()),
            serde_json::json!({
                "provider": provider,
                "event_type": "response.failed",
                "response_id": response_id,
                "response_status": status,
                "upstream_error": error,
            }),
        );
        let _ = tx
            .send(Ok(CompletionChunk::Error {
                message: responses_stream_failure_message(&failure),
            }))
            .await;
        return;
    }
    if response
        .pointer("/incomplete_details/reason")
        .and_then(|value| value.as_str())
        == Some("reasoning_deadline_exceeded")
    {
        let _ = tx
            .send(Ok(CompletionChunk::Error {
                message: PERSISTENT_DEADLINE_EXCEEDED_MESSAGE.to_string(),
            }))
            .await;
        return;
    }

    let mut content = String::new();
    let mut reasoning = String::new();
    let mut pending_tool_calls: HashMap<u32, PendingToolCall> = HashMap::new();
    let output = response
        .get("output")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    for (index, item) in output.iter().enumerate() {
        match item.get("type").and_then(|value| value.as_str()) {
            Some("message") => {
                for part in item
                    .get("content")
                    .and_then(|value| value.as_array())
                    .into_iter()
                    .flatten()
                {
                    if part.get("type").and_then(|value| value.as_str()) == Some("output_text") {
                        if let Some(text) = part.get("text").and_then(|value| value.as_str()) {
                            content.push_str(text);
                        }
                    }
                }
            }
            Some("reasoning") => {
                if let Some(summary) = extract_reasoning_summary_text(item) {
                    if !reasoning.is_empty() {
                        reasoning.push('\n');
                    }
                    reasoning.push_str(&summary);
                }
            }
            Some("function_call") => apply_openai_responses_function_call_item(
                &mut pending_tool_calls,
                index as u32,
                item,
            ),
            _ => {}
        }
    }
    if !content.is_empty() || !reasoning.is_empty() {
        let _ = tx
            .send(Ok(CompletionChunk::Delta {
                content: content.clone(),
                reasoning: (!reasoning.is_empty()).then(|| reasoning.clone()),
            }))
            .await;
    }
    let terminal: Option<OpenAiResponsesTerminalResponse> =
        serde_json::from_value(response.clone()).ok();
    let (input_tokens, output_tokens) = terminal
        .as_ref()
        .map(|terminal| terminal.usage.normalized_input_output_tokens())
        .unwrap_or((0, 0));
    emit_openai_responses_terminal_chunk(
        tx,
        response_id,
        &content,
        &reasoning,
        &mut pending_tool_calls,
        terminal,
        serde_json::to_string(&response).ok(),
        input_tokens,
        output_tokens,
    )
    .await;
}
