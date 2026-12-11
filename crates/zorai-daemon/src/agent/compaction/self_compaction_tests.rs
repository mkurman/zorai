use super::*;
use crate::agent::AgentEngine;
use crate::session_manager::SessionManager;
use std::sync::{Arc, Mutex as StdMutex};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn spawn_recording_server(bodies: Arc<StdMutex<Vec<String>>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local addr");
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let bodies = bodies.clone();
            tokio::spawn(async move {
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 8192];
                let body = loop {
                    let read = socket.read(&mut chunk).await.unwrap_or(0);
                    if read == 0 {
                        break String::new();
                    }
                    buffer.extend_from_slice(&chunk[..read]);
                    let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") else {
                        continue;
                    };
                    let headers = String::from_utf8_lossy(&buffer[..end]).to_ascii_lowercase();
                    let length = headers
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length:"))
                        .and_then(|value| value.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buffer.len() >= end + 4 + length {
                        break String::from_utf8_lossy(&buffer[end + 4..end + 4 + length])
                            .to_string();
                    }
                };
                bodies.lock().expect("lock").push(body);
                let response = concat!(
                    "HTTP/1.1 200 OK\r\n",
                    "content-type: text/event-stream\r\n",
                    "connection: close\r\n",
                    "\r\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"# checkpoint by the thread model\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":3}}\n\n",
                    "data: [DONE]\n\n"
                );
                let _ = socket.write_all(response.as_bytes()).await;
            });
        }
    });
    format!("http://{addr}/v1")
}

fn provider_config(base_url: String) -> ProviderConfig {
    ProviderConfig {
        presence_penalty: None,
        base_url,
        model: "thread-model".to_string(),
        api_key: "test-key".to_string(),
        assistant_id: String::new(),
        auth_source: AuthSource::ApiKey,
        api_transport: ApiTransport::ChatCompletions,
        reasoning_effort: "low".to_string(),
        context_window_tokens: 128_000,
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

fn text_message(role: &str, text: &str) -> ApiMessage {
    ApiMessage {
        role: role.to_string(),
        content: ApiContent::Text(text.to_string()),
        reasoning: None,
        tool_call_id: None,
        name: None,
        tool_calls: None,
    }
}

#[tokio::test]
async fn thread_model_compaction_resends_the_cached_turn_prefix_and_only_appends_the_request() {
    let bodies = Arc::new(StdMutex::new(Vec::new()));
    let root = tempdir().unwrap();
    let manager = SessionManager::new_test(root.path()).await;
    let engine = AgentEngine::new_test(manager, AgentConfig::default(), root.path()).await;
    let provider = provider_config(spawn_recording_server(bodies.clone()).await);
    let tools = vec![ToolDefinition {
        tool_type: "function".to_string(),
        function: ToolFunctionDef {
            name: "read_file".to_string(),
            description: "Read a file".to_string(),
            parameters: serde_json::json!({"type": "object", "properties": {}}),
        },
    }];
    let turn_messages = vec![
        text_message("user", "fix the login bug"),
        text_message("assistant", "found it in auth.rs"),
        text_message("user", "now add a test"),
    ];
    let request = ThreadSelfCompactionRequest {
        provider_id: "openai",
        provider_config: &provider,
        system_prompt: "THREAD SYSTEM PROMPT",
        tools: &tools,
        prepared: PreparedLlmRequest {
            messages: turn_messages.clone(),
            transport: ApiTransport::ChatCompletions,
            previous_response_id: None,
            upstream_thread_id: None,
            force_connection_close: false,
        },
    };

    let payload = engine
        .run_thread_self_compaction(&request, 1, 4_000)
        .await
        .expect("self compaction succeeds");

    assert_eq!(payload, "# checkpoint by the thread model");
    let bodies = bodies.lock().unwrap();
    assert_eq!(
        bodies.len(),
        1,
        "exactly one request, no separate summarizer call"
    );
    let body: serde_json::Value = serde_json::from_str(&bodies[0]).expect("json body");
    assert_eq!(body["model"], "thread-model");
    let sent = body["messages"].as_array().expect("messages");
    assert_eq!(sent[0]["role"], "system");
    assert_eq!(sent[0]["content"], "THREAD SYSTEM PROMPT");
    let conversation: Vec<_> = sent[1..sent.len() - 1]
        .iter()
        .map(|message| (message["role"].clone(), message["content"].clone()))
        .collect();
    let expected: Vec<_> = turn_messages
        .iter()
        .map(|message| match &message.content {
            ApiContent::Text(text) => (serde_json::json!(message.role), serde_json::json!(text)),
            ApiContent::Blocks(_) => unreachable!(),
        })
        .collect();
    assert_eq!(
        conversation, expected,
        "turn prefix must be identical so the provider cache hits"
    );
    let instruction = sent.last().unwrap();
    assert_eq!(instruction["role"], "user");
    assert!(instruction["content"]
        .as_str()
        .unwrap()
        .starts_with("[Session compaction request from the runtime"));
    assert_eq!(
        body["tools"][0]["function"]["name"], "read_file",
        "tools stay in the cached prefix"
    );
}

#[test]
fn self_compaction_instruction_tells_the_model_which_recent_messages_survive() {
    assert!(thread_self_compaction_instruction(3, 1_000)
        .contains("most recent 3 messages stay verbatim"));
    assert!(thread_self_compaction_instruction(0, 1_000)
        .contains("Nothing after your checkpoint is kept"));
    assert!(thread_self_compaction_instruction(0, 1_000).contains("Do not call tools"));
}
