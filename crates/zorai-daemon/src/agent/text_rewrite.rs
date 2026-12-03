use super::*;
use futures::StreamExt;

const REWRITE_TEXT_MAX_CHARS: usize = 20_000;

const REWRITE_SYSTEM_PROMPT: &str =
    "You are a writing assistant. Rewrite the user's text according to the instruction. \
Instruction \"fix\" means correct grammar, spelling and punctuation only, changing nothing else. \
\"improve\" means make it clearer and more fluent. \"shorten\" means make it more concise. \
\"formal\" means use a formal, professional tone. \"friendly\" means use a warm, friendly tone. \
Any other instruction is a free-form request to follow. \
Reply with ONLY the rewritten text, in the same language as the input. \
Preserve the meaning, markdown, line breaks and placeholders such as {name}, {{var}}, %s or $1. \
No preamble, no explanation, no quotes, no code fences.";

pub(crate) fn rewrite_instruction(instruction: &str) -> String {
    match instruction.trim() {
        "" | "fix" => "fix".to_string(),
        other => other.to_string(),
    }
}

pub(crate) fn rewrite_text_prompt(text: &str, instruction: &str) -> Result<String> {
    if text.trim().is_empty() {
        anyhow::bail!("there is no text to rewrite");
    }
    let chars = text.chars().count();
    if chars > REWRITE_TEXT_MAX_CHARS {
        anyhow::bail!(
            "text is too long to rewrite ({chars} characters, limit {REWRITE_TEXT_MAX_CHARS})"
        );
    }
    Ok(format!(
        "Instruction: {}\n\nText:\n{}",
        rewrite_instruction(instruction),
        text
    ))
}

