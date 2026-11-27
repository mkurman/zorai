use super::antigravity_acp::{acp_working_dir, spawn_acp_client, AGY_BINARY};
use super::*;

pub(crate) type AntigravityReplay = (String, Vec<serde_json::Value>);

pub(crate) async fn antigravity_sessions(
    load_ids: &[String],
) -> Result<(Vec<serde_json::Value>, Vec<AntigravityReplay>)> {
    let binary = which::which(AGY_BINARY)
        .map_err(|_| anyhow::anyhow!("Antigravity CLI (`agy`) was not found on PATH."))?;
    let (tx, _rx) = mpsc::channel(1);
    let (mut child, mut connection) = spawn_acp_client(&binary, &tx)?;
    let fallback_cwd = acp_working_dir(None)
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| ".".to_string());
    let work = async {
        let mut ignored = String::new();
        connection.initialize().await?;
        let mut sessions = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..50 {
            let params = match cursor.as_deref() {
                Some(cursor) => serde_json::json!({ "cursor": cursor }),
                None => serde_json::json!({}),
            };
            let page = connection
                .request("session/list", params, false, &mut ignored)
                .await?;
            if let Some(items) = page.get("sessions").and_then(|value| value.as_array()) {
                sessions.extend(items.iter().cloned());
            }
            cursor = page
                .get("nextCursor")
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty())
                .map(ToOwned::to_owned);
            if cursor.is_none() {
                break;
            }
        }
        let mut replays = Vec::new();
        for session_id in load_ids {
            let cwd = sessions
                .iter()
                .find(|session| {
                    session.get("sessionId").and_then(|value| value.as_str()) == Some(session_id)
                })
                .and_then(|session| session.get("cwd").and_then(|value| value.as_str()))
                .filter(|cwd| std::path::Path::new(cwd).is_dir())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| fallback_cwd.clone());
            connection.recorded = Some(Vec::new());
            let loaded = connection
                .request(
                    "session/load",
                    serde_json::json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": [] }),
                    false,
                    &mut ignored,
                )
                .await;
            let updates = connection.recorded.take().unwrap_or_default();
            match loaded {
                Ok(_) => replays.push((session_id.clone(), updates)),
                Err(error) => {
                    tracing::warn!(%session_id, %error, "Antigravity could not replay the session")
                }
            }
        }
        Ok::<_, anyhow::Error>((sessions, replays))
    };
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(240), work).await;
    let _ = child.kill().await;
    match outcome {
        Ok(result) => result,
        Err(_) => {
            anyhow::bail!("Antigravity CLI did not finish reading sessions within 240 seconds.")
        }
    }
}

pub(crate) struct AntigravityCompactOutcome {
    pub input_tokens: u64,
    pub output_tokens: u64,
}

pub(crate) async fn compact_antigravity_session(
    session_id: &str,
    working_dir: Option<&str>,
) -> Result<AntigravityCompactOutcome> {
    let binary = which::which(AGY_BINARY)
        .map_err(|_| anyhow::anyhow!("Antigravity CLI (`agy`) was not found on PATH."))?;
    let (tx, _rx) = mpsc::channel(1);
    let (mut child, mut connection) = spawn_acp_client(&binary, &tx)?;
    let cwd = acp_working_dir(working_dir)
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| ".".to_string());
    let work = async {
        let mut ignored = String::new();
        connection.initialize().await?;
        connection
            .request(
                "session/load",
                serde_json::json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": [] }),
                false,
                &mut ignored,
            )
            .await?;
        connection
            .request(
                "session/prompt",
                serde_json::json!({ "sessionId": session_id, "prompt": [{ "type": "text", "text": "/compact" }] }),
                false,
                &mut ignored,
            )
            .await
    };
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(300), work).await;
    let _ = child.kill().await;
    let result = match outcome {
        Ok(result) => result?,
        Err(_) => anyhow::bail!("Antigravity did not finish compacting within 300 seconds."),
    };
    let tokens = |key: &str| {
        result
            .pointer(&format!("/usage/{key}"))
            .and_then(|value| value.as_u64())
            .unwrap_or(0)
    };
    Ok(AntigravityCompactOutcome {
        input_tokens: tokens("inputTokens"),
        output_tokens: tokens("outputTokens"),
    })
}
