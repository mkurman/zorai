use super::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApiType {
    #[serde(rename = "openai", alias = "open_ai")]
    OpenAI,
    Anthropic,
    Gemini,
}

impl ApiType {
    /// The client User-Agent string used by coding-plan providers.
    pub fn sdk_user_agent(self) -> &'static str {
        "zorai/1.0.0"
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ApiTransport {
    NativeAssistant,
    #[default]
    Responses,
    AnthropicMessages,
    ChatCompletions,
}

impl ApiTransport {
    /// The snake_case wire/storage string for this transport (matches serde).
    pub fn as_snake_str(self) -> &'static str {
        match self {
            Self::NativeAssistant => "native_assistant",
            Self::Responses => "responses",
            Self::AnthropicMessages => "anthropic_messages",
            Self::ChatCompletions => "chat_completions",
        }
    }

    /// Parse a snake_case transport string (DB/config), returning `None` if unknown.
    pub fn from_snake_str(value: &str) -> Option<Self> {
        match value.trim() {
            "native_assistant" => Some(Self::NativeAssistant),
            "responses" => Some(Self::Responses),
            "anthropic_messages" => Some(Self::AnthropicMessages),
            "chat_completions" => Some(Self::ChatCompletions),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AuthSource {
    #[default]
    ApiKey,
    ChatgptSubscription,
    GithubCopilot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeTransportKind {
    AlibabaAssistantApi,
    ClaudeCodeCli,
    CursorCli,
    AntigravityAcp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMethod {
    Bearer,
    #[serde(rename = "x-api-key", alias = "x_api_key")]
    XApiKey,
    #[serde(rename = "xi-api-key", alias = "xi_api_key")]
    XiApiKey,
    #[serde(rename = "x-goog-api-key", alias = "x_goog_api_key")]
    XGoogApiKey,
}

impl AuthMethod {
    /// Apply the appropriate auth header to a request builder.
    pub fn apply(self, req: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
        match self {
            Self::Bearer => req.header("Authorization", format!("Bearer {}", api_key)),
            Self::XApiKey => req.header("x-api-key", api_key),
            Self::XiApiKey => req.header("xi-api-key", api_key),
            Self::XGoogApiKey => req.header("x-goog-api-key", api_key),
        }
    }
}

/// Input modalities a model supports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Modality {
    Text,
    Image,
    Video,
    Audio,
    Embedding,
}

/// Shorthand constants for common modality sets.
pub const TEXT_ONLY: &[Modality] = &[Modality::Text];
pub const EMBEDDING_ONLY: &[Modality] = &[Modality::Embedding];
pub const TEXT_AUDIO: &[Modality] = &[Modality::Text, Modality::Audio];
pub const TEXT_IMAGE: &[Modality] = &[Modality::Text, Modality::Image];
pub const TEXT_IMAGE_AUDIO: &[Modality] = &[Modality::Text, Modality::Image, Modality::Audio];
pub const MULTIMODAL: &[Modality] = &[
    Modality::Text,
    Modality::Image,
    Modality::Video,
    Modality::Audio,
];

pub const LIQUID_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "lfm3-1.7b",
        name: "LFM3 1.7B",
        context_window: 262_144,
        modalities: TEXT_ONLY,
    },
    ModelDefinition {
        id: "lfm3-vl-2b",
        name: "LFM3 VL 2B",
        context_window: 32_768,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "lfm3-audio-2b",
        name: "LFM3 Audio 2B",
        context_window: 32_768,
        modalities: TEXT_AUDIO,
    },
    ModelDefinition {
        id: "lfm3-omni-2b",
        name: "LFM3 Omni 2B",
        context_window: 32_768,
        modalities: TEXT_IMAGE_AUDIO,
    },
];

pub const KOJO_MODELS: &[ModelDefinition] = &[ModelDefinition {
    id: "kojo",
    name: "Kojo",
    context_window: 1_000_000,
    modalities: TEXT_IMAGE,
}];

pub const MUSE_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "muse-spark-1.3",
        name: "Muse Spark 1.3",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "muse-wonder-1.0",
        name: "Muse Wonder 1.0",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "muse-spark-1.3-contributor",
        name: "Muse Spark 1.3 Contributor",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "muse-spark-1.2",
        name: "Muse Spark 1.2",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "muse-spark-1.2-contributor",
        name: "Muse Spark 1.2 Contributor",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "muse-spark-1.1",
        name: "Muse Spark 1.1",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
];

pub const XAI_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "grok-4.7",
        name: "Grok 4.7",
        context_window: 500_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.6",
        name: "Grok 4.6",
        context_window: 500_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.5",
        name: "Grok 4.5",
        context_window: 500_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.3",
        name: "Grok 4.3",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-build-0.1",
        name: "Grok Build 0.1",
        context_window: 256_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4",
        name: "Grok 4",
        context_window: 256_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-code-fast-1",
        name: "Grok Code Fast 1",
        context_window: 256_000,
        modalities: TEXT_ONLY,
    },
];