pub(crate) fn sanitize_rewritten_text(raw: &str) -> Option<String> {
    let mut text = raw.trim();
    if let Some(rest) = text.strip_prefix("```") {
        if let Some((_, body)) = rest.split_once('\n') {
            if let Some(inner) = body.trim_end().strip_suffix("```") {
                text = inner.trim();
            }
        }
    }
    for (open, close) in [("\"", "\""), ("“", "”"), ("'", "'")] {
        if text.len() >= open.len() + close.len() {
            if let Some(inner) = text
                .strip_prefix(open)
                .and_then(|rest| rest.strip_suffix(close))
            {
                if !inner.contains(open) && !inner.contains(close) {
                    text = inner.trim();
                    break;
                }
            }
        }
    }
    (!text.is_empty()).then(|| text.to_string())
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

pub(crate) fn resolve_rewrite_provider(
    config: &AgentConfig,
    provider: Option<&str>,
    model: Option<&str>,
    reasoning_effort: Option<&str>,
) -> Result<(String, ProviderConfig)> {
    let model = non_empty(model);
    let (provider_id, mut provider_config) = match non_empty(provider) {
        Some(provider_id) => (
            provider_id.to_string(),
            resolve_provider_config_for(config, provider_id, model)
                .with_context(|| format!("Provider {provider_id} is not configured"))?,
        ),
        None => (
            config.provider.clone(),
            resolve_provider_config_for(config, &config.provider, model)?,
        ),
    };
    if let Some(reasoning_effort) = non_empty(reasoning_effort) {
        provider_config.reasoning_effort = reasoning_effort.to_string();
    }
    Ok((provider_id, provider_config))
}

impl AgentEngine {
    pub(crate) async fn rewrite_text(
        &self,
        text: &str,
        instruction: &str,
        provider: Option<&str>,
        model: Option<&str>,
        reasoning_effort: Option<&str>,
    ) -> Result<String> {
        let prompt = rewrite_text_prompt(text, instruction)?;
        let config = self.config.read().await.clone();
        let (provider_id, mut provider_config) =
            resolve_rewrite_provider(&config, provider, model, reasoning_effort)?;
        crate::agent::coder::ensure_answer_room(&mut provider_config, 8192);
        drop(config);

        self.check_circuit_breaker(&provider_id).await?;
        let messages = vec![ApiMessage {
            role: "user".into(),
            content: ApiContent::Text(prompt),
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        }];
        let stream = send_completion_request(
            &self.http_client,
            &provider_id,
            &provider_config,
            REWRITE_SYSTEM_PROMPT,
            &messages,
            &[],
            provider_config.api_transport,
            None,
            None,
            RetryStrategy::Bounded {
                max_retries: 1,
                retry_delay_ms: 1000,
            },
        );
        let mut content = String::new();
        let mut stream = std::pin::pin!(stream);
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(value) => value,
                Err(error) => {
                    self.record_llm_outcome(&provider_id, false).await;
                    return Err(error);
                }
            };
            match chunk {
                CompletionChunk::Delta { content: delta, .. } => content.push_str(&delta),
                CompletionChunk::Done {
                    content: done_content,
                    ..
                } => {
                    self.record_llm_outcome(&provider_id, true).await;
                    if !done_content.trim().is_empty() {
                        content = done_content;
                    }
                    break;
                }
                CompletionChunk::Error { message } => {
                    self.record_llm_outcome(&provider_id, false).await;
                    anyhow::bail!("LLM error: {message}");
                }
                _ => {}
            }
        }
        sanitize_rewritten_text(&content)
            .ok_or_else(|| anyhow::anyhow!("the model returned an empty rewrite"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_with_secondary_provider() -> AgentConfig {
        let mut config = AgentConfig::default();
        config.provider = "openai".to_string();
        config.base_url = "https://api.openai.com/v1".to_string();
        config.model = "main-model".to_string();
        config.api_key = "main-key".to_string();
        config.reasoning_effort = "high".to_string();
        let mut secondary = resolve_active_provider_config(&config).unwrap();
        secondary.model = "secondary-default".to_string();
        secondary.api_key = "secondary-key".to_string();
        secondary.reasoning_effort = "medium".to_string();
        config.providers.insert("openrouter".to_string(), secondary);
        config
    }

    #[test]
    fn without_overrides_rewrites_keep_using_the_main_svarog_provider() {
        let config = config_with_secondary_provider();
        let expected = resolve_active_provider_config(&config).unwrap();
        let (provider_id, resolved) =
            resolve_rewrite_provider(&config, None, Some("  "), Some("")).unwrap();
        assert_eq!(provider_id, "openai");
        assert_eq!(resolved.model, expected.model);
        assert_eq!(resolved.api_key, expected.api_key);
        assert_eq!(resolved.reasoning_effort, expected.reasoning_effort);
    }

    #[test]
    fn chosen_provider_model_and_effort_replace_the_main_provider_for_rewrites() {
        let config = config_with_secondary_provider();
        let (provider_id, resolved) =
            resolve_rewrite_provider(&config, Some("openrouter"), None, None).unwrap();
        assert_eq!(provider_id, "openrouter");
        assert_eq!(resolved.model, "secondary-default");
        assert_eq!(resolved.api_key, "secondary-key");
        assert_eq!(resolved.reasoning_effort, "medium");

        let (_, resolved) =
            resolve_rewrite_provider(&config, Some("openrouter"), Some("tiny"), Some("low"))
                .unwrap();
        assert_eq!(resolved.model, "tiny");
        assert_eq!(resolved.reasoning_effort, "low");

        let (provider_id, resolved) =
            resolve_rewrite_provider(&config, None, Some("other-main"), Some("off")).unwrap();
        assert_eq!(provider_id, "openai");
        assert_eq!(resolved.model, "other-main");
        assert_eq!(resolved.reasoning_effort, "off");
    }

    #[test]
    fn unknown_provider_is_reported_instead_of_silently_falling_back() {
        let config = config_with_secondary_provider();
        let error = resolve_rewrite_provider(&config, Some("no-such-provider"), None, None)
            .unwrap_err()
            .to_string();
        assert_eq!(error, "Provider no-such-provider is not configured");
        assert!(!error.contains("key"));
    }

    #[test]
    fn empty_or_oversized_text_is_rejected_before_spending_a_model_call() {
        assert!(rewrite_text_prompt("   \n", "fix").is_err());
        let huge = "é".repeat(REWRITE_TEXT_MAX_CHARS + 1);
        assert!(rewrite_text_prompt(&huge, "fix").is_err());
        let at_limit = "é".repeat(REWRITE_TEXT_MAX_CHARS);
        assert!(rewrite_text_prompt(&at_limit, "fix").is_ok());
    }

    #[test]
    fn prompt_keeps_the_user_text_verbatim_and_defaults_to_fix() {
        let prompt = rewrite_text_prompt("  hello\n\n- item {name}", "").unwrap();
        assert_eq!(
            prompt,
            "Instruction: fix\n\nText:\n  hello\n\n- item {name}"
        );
        let prompt = rewrite_text_prompt("hi", "make it pirate speak").unwrap();
        assert!(prompt.starts_with("Instruction: make it pirate speak\n"));
    }

    #[test]
    fn wrapping_fences_and_quotes_are_stripped_so_the_rewrite_can_replace_the_selection() {
        assert_eq!(
            sanitize_rewritten_text("```markdown\n# Title\n\nBody line\n```").as_deref(),
            Some("# Title\n\nBody line")
        );
        assert_eq!(
            sanitize_rewritten_text("\"Hello there.\"").as_deref(),
            Some("Hello there.")
        );
        assert_eq!(
            sanitize_rewritten_text("“Cześć!”").as_deref(),
            Some("Cześć!")
        );
        assert_eq!(sanitize_rewritten_text("   "), None);
    }

    #[test]
    fn quotes_that_belong_to_the_text_are_kept() {
        assert_eq!(
            sanitize_rewritten_text("\"Yes,\" she said, \"now.\"").as_deref(),
            Some("\"Yes,\" she said, \"now.\"")
        );
        assert_eq!(
            sanitize_rewritten_text("Use ```code``` inline").as_deref(),
            Some("Use ```code``` inline")
        );
        assert_eq!(
            sanitize_rewritten_text("Line one\n\nLine two").as_deref(),
            Some("Line one\n\nLine two")
        );
    }
}
