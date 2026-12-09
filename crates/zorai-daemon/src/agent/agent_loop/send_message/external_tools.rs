use super::*;

fn external_tool_message(
    role: MessageRole,
    content: String,
    tool_calls: Option<Vec<ToolCall>>,
    call: Option<&ToolCall>,
    status: Option<&str>,
) -> AgentMessage {
    let call = call.filter(|_| role == MessageRole::Tool);
    AgentMessage {
        reasoning_tokens: None,
        thinking_ms: None,
        id: generate_message_id(),
        role,
        content,
        content_blocks: Vec::new(),
        tool_calls,
        tool_call_id: call.map(|call| call.id.clone()),
        tool_name: call.map(|call| call.function.name.clone()),
        tool_arguments: call.map(|call| call.function.arguments.clone()),
        tool_status: status.map(ToOwned::to_owned),
        weles_review: None,
        input_tokens: 0,
        output_tokens: 0,
        cost: None,
        provider: None,
        model: None,
        api_transport: None,
        response_id: None,
        upstream_message: None,
        provider_final_result: None,
        author_agent_id: None,
        author_agent_name: None,
        reasoning: None,
        message_kind: AgentMessageKind::Normal,
        compaction_strategy: None,
        compaction_payload: None,
        offloaded_payload_id: None,
        tool_output_preview_path: None,
        structural_refs: Vec::new(),
        pinned_for_compaction: false,
        timestamp: now_millis(),
        feedback: None,
    }
}

impl<'a> SendMessageRunner<'a> {
    pub(super) async fn record_external_tool_call(
        &mut self,
        id: String,
        name: String,
        arguments: String,
    ) {
        let call = ToolCall {
            id,
            function: ToolFunction { name, arguments },
            weles_review: None,
        };
        let message = external_tool_message(
            MessageRole::Assistant,
            String::new(),
            Some(vec![call.clone()]),
            Some(&call),
            None,
        );
        let _ = self.engine.event_tx.send(AgentEvent::ToolCall {
            thread_id: self.tid.clone(),
            call_id: call.id.clone(),
            name: call.function.name.clone(),
            arguments: call.function.arguments.clone(),
            weles_review: None,
            message_id: Some(message.id.clone()),
            turn_input_tokens: None,
            turn_output_tokens: None,
            turn_cost_usd: None,
        });
        let mut threads = self.engine.threads.write().await;
        if let Some(thread) = threads.get_mut(&self.tid) {
            thread.messages.push(message);
        }
        self.external_tool_calls.insert(call.id.clone(), call);
    }

    pub(super) async fn record_external_tool_result(
        &mut self,
        id: String,
        content: String,
        is_error: bool,
    ) {
        let call = self
            .external_tool_calls
            .remove(&id)
            .unwrap_or_else(|| ToolCall {
                id: id.clone(),
                function: ToolFunction {
                    name: "tool".to_string(),
                    arguments: "{}".to_string(),
                },
                weles_review: None,
            });
        let message = external_tool_message(
            MessageRole::Tool,
            content.clone(),
            None,
            Some(&call),
            Some(if is_error { "error" } else { "done" }),
        );
        let _ = self.engine.event_tx.send(AgentEvent::ToolResult {
            thread_id: self.tid.clone(),
            call_id: call.id.clone(),
            name: call.function.name.clone(),
            content,
            is_error,
            weles_review: None,
            message_id: Some(message.id.clone()),
        });
        let mut threads = self.engine.threads.write().await;
        if let Some(thread) = threads.get_mut(&self.tid) {
            thread.messages.push(message);
        }
    }

    pub(super) async fn record_external_text(&mut self, text: &str) {
        if text.trim().is_empty() {
            return;
        }
        let message =
            external_tool_message(MessageRole::Assistant, text.to_string(), None, None, None);
        let mut threads = self.engine.threads.write().await;
        if let Some(thread) = threads.get_mut(&self.tid) {
            thread.messages.push(message);
        }
    }

    pub(super) async fn close_open_external_tool_calls(&mut self) {
        let mut ids = self.external_tool_calls.keys().cloned().collect::<Vec<_>>();
        ids.sort();
        for id in ids {
            self.record_external_tool_result(id, String::new(), false)
                .await;
        }
    }
}
