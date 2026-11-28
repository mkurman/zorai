use crate::agent::types::SubscriptionLimit;

fn window_label(minutes: Option<u64>, fallback: &str) -> String {
    match minutes {
        Some(300) => "5-hour".to_string(),
        Some(10080) => "Weekly".to_string(),
        Some(minutes) if minutes % 1440 == 0 => format!("{}-day", minutes / 1440),
        Some(minutes) if minutes % 60 == 0 => format!("{}-hour", minutes / 60),
        Some(minutes) => format!("{minutes}-minute"),
        None => fallback.to_string(),
    }
}

pub(super) fn codex_rate_limits(
    headers: &reqwest::header::HeaderMap,
    now_ms: u64,
) -> Vec<SubscriptionLimit> {
    let header = |name: String| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::trim)
            .map(ToOwned::to_owned)
    };
    [("primary", "Short window"), ("secondary", "Long window")]
        .into_iter()
        .filter_map(|(slot, fallback)| {
            let used = header(format!("x-codex-{slot}-used-percent"))?
                .parse::<f64>()
                .ok()?;
            let minutes = header(format!("x-codex-{slot}-window-minutes"))
                .and_then(|value| value.parse::<u64>().ok());
            let resets_at_ms = header(format!("x-codex-{slot}-reset-at"))
                .and_then(|value| value.parse::<u64>().ok())
                .map(|secs| secs * 1000)
                .or_else(|| {
                    header(format!("x-codex-{slot}-reset-after-seconds"))
                        .and_then(|value| value.parse::<u64>().ok())
                        .map(|secs| now_ms + secs * 1000)
                });
            Some(SubscriptionLimit {
                label: window_label(minutes, fallback),
                used_percent: used.round().clamp(0.0, 100.0) as u32,
                resets_at_ms,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chatgpt_subscription_headers_become_named_windows() {
        let mut headers = reqwest::header::HeaderMap::new();
        for (name, value) in [
            ("x-codex-primary-used-percent", "23.4"),
            ("x-codex-primary-window-minutes", "300"),
            ("x-codex-primary-reset-after-seconds", "60"),
            ("x-codex-secondary-used-percent", "7"),
            ("x-codex-secondary-window-minutes", "10080"),
            ("x-codex-secondary-reset-at", "1796317200"),
        ] {
            headers.insert(name, value.parse().unwrap());
        }
        let limits = codex_rate_limits(&headers, 1_000);
        assert_eq!(
            limits,
            vec![
                SubscriptionLimit {
                    label: "5-hour".into(),
                    used_percent: 23,
                    resets_at_ms: Some(61_000)
                },
                SubscriptionLimit {
                    label: "Weekly".into(),
                    used_percent: 7,
                    resets_at_ms: Some(1_796_317_200_000)
                },
            ]
        );
        assert!(codex_rate_limits(&reqwest::header::HeaderMap::new(), 0).is_empty());
    }
}