pub const CLAUDE_CODE_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "opus",
        name: "Claude Opus (CLI default)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "sonnet",
        name: "Claude Sonnet (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "haiku",
        name: "Claude Haiku (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "fable",
        name: "Fable (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-5-6",
        name: "Claude Opus 5.6 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-fable-5-2",
        name: "Claude Fable 5.2 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-fable-5-1",
        name: "Claude Fable 5.1 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5 (CLI)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
];

pub const ANTIGRAVITY_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "gemini-4-neon-high",
        name: "Gemini 4 Neon (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-neon-xhigh",
        name: "Gemini 4 Neon (XHigh)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-neon-medium",
        name: "Gemini 4 Neon (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-neon-low",
        name: "Gemini 4 Neon (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-carbon-high",
        name: "Gemini 4 Carbon (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-carbon-medium",
        name: "Gemini 4 Carbon (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-carbon-low",
        name: "Gemini 4 Carbon (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-argon-high",
        name: "Gemini 4 Argon (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-argon-medium",
        name: "Gemini 4 Argon (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-argon-low",
        name: "Gemini 4 Argon (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-hydrogen-xhigh",
        name: "Gemini 4 Hydrogen (XHigh)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-hydrogen-high",
        name: "Gemini 4 Hydrogen (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-hydrogen-medium",
        name: "Gemini 4 Hydrogen (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-4-hydrogen-low",
        name: "Gemini 4 Hydrogen (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-pro-orchestrator",
        name: "Orchestrator (Carbon)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-pro-orchestrator-argon",
        name: "Orchestrator (Argon)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.8-flash-high",
        name: "Gemini 3.8 Flash (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.8-flash-medium",
        name: "Gemini 3.8 Flash (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.8-flash-low",
        name: "Gemini 3.8 Flash (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-5-5-high",
        name: "Claude Opus 5.5 (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-5-5-medium",
        name: "Claude Opus 5.5 (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-5-5-low",
        name: "Claude Opus 5.5 (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-5-5-high",
        name: "Claude Sonnet 5.5 (High)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-5-5-medium",
        name: "Claude Sonnet 5.5 (Medium)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-5-5-low",
        name: "Claude Sonnet 5.5 (Low)",
        context_window: 1_000_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-oss-120b-medium",
        name: "GPT-OSS 120B (Medium)",
        context_window: 131_072,
        modalities: TEXT_IMAGE,
    },
];

pub const CURSOR_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "auto",
        name: "Auto",
        context_window: 200_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "composer-2.5",
        name: "Composer 2.5",
        context_window: 200_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.7",
        name: "Grok 4.7",
        context_window: 200_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.6",
        name: "Grok 4.6",
        context_window: 200_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-4.5",
        name: "Grok 4.5",
        context_window: 200_000,
        modalities: TEXT_IMAGE,
    },
];

pub const GEMINI_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "gemini-4-carbon",
        name: "Gemini 4 Carbon",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-4-argon",
        name: "Gemini 4 Argon",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3.6-flash",
        name: "Gemini 3.6 Flash",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3.5-flash-lite",
        name: "Gemini 3.5 Flash-Lite",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3.1-flash-lite",
        name: "Gemini 3.1 Flash-Lite",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-3-flash-preview",
        name: "Gemini 3 Flash",
        context_window: 1_048_576,
        modalities: MULTIMODAL,
    },
    ModelDefinition {
        id: "gemini-nano-banana-3",
        name: "Nano Banana 3",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-nano-banana-2.1",
        name: "Nano Banana 2.1",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.1-flash-image",
        name: "Nano Banana 2",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.1-flash-lite-image",
        name: "Nano Banana 2 Lite",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3-pro-image",
        name: "Nano Banana Pro",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-2.5-flash-image",
        name: "Nano Banana",
        context_window: 1_048_576,
        modalities: TEXT_IMAGE,
    },
];

pub const DEEPSEEK_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        context_window: 1_048_576,
        modalities: TEXT_ONLY,
    },
    ModelDefinition {
        id: "deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        context_window: 1_048_576,
        modalities: TEXT_ONLY,
    },
];

