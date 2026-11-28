use super::*;
use std::sync::{LazyLock, Mutex as StdMutex};

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct ThreadContext {
    tokens: Option<u64>,
    window: Option<u64>,
}

static THREAD_CONTEXT: LazyLock<StdMutex<HashMap<String, ThreadContext>>> =
    LazyLock::new(|| StdMutex::new(HashMap::new()));
static PROVIDER_LIMITS: LazyLock<StdMutex<HashMap<String, Vec<SubscriptionLimit>>>> =
    LazyLock::new(|| StdMutex::new(HashMap::new()));

fn session_label(provider: &str) -> Option<&'static str> {
    match provider {
        zorai_shared::providers::PROVIDER_ID_CLAUDE_CODE_CLI => Some("Claude Code"),
        zorai_shared::providers::PROVIDER_ID_ANTIGRAVITY_CLI => Some("Antigravity"),
        _ if crate::agent::types::provider_uses_local_subscription_cli(provider) => Some("Cursor"),
        _ => None,
    }
}

fn subscription_label(provider: &str) -> Option<&'static str> {
    match provider {
        zorai_shared::providers::PROVIDER_ID_CLAUDE_CODE_CLI => Some("Claude"),
        zorai_shared::providers::PROVIDER_ID_OPENAI => Some("ChatGPT"),
        _ => None,
    }
}

pub(crate) fn record_upstream_status(
    thread_id: &str,
    provider: &str,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    limits: Vec<SubscriptionLimit>,
) {
    if context_tokens.is_some() || context_window.is_some() {
        let mut contexts = THREAD_CONTEXT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let entry = contexts.entry(thread_id.to_string()).or_default();
        entry.tokens = context_tokens.or(entry.tokens);
        entry.window = context_window.or(entry.window);
    }
    if !limits.is_empty() {
        PROVIDER_LIMITS
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(provider.to_string(), limits);
    }
}

pub(crate) fn forget_upstream_context(thread_id: &str) {
    THREAD_CONTEXT
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(thread_id);
}

pub(crate) fn apply_upstream_status(
    breakdown: &mut ContextBreakdown,
    thread_id: &str,
    provider: &str,
) {
    if let Some(label) = session_label(provider) {
        let context = THREAD_CONTEXT
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(thread_id)
            .copied()
            .unwrap_or_default();
        breakdown.upstream_source = Some(label.to_string());
        breakdown.upstream_context_tokens = context.tokens;
        if let Some(window) = context.window.filter(|window| *window > 0) {
            breakdown.context_window_tokens = window;
        }
        breakdown.compaction_threshold_tokens = breakdown.context_window_tokens;
    }
    let limits = PROVIDER_LIMITS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(provider)
        .cloned()
        .unwrap_or_default();
    if !limits.is_empty() {
        breakdown.subscription_source = subscription_label(provider).map(str::to_string);
        breakdown.subscription_limits = limits;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_threads_report_the_cli_session_context_and_the_subscription_windows() {
        let thread = "thread_upstream_status_test";
        let provider = zorai_shared::providers::PROVIDER_ID_CLAUDE_CODE_CLI;
        let mut breakdown = ContextBreakdown {
            context_window_tokens: 200_000,
            compaction_threshold_tokens: 150_000,
            messages_tokens: 4_100_000,
            ..ContextBreakdown::default()
        };
        apply_upstream_status(&mut breakdown, thread, provider);
        assert_eq!(breakdown.upstream_source.as_deref(), Some("Claude Code"));
        assert_eq!(breakdown.upstream_context_tokens, None);

        let limit = SubscriptionLimit {
            label: "5-hour".into(),
            used_percent: 18,
            resets_at_ms: None,
        };
        record_upstream_status(
            thread,
            provider,
            Some(40_035),
            Some(1_000_000),
            vec![limit.clone()],
        );
        record_upstream_status(thread, provider, Some(52_000), None, Vec::new());
        apply_upstream_status(&mut breakdown, thread, provider);
        assert_eq!(breakdown.upstream_context_tokens, Some(52_000));
        assert_eq!(breakdown.context_window_tokens, 1_000_000);
        assert_eq!(breakdown.compaction_threshold_tokens, 1_000_000);
        assert_eq!(breakdown.subscription_source.as_deref(), Some("Claude"));
        assert_eq!(breakdown.subscription_limits, vec![limit]);
        forget_upstream_context(thread);
    }

    #[test]
    fn api_key_threads_keep_the_zorai_estimate() {
        let mut breakdown = ContextBreakdown {
            context_window_tokens: 200_000,
            ..ContextBreakdown::default()
        };
        apply_upstream_status(&mut breakdown, "thread_plain", "anthropic");
        assert_eq!(breakdown.upstream_source, None);
        assert_eq!(breakdown.context_window_tokens, 200_000);
        assert!(breakdown.subscription_limits.is_empty());
    }
}
