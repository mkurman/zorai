use super::*;
use zorai_shared::providers::{PROVIDER_ID_OPENAI, PROVIDER_ID_OPENROUTER};

fn openai_config(reasoning_effort: &str) -> ProviderConfig {
    ProviderConfig {
        presence_penalty: None,
        base_url: "https://api.openai.com/v1".to_string(),
        model: "gpt-6.3-astra".to_string(),
        api_key: "sk-test".to_string(),
        assistant_id: String::new(),
        auth_source: AuthSource::ApiKey,
        api_transport: ApiTransport::Responses,
        reasoning_effort: reasoning_effort.to_string(),
        context_window_tokens: 0,
        response_schema: None,
        stop_sequences: None,
        temperature: None,
        top_p: None,
        top_k: None,
        metadata: None,
        service_tier: None,
        container: None,
        inference_geo: None,
        cache_control: None,
        max_tokens: None,
        anthropic_tool_choice: None,
        output_effort: None,
        openrouter_provider_order: Vec::new(),
        openrouter_provider_ignore: Vec::new(),
        openrouter_allow_fallbacks: None,
        openrouter_response_cache_enabled: false,
        huggingface_provider: None,
    }
}

fn read_file_tool() -> ToolDefinition {
    ToolDefinition {
        tool_type: "function".to_string(),
        function: ToolFunctionDef {
            name: "read_file".to_string(),
            description: "Read a file".to_string(),
            parameters: serde_json::json!({ "type": "object", "properties": {} }),
        },
    }
}

fn user_message() -> ApiMessage {
    ApiMessage {
        role: "user".to_string(),
        content: ApiContent::Text("migrate the repo".to_string()),
        reasoning: None,
        tool_call_id: None,
        name: None,
        tool_calls: None,
    }
}

async fn drain(rx: &mut mpsc::Receiver<Result<CompletionChunk>>) -> Vec<CompletionChunk> {
    let mut chunks = Vec::new();
    while let Ok(Some(chunk)) =
        tokio::time::timeout(std::time::Duration::from_millis(50), rx.recv()).await
    {
        chunks.push(chunk.expect("chunk"));
    }
    chunks
}

#[test]
fn persistent_effort_on_openai_api_key_starts_a_background_run_with_clock_and_no_fixed_effort() {
    let body = build_openai_responses_body(
        PROVIDER_ID_OPENAI,
        &openai_config("persistent"),
        "system",
        &[user_message()],
        &[read_file_tool()],
        None,
        false,
    );

    assert_eq!(
        body["reasoning"],
        serde_json::json!({ "experimental": { "persistent": { "deadline": "24h" } } }),
        "OpenAI rejects persistent reasoning combined with a fixed effort"
    );
    assert_eq!(body["background"], true);
    assert_eq!(
        body["store"], true,
        "background runs must be stored so they can be polled and chained"
    );
    assert_eq!(body["stream"], false);
    let tools = body["tools"].as_array().expect("tools");
    assert_eq!(tools[0]["name"], "read_file", "agent tools stay available");
    assert!(
        tools
            .iter()
            .any(|tool| tool == &serde_json::json!({ "type": "clock" })),
        "the model needs the hosted clock to track its deadline"
    );
}

#[test]
fn persistent_effort_degrades_to_high_where_persistent_mode_is_unavailable() {
    for (provider, codex_auth) in [(PROVIDER_ID_OPENROUTER, false), (PROVIDER_ID_OPENAI, true)] {
        let body = build_openai_responses_body(
            provider,
            &openai_config("persistent"),
            "system",
            &[user_message()],
            &[],
            None,
            codex_auth,
        );
        assert_eq!(
            body["reasoning"]["effort"], "high",
            "{provider} {codex_auth}"
        );
        assert!(body.get("background").is_none(), "{provider} {codex_auth}");
        assert_eq!(body["stream"], true, "{provider} {codex_auth}");
    }
}

#[tokio::test]
async fn background_deadline_exceeded_tells_the_operator_instead_of_ending_silently() {
    let (tx, mut rx) = mpsc::channel(8);
    emit_openai_background_terminal(
        PROVIDER_ID_OPENAI,
        serde_json::json!({
            "id": "resp_1",
            "status": "incomplete",
            "incomplete_details": { "reason": "reasoning_deadline_exceeded" },
            "output": [{ "type": "message", "content": [{ "type": "output_text", "text": "partial" }] }],
        }),
        &tx,
    )
    .await;

    let chunks = drain(&mut rx).await;
    assert!(matches!(
        chunks.as_slice(),
        [CompletionChunk::Error { message }] if message == PERSISTENT_DEADLINE_EXCEEDED_MESSAGE
    ));
}

#[tokio::test]
async fn background_completion_replays_text_and_tool_calls_into_the_turn() {
    let (tx, mut rx) = mpsc::channel(8);
    emit_openai_background_terminal(
        PROVIDER_ID_OPENAI,
        serde_json::json!({
            "id": "resp_2",
            "object": "response",
            "status": "completed",
            "output": [
                { "type": "reasoning_deadline", "id": "rd_1", "deadline": "2026-12-12T00:00:00Z", "reason": "activated" },
                { "type": "clock_call", "call_id": "clk_1" },
                { "type": "reasoning", "summary": [{ "type": "summary_text", "text": "checked the clock" }] },
                { "type": "message", "content": [{ "type": "output_text", "text": "reading now" }] },
                { "type": "function_call", "call_id": "call_1", "name": "read_file", "arguments": "{}" }
            ],
            "usage": { "input_tokens": 10, "output_tokens": 5 }
        }),
        &tx,
    )
    .await;

    let chunks = drain(&mut rx).await;
    assert!(matches!(
        &chunks[0],
        CompletionChunk::Delta { content, reasoning: Some(reasoning) }
            if content == "reading now" && reasoning == "checked the clock"
    ));
    match &chunks[1] {
        CompletionChunk::ToolCalls {
            tool_calls,
            response_id,
            input_tokens,
            ..
        } => {
            assert_eq!(
                tool_calls.len(),
                1,
                "clock calls are hosted, not ours to run"
            );
            assert_eq!(tool_calls[0].id, "call_1");
            assert_eq!(
                response_id.as_deref(),
                Some("resp_2"),
                "the next request chains from this id to keep timing items server-side"
            );
            assert_eq!(*input_tokens, Some(10));
        }
        other => panic!("expected tool calls, got {other:?}"),
    }
}

#[tokio::test]
async fn background_failure_surfaces_the_upstream_error() {
    let (tx, mut rx) = mpsc::channel(8);
    emit_openai_background_terminal(
        PROVIDER_ID_OPENAI,
        serde_json::json!({
            "id": "resp_3",
            "status": "failed",
            "error": { "code": "server_error", "message": "boom" }
        }),
        &tx,
    )
    .await;

    let chunks = drain(&mut rx).await;
    assert!(matches!(chunks.as_slice(), [CompletionChunk::Error { .. }]));
}
