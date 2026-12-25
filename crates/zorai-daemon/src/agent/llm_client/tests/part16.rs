use super::*;

fn request_body(model: &str, reasoning_effort: &str) -> serde_json::Value {
    let config = ProviderConfig {
        presence_penalty: None,
        base_url: "https://api.anthropic.com".to_string(),
        model: model.to_string(),
        api_key: "secret".to_string(),
        assistant_id: String::new(),
        auth_source: AuthSource::ApiKey,
        api_transport: ApiTransport::ChatCompletions,
        reasoning_effort: reasoning_effort.to_string(),
        context_window_tokens: 0,
        response_schema: None,
        stop_sequences: None,
        temperature: Some(0.5),
        top_p: Some(0.9),
        top_k: Some(40),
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
    };
    let request = build_anthropic_request(
        &reqwest::Client::new(),
        "anthropic",
        &config,
        "system",
        &[ApiMessage {
            role: "user".to_string(),
            content: ApiContent::Text("hello".to_string()),
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        }],
        &[],
        false,
    )
    .expect("request should build");
    serde_json::from_slice(
        request
            .body()
            .and_then(|body| body.as_bytes())
            .expect("body bytes"),
    )
    .expect("json body")
}

#[test]
fn models_that_reject_thinking_budgets_and_sampling_get_adaptive_thinking_with_the_chosen_effort() {
    for model in [
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-opus-5-5",
        "claude-fable-5-2",
        "claude-haiku-5-5",
        "claude-opus-4-8",
        "claude-opus-4-7",
    ] {
        let body = request_body(model, "xhigh");
        assert_eq!(body["thinking"]["type"], "adaptive", "{model}");
        assert!(body["thinking"]["budget_tokens"].is_null(), "{model}");
        assert_eq!(body["output_config"]["effort"], "xhigh", "{model}");
        for field in ["temperature", "top_p", "top_k"] {
            assert!(body[field].is_null(), "{model} rejects {field}");
        }
    }
}

#[test]
fn reasoning_off_sends_no_thinking_field_because_the_5_6_models_reject_disabling_it() {
    let body = request_body("claude-opus-5-6", "off");
    assert!(body["thinking"].is_null());
    assert!(body["output_config"].is_null());
}

#[test]
fn always_thinking_models_get_room_to_answer_after_their_reasoning() {
    assert_eq!(
        request_body("claude-sonnet-5-6", "high")["max_tokens"],
        64_000
    );
    assert_eq!(request_body("claude-sonnet-4-6", "off")["max_tokens"], 4096);
}

#[test]
fn older_models_keep_budget_thinking_and_sampling() {
    for model in ["claude-sonnet-4-5-20250929", "claude-haiku-4-5-20251001"] {
        let body = request_body(model, "low");
        assert_eq!(body["thinking"]["type"], "enabled", "{model}");
        assert_eq!(body["thinking"]["budget_tokens"], 1024, "{model}");
        assert_eq!(body["top_k"], 40, "{model}");
    }
}
