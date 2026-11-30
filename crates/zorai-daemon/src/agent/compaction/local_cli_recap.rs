use super::*;

const RECAP_MAX_CHARS: usize = 60_000;
const TURN_MAX_CHARS: usize = 4_000;

fn clipped(text: &str) -> String {
    let text = text.trim();
    if text.chars().count() <= TURN_MAX_CHARS {
        return text.to_string();
    }
    let head: String = text.chars().take(TURN_MAX_CHARS).collect();
    format!("{head} …")
}

fn recap_line(message: &AgentMessage) -> Option<String> {
    if message.content.trim().is_empty() {
        return None;
    }
    let speaker = match message.role {
        MessageRole::User => "User",
        MessageRole::Assistant => "Assistant",
        _ => return None,
    };
    Some(format!("{speaker}: {}", clipped(&message.content)))
}

pub(crate) fn local_cli_recap(messages: &[AgentMessage]) -> Option<String> {
    let latest_user = messages
        .iter()
        .rposition(|message| message.role == MessageRole::User)?;
    let earlier: Vec<String> = messages[..latest_user]
        .iter()
        .filter_map(recap_line)
        .collect();
    if earlier.is_empty() {
        return None;
    }
    let mut kept: Vec<&String> = Vec::new();
    let mut used = earlier[0].len();
    for line in earlier[1..].iter().rev() {
        if used + line.len() > RECAP_MAX_CHARS {
            break;
        }
        used += line.len();
        kept.push(line);
    }
    kept.reverse();
    let omitted = earlier.len() - 1 - kept.len();
    let mut parts = vec![earlier[0].clone()];
    if omitted > 0 {
        parts.push(format!("[{omitted} earlier messages omitted]"));
    }
    parts.extend(kept.into_iter().cloned());
    Some(format!(
        "<conversation_recap>\nThis conversation started in an earlier session you cannot see. Compact recap, oldest first:\n\n{}\n</conversation_recap>\n\nContinue from there. New message:\n\n",
        parts.join("\n\n")
    ))
}

pub(crate) fn local_cli_request_messages(
    messages: &[AgentMessage],
    user_message: AgentMessage,
    resuming: bool,
) -> Vec<ApiMessage> {
    let mut api = messages_to_api_format(&[user_message]);
    if resuming {
        if let Some(recap) = local_cli_recap(messages) {
            api.insert(
                0,
                ApiMessage {
                    role: "user".to_string(),
                    content: ApiContent::Text(recap),
                    reasoning: None,
                    tool_call_id: None,
                    name: None,
                    tool_calls: None,
                },
            );
        }
        return api;
    }
    let Some(recap) = local_cli_recap(messages) else {
        return api;
    };
    if let Some(message) = api.last_mut() {
        message.content =
            match std::mem::replace(&mut message.content, ApiContent::Text(String::new())) {
                ApiContent::Text(text) => ApiContent::Text(format!("{recap}{text}")),
                ApiContent::Blocks(mut blocks) => {
                    blocks.insert(0, serde_json::json!({ "type": "text", "text": recap }));
                    ApiContent::Blocks(blocks)
                }
            };
    }
    api
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(role: MessageRole, content: &str) -> AgentMessage {
        AgentMessage {
            role,
            content: content.to_string(),
            ..AgentMessage::user(String::new(), 0)
        }
    }

    fn text(api: &[ApiMessage]) -> String {
        match &api.last().expect("message").content {
            ApiContent::Text(text) => text.clone(),
            ApiContent::Blocks(blocks) => {
                blocks[0]["text"].as_str().unwrap_or_default().to_string()
            }
        }
    }

    #[test]
    fn a_fresh_cli_session_gets_the_earlier_turns_so_imported_history_is_not_lost() {
        let thread = vec![
            message(MessageRole::User, "Review the GRPO env"),
            message(MessageRole::Assistant, "Verdict: do not launch yet"),
            message(MessageRole::Tool, "huge tool output"),
            message(MessageRole::User, "What about the 150M model?"),
        ];
        let sent = text(&local_cli_request_messages(
            &thread,
            thread[3].clone(),
            false,
        ));
        assert!(sent.starts_with("<conversation_recap>"));
        assert!(sent.contains("User: Review the GRPO env"));
        assert!(sent.contains("Assistant: Verdict: do not launch yet"));
        assert!(!sent.contains("huge tool output"));
        assert!(!sent.contains("User: What about the 150M model?"));
        assert!(sent.ends_with("What about the 150M model?"));
    }

    #[test]
    fn resumed_sessions_and_first_messages_are_sent_unchanged() {
        let thread = vec![
            message(MessageRole::User, "first"),
            message(MessageRole::Assistant, "reply"),
            message(MessageRole::User, "second"),
        ];
        assert_eq!(
            text(&local_cli_request_messages(
                &thread,
                thread[2].clone(),
                true
            )),
            "second"
        );
        let resumed = local_cli_request_messages(&thread, thread[2].clone(), true);
        assert_eq!(resumed.len(), 2);
        assert!(
            matches!(&resumed[0].content, ApiContent::Text(recap) if recap.contains("User: first"))
        );
        let single = vec![message(MessageRole::User, "hello")];
        assert_eq!(
            text(&local_cli_request_messages(
                &single,
                single[0].clone(),
                false
            )),
            "hello"
        );
    }

    #[test]
    fn long_histories_keep_the_original_task_and_the_most_recent_turns() {
        let mut thread = vec![message(MessageRole::User, "the original task")];
        for index in 0..60 {
            thread.push(message(
                MessageRole::Assistant,
                &format!("turn {index} {}", "x".repeat(3_000)),
            ));
        }
        thread.push(message(MessageRole::User, "next"));
        let recap = local_cli_recap(&thread).expect("recap");
        assert!(recap.contains("User: the original task"));
        assert!(recap.contains("turn 59"));
        assert!(!recap.contains("turn 0 "));
        assert!(recap.contains("earlier messages omitted"));
        assert!(recap.len() < RECAP_MAX_CHARS + 1_000);
    }
}
