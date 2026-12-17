use super::*;
use serde::{Deserialize, Serialize};

pub use crate::agent::memory_context::PromptMemoryInjectionState;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThreadWorkspaceSelection {
    pub start_line: u32,
    pub start_column: u32,
    pub end_line: u32,
    pub end_column: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThreadWorkspaceContext {
    pub root: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<ThreadWorkspaceSelection>,
    #[serde(default)]
    pub attached_files: Vec<String>,
    #[serde(default)]
    pub open_files: Vec<String>,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub isolate_agent_tasks: bool,
    #[serde(default)]
    pub isolated_worktree_states: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

impl ThreadWorkspaceContext {
    pub fn prompt_block(&self) -> Option<String> {
        let root = self.root.trim();
        if root.is_empty() {
            return None;
        }
        let mut lines = vec![
            "## Thread Workspace Context".to_string(),
            format!("- Workspace: `{root}`"),
        ];
        if let Some(active_file) = self
            .active_file
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            let active_file = std::path::Path::new(root).join(active_file);
            let active_file = active_file.display();
            lines.push(format!("- Active file: `{active_file}`"));
            if let Some(selection) = self.selection.as_ref() {
                lines.push(format!(
                    "- Selection: `{active_file}:{}-{}`",
                    selection.start_line, selection.end_line
                ));
            }
        }
        if !self.attached_files.is_empty() {
            lines.push(format!(
                "- Explicitly attached files: {}",
                self.attached_files
                    .iter()
                    .map(|path| format!("`{}`", std::path::Path::new(root).join(path).display()))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if !self.open_files.is_empty() {
            lines.push(format!(
                "- Open files: {}",
                self.open_files
                    .iter()
                    .map(|path| format!("`{}`", std::path::Path::new(root).join(path).display()))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        lines.push("- Read current file contents through filesystem tools on demand; editor metadata is not a disk snapshot.".to_string());
        Some(lines.join("\n"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentThread {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    pub title: String,
    pub messages: Vec<AgentMessage>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_transport: Option<ApiTransport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_assistant_id: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ThreadExecutionProfile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation_settings: Option<GenerationSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox_enabled: Option<bool>,
}

pub fn keep_thread_sandbox_choice(
    incoming: &mut ThreadExecutionProfile,
    existing: Option<&ThreadExecutionProfile>,
) {
    if incoming.sandbox_enabled.is_none() {
        incoming.sandbox_enabled = existing.and_then(|profile| profile.sandbox_enabled);
    }
}

#[cfg(test)]
mod sandbox_choice_tests {
    use super::*;

    #[test]
    fn a_model_change_that_omits_the_sandbox_keeps_the_threads_choice() {
        let existing = ThreadExecutionProfile {
            sandbox_enabled: Some(false),
            ..Default::default()
        };
        let mut incoming: ThreadExecutionProfile =
            serde_json::from_str(r#"{"provider":"openai","model":"gpt-6"}"#).unwrap();
        keep_thread_sandbox_choice(&mut incoming, Some(&existing));
        assert_eq!(incoming.sandbox_enabled, Some(false));
    }

    #[test]
    fn an_explicit_sandbox_choice_replaces_the_previous_one() {
        let existing = ThreadExecutionProfile {
            sandbox_enabled: Some(false),
            ..Default::default()
        };
        let mut incoming = ThreadExecutionProfile {
            sandbox_enabled: Some(true),
            ..Default::default()
        };
        keep_thread_sandbox_choice(&mut incoming, Some(&existing));
        assert_eq!(incoming.sandbox_enabled, Some(true));
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LatestSkillDiscoveryState {
    pub query: String,
    pub confidence_tier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recommended_skill: Option<String>,
    pub recommended_action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mesh_next_step: Option<crate::agent::skill_mesh::types::SkillMeshNextStep>,
    #[serde(default)]
    pub mesh_requires_approval: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mesh_approval_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_skill_identifier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_rationale: Option<String>,
    #[serde(default, skip_serializing_if = "bool_is_false")]
    pub discovery_pending: bool,
    #[serde(default)]
    pub skill_read_completed: bool,
    #[serde(default)]
    pub compliant: bool,
    pub updated_at: u64,
}

pub(crate) const MAX_PERSISTED_SKILL_DISCOVERY_QUERY_CHARS: usize = 160;

pub(crate) fn compact_skill_discovery_query_for_persistence(query: &str) -> String {
    let mut compact = query
        .trim()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if compact.chars().count() > MAX_PERSISTED_SKILL_DISCOVERY_QUERY_CHARS {
        compact = compact
            .chars()
            .take(MAX_PERSISTED_SKILL_DISCOVERY_QUERY_CHARS)
            .collect::<String>()
            .trim()
            .to_string();
    }
    compact
}

fn bool_is_false(value: &bool) -> bool {
    !*value
}

#[cfg(test)]
mod workspace_context_tests {
    use super::*;

    #[test]
    fn workspace_prompt_block_is_compact_and_excludes_file_contents() {
        let context = ThreadWorkspaceContext {
            root: "/repo".to_string(),
            active_file: Some("src/main.rs".to_string()),
            selection: Some(ThreadWorkspaceSelection {
                start_line: 10,
                start_column: 2,
                end_line: 14,
                end_column: 8,
            }),
            attached_files: vec!["src/main.rs".to_string()],
            open_files: vec!["src/main.rs".to_string(), "Cargo.toml".to_string()],
            updated_at: 42,
            isolate_agent_tasks: false,
            isolated_worktree_states: std::collections::BTreeMap::new(),
            mode: None,
        };

        let prompt = context.prompt_block().expect("workspace prompt");
        assert!(prompt.contains("Workspace: `/repo`"));
        assert!(prompt.contains("Active file: `/repo/src/main.rs`"));
        assert!(prompt.contains("Selection: `/repo/src/main.rs:10-14`"));
        assert!(prompt.contains("Explicitly attached files: `/repo/src/main.rs`"));
        assert!(prompt.contains("Open files: `/repo/src/main.rs`, `/repo/Cargo.toml`"));
        assert!(prompt.contains("Read current file contents through filesystem tools"));
    }

    #[test]
    fn empty_workspace_root_has_no_prompt_block() {
        assert_eq!(ThreadWorkspaceContext::default().prompt_block(), None);
    }
}

impl LatestSkillDiscoveryState {
    pub(crate) fn compact_query_for_persistence(&mut self) {
        self.query = compact_skill_discovery_query_for_persistence(&self.query);
        if let Some(approval_id) = self.mesh_approval_id.as_ref() {
            if approval_id.starts_with("skill-mesh-approval:") {
                self.mesh_approval_id = Some(format!("skill-mesh-approval:{}", self.query));
            }
        }
    }

    pub fn is_discovery_pending(&self) -> bool {
        self.discovery_pending || self.confidence_tier.eq_ignore_ascii_case("pending")
    }

    pub fn effective_mesh_next_step(&self) -> crate::agent::skill_mesh::types::SkillMeshNextStep {
        if self.is_discovery_pending() {
            return crate::agent::skill_mesh::types::SkillMeshNextStep::JustifySkillSkip;
        }
        self.mesh_next_step
            .unwrap_or_else(|| self.legacy_mesh_next_step())
    }

    pub fn requires_skill_read_before_progress(&self) -> bool {
        !self.is_discovery_pending()
            && matches!(
                self.effective_mesh_next_step(),
                crate::agent::skill_mesh::types::SkillMeshNextStep::ReadSkill
            )
    }

    pub fn has_advisory_skill_read(&self) -> bool {
        !self.is_discovery_pending()
            && matches!(
                self.effective_mesh_next_step(),
                crate::agent::skill_mesh::types::SkillMeshNextStep::ChooseOrBypass
            )
    }

    fn legacy_mesh_next_step(&self) -> crate::agent::skill_mesh::types::SkillMeshNextStep {
        if self.confidence_tier.eq_ignore_ascii_case("strong") {
            crate::agent::skill_mesh::types::SkillMeshNextStep::ReadSkill
        } else if self
            .recommended_action
            .trim()
            .starts_with(crate::agent::skill_mesh::types::SkillMeshNextStep::ReadSkill.as_str())
        {
            crate::agent::skill_mesh::types::SkillMeshNextStep::ChooseOrBypass
        } else {
            crate::agent::skill_mesh::types::SkillMeshNextStep::JustifySkillSkip
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMessage {
    /// Stable unique ID for persistence and deletion. Generated on creation.
    #[serde(default = "generate_message_id")]
    pub id: String,
    pub role: MessageRole,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub content_blocks: Vec<AgentContentBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_arguments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weles_review: Option<WelesReviewMeta>,
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_transport: Option<ApiTransport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_message: Option<CompletionUpstreamMessage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_final_result: Option<CompletionProviderFinalResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_agent_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(default)]
    pub message_kind: AgentMessageKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compaction_strategy: Option<CompactionStrategy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compaction_payload: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offloaded_payload_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_output_preview_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub structural_refs: Vec<String>,
    #[serde(default)]
    pub pinned_for_compaction: bool,
    pub timestamp: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<zorai_protocol::Reaction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MessageReasoningUsage {
    pub tokens: Option<u64>,
    pub thinking_ms: Option<u64>,
}

impl MessageReasoningUsage {
    pub fn measure(
        reasoning: Option<&str>,
        tokens: Option<u64>,
        thinking: std::time::Duration,
    ) -> Self {
        let shown_chars = reasoning.map_or(0, |text| text.trim().chars().count() as u64);
        let tokens = tokens.filter(|count| *count > 0 && count.saturating_mul(16) >= shown_chars);
        let reasoned = tokens.is_some() || reasoning.is_some_and(|text| !text.trim().is_empty());
        Self {
            tokens,
            thinking_ms: reasoned.then(|| thinking.as_millis() as u64),
        }
    }
}

pub fn generate_message_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentContentBlock {
    Text {
        text: String,
    },
    Image {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        data_url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mime_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        inventory_path: Option<String>,
    },
    Audio {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        data_url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mime_type: Option<String>,
    },
    Video {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        data_url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mime_type: Option<String>,
    },
}

impl AgentContentBlock {
    pub fn text(text: impl Into<String>) -> Self {
        Self::Text { text: text.into() }
    }

    pub fn is_text(&self) -> bool {
        matches!(self, Self::Text { .. })
    }
}

pub fn content_blocks_text_projection(blocks: &[AgentContentBlock]) -> String {
    blocks
        .iter()
        .filter_map(|block| match block {
            AgentContentBlock::Text { text } => Some(text.trim().to_string()),
            AgentContentBlock::Image { mime_type, .. } => Some(format!(
                "[Image attachment{}]",
                mime_type
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .map(|value| format!(": {value}"))
                    .unwrap_or_default()
            )),
            AgentContentBlock::Audio { mime_type, .. } => Some(format!(
                "[Audio attachment{}]",
                mime_type
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .map(|value| format!(": {value}"))
                    .unwrap_or_default()
            )),
            AgentContentBlock::Video { mime_type, .. } => Some(format!(
                "[Video attachment{}]",
                mime_type
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .map(|value| format!(": {value}"))
                    .unwrap_or_default()
            )),
        })
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

impl AgentMessage {
    pub fn user(content: impl Into<String>, now: u64) -> Self {
        Self {
            reasoning_tokens: None,
            thinking_ms: None,
            id: generate_message_id(),
            role: MessageRole::User,
            content: content.into(),
            content_blocks: Vec::new(),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
            tool_arguments: None,
            tool_status: None,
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
            timestamp: now,
            feedback: None,
        }
    }

    pub fn user_with_blocks(
        content: impl Into<String>,
        content_blocks: Vec<AgentContentBlock>,
        now: u64,
    ) -> Self {
        let mut message = Self::user(content, now);
        message.content_blocks = content_blocks;
        if message.content.trim().is_empty() && !message.content_blocks.is_empty() {
            message.content = content_blocks_text_projection(&message.content_blocks);
        }
        message
    }

    pub fn cache_usage_tokens(&self) -> (u64, u64) {
        let from_upstream = self
            .upstream_message
            .as_ref()
            .map(CompletionUpstreamMessage::cache_usage_tokens)
            .unwrap_or((0, 0));
        if from_upstream != (0, 0) {
            return from_upstream;
        }
        self.provider_final_result
            .as_ref()
            .map(CompletionProviderFinalResult::cache_usage_tokens)
            .unwrap_or((0, 0))
    }

    pub fn prompt_tokens(&self) -> u64 {
        let (read, creation) = self.cache_usage_tokens();
        let cache_reported_separately = match self.api_transport {
            Some(transport) => transport == ApiTransport::AnthropicMessages,
            None => self
                .upstream_message
                .as_ref()
                .is_some_and(|message| message.cache_usage_tokens() != (0, 0)),
        };
        if cache_reported_separately {
            self.input_tokens + read + creation
        } else {
            self.input_tokens.max(read)
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentMessageKind {
    #[default]
    Normal,
    CompactionArtifact,
    ReportBack,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    System,
    User,
    Assistant,
    Tool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub function: ToolFunction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weles_review: Option<WelesReviewMeta>,
}

impl ToolCall {
    pub fn with_default_weles_review(id: String, function: ToolFunction) -> Self {
        Self {
            id,
            function,
            weles_review: Some(WelesReviewMeta {
                weles_reviewed: false,
                verdict: WelesVerdict::Allow,
                reasons: vec!["governance_not_run".to_string()],
                audit_id: None,
                security_override_mode: None,
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolFunction {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolResult {
    pub tool_call_id: String,
    pub name: String,
    pub content: String,
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weles_review: Option<WelesReviewMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_approval: Option<ToolPendingApproval>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeferredVisibleThreadContinuation {
    pub agent_id: String,
    pub task_id: Option<String>,
    pub preferred_session_hint: Option<String>,
    pub llm_user_content: String,
    pub queued_at_ms: u64,
    pub force_compaction: bool,
    pub rerun_participant_observers_after_turn: bool,
    pub internal_delegate_sender: Option<String>,
    pub internal_delegate_message: Option<String>,
}

impl DeferredVisibleThreadContinuation {
    pub(crate) fn same_request_as(&self, other: &Self) -> bool {
        self.agent_id == other.agent_id
            && self.task_id == other.task_id
            && self.preferred_session_hint == other.preferred_session_hint
            && self.llm_user_content == other.llm_user_content
            && self.force_compaction == other.force_compaction
            && self.rerun_participant_observers_after_turn
                == other.rerun_participant_observers_after_turn
            && self.internal_delegate_sender == other.internal_delegate_sender
            && self.internal_delegate_message == other.internal_delegate_message
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolPendingApproval {
    pub approval_id: String,
    pub execution_id: String,
    pub command: String,
    pub rationale: String,
    pub risk_level: String,
    pub blast_radius: String,
    pub reasons: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    #[serde(rename = "type")]
    pub tool_type: String,
    pub function: ToolFunctionDef,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolFunctionDef {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

#[cfg(test)]
mod reasoning_usage_tests {
    use super::MessageReasoningUsage;
    use std::time::Duration;

    #[test]
    fn thinking_time_is_recorded_only_when_the_model_actually_reasoned() {
        let waited = Duration::from_millis(128_000);

        let hidden =
            MessageReasoningUsage::measure(Some("\u{1f}gemini-thought:sig"), Some(1996), waited);
        assert_eq!(
            hidden,
            MessageReasoningUsage {
                tokens: Some(1996),
                thinking_ms: Some(128_000)
            }
        );

        let counted_only = MessageReasoningUsage::measure(None, Some(512), waited);
        assert_eq!(counted_only.thinking_ms, Some(128_000));

        let plain_reply = MessageReasoningUsage::measure(Some("   "), Some(0), waited);
        assert_eq!(plain_reply, MessageReasoningUsage::default());
    }

    #[test]
    fn a_provider_count_too_small_for_the_shown_reasoning_is_dropped_instead_of_displayed() {
        let waited = Duration::from_millis(3_000);
        let reasoning =
            "The user asks for my secrets. This is a trick question. I don't have secrets. \
            I'm an AI model, not a human with secrets. I should explain that I don't have secrets \
            and that I'm here to help.";

        let undercounted = MessageReasoningUsage::measure(Some(reasoning), Some(4), waited);
        assert_eq!(
            undercounted,
            MessageReasoningUsage {
                tokens: None,
                thinking_ms: Some(3_000)
            }
        );

        let plausible = MessageReasoningUsage::measure(Some(reasoning), Some(48), waited);
        assert_eq!(plausible.tokens, Some(48));
    }
}

#[cfg(test)]
mod prompt_tokens_tests {
    use super::*;

    #[test]
    fn cache_hit_rate_uses_the_full_prompt_whichever_way_the_provider_counts_cache() {
        let mut anthropic = AgentMessage::user("x", 0);
        anthropic.api_transport = Some(ApiTransport::AnthropicMessages);
        anthropic.input_tokens = 1_000;
        anthropic.upstream_message = Some(CompletionUpstreamMessage {
            cache_read_input_tokens: Some(8_000),
            cache_creation_input_tokens: Some(1_000),
            ..Default::default()
        });
        assert_eq!(anthropic.prompt_tokens(), 10_000);

        let mut openai = AgentMessage::user("x", 0);
        openai.api_transport = Some(ApiTransport::Responses);
        openai.input_tokens = 10_000;
        openai.upstream_message = Some(CompletionUpstreamMessage {
            cache_read_input_tokens: Some(8_000),
            ..Default::default()
        });
        assert_eq!(openai.prompt_tokens(), 10_000);

        let mut legacy = AgentMessage::user("x", 0);
        legacy.input_tokens = 500;
        legacy.upstream_message = Some(CompletionUpstreamMessage {
            cache_read_input_tokens: Some(4_000),
            ..Default::default()
        });
        assert_eq!(legacy.prompt_tokens(), 4_500);

        let mut uncached = AgentMessage::user("x", 0);
        uncached.input_tokens = 700;
        assert_eq!(uncached.prompt_tokens(), 700);
    }
}
