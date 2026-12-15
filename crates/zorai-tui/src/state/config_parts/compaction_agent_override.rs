pub const COMPACTION_AGENT_STRATEGY_OPTIONS: &[&str] =
    &["", "heuristic", "weles", "custom_model", "thread_model"];
pub const COMPACTION_AGENT_EFFORT_OPTIONS: &[&str] =
    &["", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CompactionAgentOverride {
    pub strategy: String,
    pub provider: String,
    pub model: String,
    pub reasoning_effort: String,
}

impl CompactionAgentOverride {
    pub fn from_json(value: &serde_json::Value) -> Self {
        let text = |key: &str| {
            value
                .get(key)
                .and_then(|value| value.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_string()
        };
        Self {
            strategy: text("strategy"),
            provider: text("provider"),
            model: text("model"),
            reasoning_effort: text("reasoning_effort"),
        }
    }

    pub fn to_json(&self) -> serde_json::Value {
        let mut object = serde_json::Map::new();
        for (key, value) in [
            ("strategy", &self.strategy),
            ("provider", &self.provider),
            ("model", &self.model),
            ("reasoning_effort", &self.reasoning_effort),
        ] {
            if !value.trim().is_empty() {
                object.insert(
                    key.to_string(),
                    serde_json::Value::String(value.trim().to_string()),
                );
            }
        }
        if object.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::Value::Object(object)
        }
    }

    pub fn is_empty(&self) -> bool {
        self.to_json().is_null()
    }

    pub fn uses_model(&self, system_strategy: &str) -> bool {
        let strategy = if self.strategy.is_empty() {
            system_strategy
        } else {
            self.strategy.as_str()
        };
        matches!(strategy, "weles" | "custom_model")
    }
}

pub fn next_option(options: &[&str], current: &str) -> String {
    let index = options
        .iter()
        .position(|option| *option == current)
        .unwrap_or(0);
    options[(index + 1) % options.len()].to_string()
}
