use crate::agent::types::SubscriptionLimit;

static COST_BASELINE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(super) fn claude_context_tokens(event: &serde_json::Value) -> Option<u64> {
    if event
        .get("parent_tool_use_id")
        .is_some_and(|value| !value.is_null())
    {
        return None;
    }
    let usage = event.pointer("/message/usage")?;
    let field = |key: &str| usage.get(key).and_then(|value| value.as_u64()).unwrap_or(0);
    let total = field("input_tokens")
        + field("cache_read_input_tokens")
        + field("cache_creation_input_tokens")
        + field("output_tokens");
    (total > 0).then_some(total)
}

pub(super) fn claude_context_window(result: &serde_json::Value) -> Option<u64> {
    result
        .get("modelUsage")?
        .as_object()?
        .values()
        .filter_map(|usage| usage.get("contextWindow").and_then(|value| value.as_u64()))
        .max()
}

fn window_label(key: &str) -> String {
    match key {
        "five_hour" => "5-hour".to_string(),
        "seven_day" => "Weekly".to_string(),
        "seven_day_opus" => "Weekly (Opus)".to_string(),
        "seven_day_sonnet" => "Weekly (Sonnet)".to_string(),
        other => other.replace('_', " "),
    }
}

pub(super) fn claude_rate_limits(event: &serde_json::Value) -> Vec<SubscriptionLimit> {
    let Some(info) = event.get("rate_limit_info") else {
        return Vec::new();
    };
    let limit = |key: &str, window: &serde_json::Value| {
        let utilization = window.get("utilization").and_then(|value| value.as_f64())?;
        Some(SubscriptionLimit {
            label: window_label(key),
            used_percent: (utilization * 100.0).round().clamp(0.0, 100.0) as u32,
            resets_at_ms: window
                .get("resetsAt")
                .and_then(|value| value.as_u64())
                .map(|secs| secs * 1000),
        })
    };
    match info
        .get("unifiedWindows")
        .and_then(|value| value.as_object())
    {
        Some(windows) => windows
            .iter()
            .filter_map(|(key, window)| limit(key, window))
            .collect(),
        None => info
            .get("rateLimitType")
            .and_then(|value| value.as_str())
            .and_then(|key| limit(key, info))
            .into_iter()
            .collect(),
    }
}

pub(super) fn turn_cost(baseline: Option<f64>, cumulative: f64) -> Option<f64> {
    let cost = cumulative - baseline?;
    (cost >= 0.0).then_some(cost)
}

fn baseline_path() -> Option<std::path::PathBuf> {
    let dir = zorai_protocol::ensure_zorai_data_dir()
        .ok()?
        .join("claude-code");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("session-costs.json"))
}

pub(super) fn claude_turn_cost(session_id: &str, resumed: bool, cumulative: f64) -> Option<f64> {
    let _guard = COST_BASELINE_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let path = baseline_path()?;
    let mut baselines: std::collections::HashMap<String, f64> = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let baseline = if resumed {
        baselines.get(session_id).copied()
    } else {
        Some(0.0)
    };
    baselines.insert(session_id.to_string(), cumulative);
    if let Ok(bytes) = serde_json::to_vec(&baselines) {
        let _ = std::fs::write(&path, bytes);
    }
    turn_cost(baseline, cumulative)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_cost_is_cumulative_so_a_turn_pays_only_the_difference() {
        assert_eq!(turn_cost(Some(0.0), 0.25), Some(0.25));
        assert!((turn_cost(Some(681.16), 715.69).unwrap() - 34.53).abs() < 1e-9);
        assert_eq!(turn_cost(None, 715.69), None);
        assert_eq!(turn_cost(Some(5.0), 1.0), None);
    }

    #[test]
    fn context_is_the_last_main_agent_call_not_the_turn_total_or_a_subagent() {
        let call = serde_json::json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "usage": {
            "input_tokens": 2, "cache_read_input_tokens": 24467, "cache_creation_input_tokens": 15564, "output_tokens": 2 } } });
        assert_eq!(claude_context_tokens(&call), Some(40035));
        let subagent = serde_json::json!({ "type": "assistant", "parent_tool_use_id": "toolu_1", "message": { "usage": { "input_tokens": 9 } } });
        assert_eq!(claude_context_tokens(&subagent), None);
        let result = serde_json::json!({ "modelUsage": { "a": { "contextWindow": 200000 }, "b": { "contextWindow": 1000000 } } });
        assert_eq!(claude_context_window(&result), Some(1_000_000));
    }

    #[test]
    fn rate_limit_events_become_percent_windows_with_reset_times() {
        let event = serde_json::json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "allowed",
            "unifiedWindows": { "five_hour": { "utilization": 0.18, "resetsAt": 1795813800 },
                                "seven_day": { "utilization": 0.09, "resetsAt": 1796317200 } } } });
        let mut limits = claude_rate_limits(&event);
        limits.sort_by(|a, b| a.label.cmp(&b.label));
        assert_eq!(
            limits[0],
            SubscriptionLimit {
                label: "5-hour".into(),
                used_percent: 18,
                resets_at_ms: Some(1_795_813_800_000)
            }
        );
        assert_eq!(limits[1].label, "Weekly");
        assert_eq!(limits[1].used_percent, 9);
    }
}
