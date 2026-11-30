use super::*;

const TOOL_RESULT_MAX_CHARS: usize = 16_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AcpPermissionPolicy {
    AllowAll,
    RejectAll,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AcpLaunch {
    pub skip_permissions: bool,
    pub mode: &'static str,
    pub policy: AcpPermissionPolicy,
    pub ask_instruction: bool,
}

pub(crate) fn acp_launch(system_prompt: &str, permission_mode: Option<&str>) -> AcpLaunch {
    use crate::agent::composer_mode::{mode_prompt_block, ComposerMode};
    let in_mode = |mode| mode_prompt_block(mode).is_some_and(|block| system_prompt.contains(block));
    if in_mode(ComposerMode::Plan) || in_mode(ComposerMode::Ask) {
        return AcpLaunch {
            skip_permissions: false,
            mode: "plan",
            policy: AcpPermissionPolicy::RejectAll,
            ask_instruction: in_mode(ComposerMode::Ask),
        };
    }
    match permission_mode.map(str::trim) {
        Some("bypassPermissions") => AcpLaunch {
            skip_permissions: true,
            mode: "default",
            policy: AcpPermissionPolicy::AllowAll,
            ask_instruction: false,
        },
        Some("acceptEdits") => AcpLaunch {
            skip_permissions: false,
            mode: "accept-edits",
            policy: AcpPermissionPolicy::RejectAll,
            ask_instruction: false,
        },
        _ => AcpLaunch {
            skip_permissions: false,
            mode: "default",
            policy: AcpPermissionPolicy::RejectAll,
            ask_instruction: false,
        },
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum AcpItem {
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

fn clip(text: String) -> String {
    if text.chars().count() > TOOL_RESULT_MAX_CHARS {
        format!(
            "{}\n… (truncated)",
            text.chars().take(TOOL_RESULT_MAX_CHARS).collect::<String>()
        )
    } else {
        text
    }
}

fn tool_output_text(update: &serde_json::Value) -> String {
    let from_content = update
        .get("content")
        .and_then(|value| value.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.pointer("/content/text")
                        .or_else(|| item.get("text"))
                        .and_then(|value| value.as_str())
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    if !from_content.trim().is_empty() {
        return clip(from_content);
    }
    match update.get("rawOutput") {
        Some(serde_json::Value::String(text)) => clip(text.clone()),
        Some(value) if !value.is_null() => clip(value.to_string()),
        _ => String::new(),
    }
}

fn shorten_paths(text: &str) -> String {
    text.split(' ')
        .map(|word| {
            let trimmed = word.trim_end_matches('/');
            match trimmed.rsplit_once('/') {
                Some((_, name)) if !name.is_empty() && !word.contains("://") => name,
                _ => word,
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn acp_update_items(update: &serde_json::Value) -> Vec<AcpItem> {
    let text = || {
        update
            .pointer("/content/text")
            .and_then(|value| value.as_str())
            .filter(|text| !text.is_empty())
            .map(ToOwned::to_owned)
    };
    match update.get("sessionUpdate").and_then(|value| value.as_str()) {
        Some("agent_message_chunk") => text().map(AcpItem::Text).into_iter().collect(),
        Some("agent_thought_chunk") => text().map(AcpItem::Reasoning).into_iter().collect(),
        Some("tool_call") => {
            let id = update
                .get("toolCallId")
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .to_string();
            let name = update
                .get("name")
                .or_else(|| update.get("kind"))
                .and_then(|value| value.as_str())
                .unwrap_or("tool")
                .to_string();
            let mut arguments = update
                .get("rawInput")
                .or_else(|| update.get("args"))
                .cloned()
                .filter(|value| value.is_object())
                .unwrap_or_else(|| serde_json::json!({}));
            let summary = arguments
                .get("toolSummary")
                .and_then(|value| value.as_str())
                .or_else(|| update.get("title").and_then(|value| value.as_str()))
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(shorten_paths);
            if let Some(summary) = summary {
                if arguments.get("description").is_none() {
                    arguments["description"] = serde_json::Value::String(summary);
                }
            }
            vec![AcpItem::ToolCall {
                id,
                name,
                arguments: arguments.to_string(),
            }]
        }
        Some("tool_call_update") => match update.get("status").and_then(|value| value.as_str()) {
            Some(status @ ("completed" | "failed")) => vec![AcpItem::ToolResult {
                id: update
                    .get("toolCallId")
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .to_string(),
                content: tool_output_text(update),
                is_error: status == "failed",
            }],
            _ => Vec::new(),
        },
        _ => Vec::new(),
    }
}

pub(crate) fn acp_permission_response(
    request: &serde_json::Value,
    policy: AcpPermissionPolicy,
) -> serde_json::Value {
    let options = request
        .pointer("/params/options")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    let wanted = if policy == AcpPermissionPolicy::AllowAll {
        ["allow_once", "allow_always"]
    } else {
        ["reject_once", "reject_always"]
    };
    let choice = options
        .iter()
        .find(|option| {
            option
                .get("kind")
                .and_then(|value| value.as_str())
                .is_some_and(|kind| wanted.contains(&kind))
        })
        .and_then(|option| option.get("optionId").cloned());
    let outcome = match choice {
        Some(option_id) => serde_json::json!({ "outcome": "selected", "optionId": option_id }),
        None => serde_json::json!({ "outcome": "cancelled" }),
    };
    serde_json::json!({ "jsonrpc": "2.0", "id": request.get("id").cloned().unwrap_or(serde_json::Value::Null), "result": { "outcome": outcome } })
}

fn image_data(url: &str) -> Option<(String, String)> {
    use base64::Engine as _;
    let url = url.trim();
    if let Some(data) = url.strip_prefix("data:") {
        let (header, payload) = data.split_once(',')?;
        let mime = header
            .split(';')
            .next()
            .filter(|value| !value.is_empty())
            .unwrap_or("image/png");
        return header
            .contains(";base64")
            .then(|| (mime.to_string(), payload.to_string()));
    }
    let path = url.strip_prefix("file://")?;
    let mime = match path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => "image/png",
    };
    Some((
        mime.to_string(),
        base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).ok()?),
    ))
}

pub(crate) fn acp_prompt_blocks(
    message: &ApiMessage,
    ask_instruction: bool,
) -> Vec<serde_json::Value> {
    let mut blocks = Vec::new();
    if ask_instruction {
        blocks.push(serde_json::json!({ "type": "text", "text": "(Ask mode: answer the question directly from what you can read; do not write an implementation plan.)" }));
    }
    match &message.content {
        ApiContent::Text(text) => blocks.push(serde_json::json!({ "type": "text", "text": text })),
        ApiContent::Blocks(items) => {
            for item in items {
                if let Some(text) = item
                    .get("text")
                    .and_then(|value| value.as_str())
                    .filter(|text| !text.trim().is_empty())
                {
                    blocks.push(serde_json::json!({ "type": "text", "text": text }));
                } else if let Some((mime, data)) = item
                    .get("image_url")
                    .and_then(|value| value.as_str())
                    .and_then(image_data)
                {
                    blocks.push(
                        serde_json::json!({ "type": "image", "mimeType": mime, "data": data }),
                    );
                }
            }
        }
    }
    blocks
}

pub(crate) fn acp_prompt_with_recap(
    messages: &[ApiMessage],
    prompt: Vec<serde_json::Value>,
) -> Vec<serde_json::Value> {
    let Some(recap) = messages
        .iter()
        .rev()
        .filter(|message| message.role == "user")
        .nth(1)
    else {
        return prompt;
    };
    let mut blocks = acp_prompt_blocks(recap, false);
    blocks.extend(prompt);
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::composer_mode::{mode_prompt_block, ComposerMode};

    #[test]
    fn security_level_and_composer_mode_pick_the_antigravity_mode_and_approval_policy() {
        let yolo = acp_launch("base", Some("bypassPermissions"));
        assert_eq!(
            (yolo.skip_permissions, yolo.mode, yolo.policy),
            (true, "default", AcpPermissionPolicy::AllowAll)
        );
        assert_eq!(acp_launch("base", Some("acceptEdits")).mode, "accept-edits");
        assert_eq!(
            acp_launch("base", None).policy,
            AcpPermissionPolicy::RejectAll
        );
        let plan = acp_launch(
            &format!("base\n\n{}", mode_prompt_block(ComposerMode::Plan).unwrap()),
            Some("bypassPermissions"),
        );
        assert_eq!(
            (plan.mode, plan.skip_permissions, plan.ask_instruction),
            ("plan", false, false)
        );
        assert!(
            acp_launch(
                &format!("base\n\n{}", mode_prompt_block(ComposerMode::Ask).unwrap()),
                None
            )
            .ask_instruction
        );
    }

    #[test]
    fn tool_labels_show_file_names_instead_of_long_relative_paths() {
        assert_eq!(
            shorten_paths("File ../../../../mnt/e/gitlab/ai/grpo-llm-evaluator/compound.py"),
            "File compound.py"
        );
        assert_eq!(shorten_paths("Read src/ and lib/x.rs"), "Read src/ and x.rs");
        assert_eq!(
            shorten_paths("Fetch https://example.com/a/b"),
            "Fetch https://example.com/a/b"
        );
        assert_eq!(shorten_paths("Thought for 3s"), "Thought for 3s");
    }

    #[test]
    fn acp_updates_become_text_reasoning_and_native_tool_rows() {
        assert_eq!(
            acp_update_items(
                &serde_json::json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "The file" } })
            ),
            vec![AcpItem::Text("The file".into())]
        );
        assert_eq!(
            acp_update_items(
                &serde_json::json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "plan" } })
            ),
            vec![AcpItem::Reasoning("plan".into())]
        );
        let call = acp_update_items(
            &serde_json::json!({ "sessionUpdate": "tool_call", "toolCallId": "c1", "name": "read_file", "status": "in_progress", "kind": "read", "title": "File note.txt", "rawInput": { "Path": "/w/note.txt" } }),
        );
        assert_eq!(
            call,
            vec![AcpItem::ToolCall {
                id: "c1".into(),
                name: "read_file".into(),
                arguments: r#"{"Path":"/w/note.txt","description":"File note.txt"}"#.into()
            }]
        );
        let command = acp_update_items(
            &serde_json::json!({ "sessionUpdate": "tool_call", "toolCallId": "c2", "name": "run_command", "title": "echo hi && df -h", "rawInput": { "CommandLine": "echo hi && df -h", "toolSummary": "Check disk usage" } }),
        );
        let AcpItem::ToolCall { arguments, .. } = &command[0] else {
            panic!()
        };
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(arguments).unwrap()["description"],
            "Check disk usage"
        );
        assert!(acp_update_items(&serde_json::json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "in_progress" })).is_empty());
        let done = acp_update_items(
            &serde_json::json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "failed", "content": [{ "type": "content", "content": { "type": "text", "text": "denied" } }] }),
        );
        assert_eq!(
            done,
            vec![AcpItem::ToolResult {
                id: "c1".into(),
                content: "denied".into(),
                is_error: true
            }]
        );
        assert!(acp_update_items(
            &serde_json::json!({ "sessionUpdate": "usage_update", "used": 0 })
        )
        .is_empty());
    }

    #[test]
    fn permission_requests_are_answered_by_policy_since_zorai_cannot_prompt_mid_turn() {
        let request = serde_json::json!({ "id": 7, "method": "session/request_permission", "params": { "options": [
            { "optionId": "a", "kind": "allow_once" }, { "optionId": "r", "kind": "reject_once" }
        ] } });
        assert_eq!(
            acp_permission_response(&request, AcpPermissionPolicy::AllowAll)["result"]["outcome"],
            serde_json::json!({ "outcome": "selected", "optionId": "a" })
        );
        assert_eq!(
            acp_permission_response(&request, AcpPermissionPolicy::RejectAll)["result"]["outcome"],
            serde_json::json!({ "outcome": "selected", "optionId": "r" })
        );
        assert_eq!(
            acp_permission_response(&request, AcpPermissionPolicy::RejectAll)["id"],
            7
        );
    }

    #[test]
    fn prompts_carry_text_and_images_and_ask_mode_adds_its_instruction() {
        let message = ApiMessage {
            role: "user".into(),
            content: ApiContent::Blocks(vec![
                serde_json::json!({ "type": "input_text", "text": "what is this?" }),
                serde_json::json!({ "type": "input_image", "image_url": "data:image/png;base64,AAA=" }),
            ]),
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        };
        let blocks = acp_prompt_blocks(&message, true);
        assert_eq!(blocks.len(), 3);
        assert_eq!(
            blocks[1],
            serde_json::json!({ "type": "text", "text": "what is this?" })
        );
        assert_eq!(
            blocks[2],
            serde_json::json!({ "type": "image", "mimeType": "image/png", "data": "AAA=" })
        );
    }

    #[test]
    fn a_session_antigravity_cannot_restore_still_gets_the_thread_recap_so_context_is_not_lost() {
        let message = |text: &str| ApiMessage {
            role: "user".to_string(),
            content: ApiContent::Text(text.to_string()),
            reasoning: None,
            tool_call_id: None,
            name: None,
            tool_calls: None,
        };
        let latest = message("next step?");
        let prompt = acp_prompt_blocks(&latest, false);
        let fresh = acp_prompt_with_recap(
            &[message("<conversation_recap>earlier</conversation_recap>"), latest.clone()],
            prompt.clone(),
        );
        assert_eq!(fresh.len(), 2);
        assert!(fresh[0]["text"].as_str().unwrap().contains("earlier"));
        assert_eq!(fresh[1]["text"], "next step?");
        assert_eq!(acp_prompt_with_recap(&[latest], prompt.clone()), prompt);
    }
}
