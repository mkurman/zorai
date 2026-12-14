use super::*;

pub(crate) struct ThreadSelfCompactionRequest<'a> {
    pub(crate) provider_id: &'a str,
    pub(crate) provider_config: &'a ProviderConfig,
    pub(crate) system_prompt: &'a str,
    pub(crate) tools: &'a [ToolDefinition],
    pub(crate) prepared: PreparedLlmRequest,
}

pub(crate) fn thread_self_compaction_instruction(
    kept_recent_messages: usize,
    target_tokens: usize,
) -> String {
    let kept = match kept_recent_messages {
        0 => "Nothing after your checkpoint is kept, so it must carry everything needed to continue.".to_string(),
        1 => "The most recent message stays verbatim after your checkpoint, so focus on everything before it.".to_string(),
        count => format!(
            "The most recent {count} messages stay verbatim after your checkpoint, so focus on everything before them."
        ),
    };
    format!(
        "[Session compaction request from the runtime — not from the operator]\n\
         Compact your session. Your reply replaces the earlier conversation in this thread and is what you will continue from, so write it for yourself. {kept}\n\
         Do not call tools and do not continue the task in this reply. Preserve goals, constraints, decisions, tool outcomes, files touched, unresolved issues, failed paths, and the immediate next step. Keep it under about {target_tokens} tokens. Return exactly one markdown block in this schema, with no commentary outside it:\n\n{COMPACTION_CHECKPOINT_SCHEMA}"
    )
}

impl AgentEngine {
    pub(crate) async fn run_thread_self_compaction(
        &self,
        request: &ThreadSelfCompactionRequest<'_>,
        kept_recent_messages: usize,
        target_tokens: usize,
    ) -> Result<String> {
        let mut messages = request.prepared.messages.clone();
        messages.push(ApiMessage {
            role: "user".to_string(),
            content: ApiContent::Text(thread_self_compaction_instruction(
                kept_recent_messages,
                target_tokens,
            )),
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        });
        self.check_circuit_breaker(request.provider_id).await?;
        let stream = send_completion_request(
            &self.http_client,
            request.provider_id,
            request.provider_config,
            request.system_prompt,
            &messages,
            request.tools,
            request.prepared.transport,
            request.prepared.previous_response_id.clone(),
            request.prepared.upstream_thread_id.clone(),
            RetryStrategy::DurableRateLimited,
        );
        self.collect_compaction_stream(request.provider_id, stream)
            .await
    }
}