pub const GITHUB_COPILOT_MODELS: &[ModelDefinition] = &[
    ModelDefinition {
        id: "gpt-5.4",
        name: "GPT-5.4",
        context_window: 400_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.5",
        name: "GPT-5.5",
        context_window: 400_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-haiku-4.5",
        name: "Claude Haiku 4.5",
        context_window: 160_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-4.5",
        name: "Claude Opus 4.5",
        context_window: 160_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-4.6",
        name: "Claude Opus 4.6",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-4.6-fast",
        name: "Claude Opus 4.6 (fast mode) (Preview)",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-opus-4.7",
        name: "Claude Opus 4.7",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        context_window: 144_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        context_window: 160_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "claude-sonnet-4.6",
        name: "Claude Sonnet 4.6",
        context_window: 160_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        context_window: 173_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3-flash-preview",
        name: "Gemini 3 Flash (Preview)",
        context_window: 173_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro (Preview)",
        context_window: 173_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-4.1",
        name: "GPT-4.1",
        context_window: 128_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-4o",
        name: "GPT-4o",
        context_window: 128_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5-mini",
        name: "GPT-5 mini",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.1",
        name: "GPT-5.1",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.1-codex",
        name: "GPT-5.1-Codex",
        context_window: 256_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.1-codex-max",
        name: "GPT-5.1-Codex-Max",
        context_window: 256_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.1-codex-mini",
        name: "GPT-5.1-Codex-Mini (Preview)",
        context_window: 256_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.2",
        name: "GPT-5.2",
        context_window: 192_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.2-codex",
        name: "GPT-5.2-Codex",
        context_window: 400_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.3-codex",
        name: "GPT-5.3-Codex",
        context_window: 400_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "gpt-5.4-mini",
        name: "GPT-5.4 mini",
        context_window: 400_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "grok-code-fast-1",
        name: "Grok Code Fast 1",
        context_window: 173_000,
        modalities: TEXT_ONLY,
    },
    ModelDefinition {
        id: "raptor-mini",
        name: "Raptor mini (Preview)",
        context_window: 264_000,
        modalities: TEXT_IMAGE,
    },
    ModelDefinition {
        id: "goldeneye",
        name: "Goldeneye",
        context_window: 524_000,
        modalities: TEXT_IMAGE,
    },
];

const MODALITY_OVERRIDE_SETS: [&[Modality]; 8] = [
    TEXT_ONLY,
    TEXT_IMAGE,
    &[Modality::Text, Modality::Video],
    &[Modality::Text, Modality::Image, Modality::Video],
    TEXT_AUDIO,
    TEXT_IMAGE_AUDIO,
    &[Modality::Text, Modality::Video, Modality::Audio],
    MULTIMODAL,
];

fn model_modality_overrides(
) -> &'static std::sync::RwLock<std::collections::HashMap<String, &'static [Modality]>> {
    static OVERRIDES: std::sync::OnceLock<
        std::sync::RwLock<std::collections::HashMap<String, &'static [Modality]>>,
    > = std::sync::OnceLock::new();
    OVERRIDES.get_or_init(Default::default)
}

pub fn model_modality_key(provider_id: &str, model_id: &str) -> String {
    format!("{provider_id}::{model_id}")
}

pub fn modality_override_set(modalities: &[Modality]) -> &'static [Modality] {
    let index = usize::from(modalities.contains(&Modality::Image))
        | usize::from(modalities.contains(&Modality::Video)) << 1
        | usize::from(modalities.contains(&Modality::Audio)) << 2;
    MODALITY_OVERRIDE_SETS[index]
}

pub fn set_model_modality_overrides(overrides: &std::collections::BTreeMap<String, Vec<Modality>>) {
    let next = overrides
        .iter()
        .map(|(key, modalities)| (key.clone(), modality_override_set(modalities)))
        .collect();
    if let Ok(mut guard) = model_modality_overrides().write() {
        *guard = next;
    }
}

/// Look up the modalities for a model by provider and model ID.
/// User overrides win; otherwise TEXT_ONLY if the model is not in the known list.
pub fn model_modalities(provider_id: &str, model_id: &str) -> &'static [Modality] {
    if let Some(set) = model_modality_overrides().read().ok().and_then(|guard| {
        guard
            .get(&model_modality_key(provider_id, model_id))
            .copied()
    }) {
        return set;
    }
    get_provider_definition(provider_id)
        .and_then(|def| def.models.iter().find(|m| m.id == model_id))
        .map(|m| m.modalities)
        .unwrap_or(TEXT_ONLY)
}

/// Check if a model supports a specific modality.
pub fn model_supports(provider_id: &str, model_id: &str, modality: Modality) -> bool {
    model_modalities(provider_id, model_id).contains(&modality)
}

/// Return model names from the same provider that support the given modality.
pub fn models_supporting(provider_id: &str, modality: Modality) -> Vec<&'static str> {
    get_provider_definition(provider_id)
        .map(|def| {
            def.models
                .iter()
                .filter(|m| m.modalities.contains(&modality))
                .map(|m| m.id)
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelDefinition {
    pub id: &'static str,
    pub name: &'static str,
    pub context_window: u32,
    /// Input modalities this model accepts.
    pub modalities: &'static [Modality],
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderDefinition {
    pub id: &'static str,
    pub name: &'static str,
    pub default_base_url: &'static str,
    pub default_model: &'static str,
    pub api_type: ApiType,
    pub auth_method: AuthMethod,
    pub models: &'static [ModelDefinition],
    pub supports_model_fetch: bool,
    pub anthropic_base_url: Option<&'static str>,
    pub supported_transports: &'static [ApiTransport],
    pub default_transport: ApiTransport,
    pub native_transport_kind: Option<NativeTransportKind>,
    pub native_base_url: Option<&'static str>,
    pub supports_response_continuity: bool,
}
