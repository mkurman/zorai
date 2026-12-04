use super::*;
#[derive(Clone)]
pub(crate) struct AllocatedTerminalLane {
    pub(crate) source_session_id: SessionId,
    pub(crate) source_active_command: Option<String>,
    pub(crate) workspace_id: String,
    pub(crate) session_id: SessionId,
    pub(crate) pane_name: String,
}

pub(crate) async fn allocate_terminal_lane(
    args: &serde_json::Value,
    session_manager: &Arc<SessionManager>,
    preferred_session_id: Option<SessionId>,
    event_tx: &broadcast::Sender<AgentEvent>,
    default_pane_name: &str,
) -> Result<AllocatedTerminalLane> {
    let sessions = session_manager.list().await;
    if sessions.is_empty() {
        anyhow::bail!("No active terminal sessions are available to allocate another terminal");
    }

    let source_session =
        if let Some(session_ref) = args.get("session").and_then(|value| value.as_str()) {
            sessions
                .iter()
                .find(|session| {
                    session.id.to_string() == session_ref
                        || session.id.to_string().contains(session_ref)
                })
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("session not found: {session_ref}"))?
        } else {
            let resolved_id = preferred_session_id.unwrap_or(sessions[0].id);
            sessions
                .iter()
                .find(|session| session.id == resolved_id)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("session not found: {resolved_id}"))?
        };

    let workspace_id = source_session.workspace_id.clone().ok_or_else(|| {
        anyhow::anyhow!(
            "session {} is not attached to a workspace; cannot allocate another terminal lane",
            source_session.id
        )
    })?;
    let pane_name = args
        .get("pane_name")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| default_pane_name.to_string());
    let cwd = args
        .get("cwd")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| source_session.cwd.clone());

    let (new_session_id, _, source_active_command) = session_manager
        .clone_session(
            source_session.id,
            Some(workspace_id.clone()),
            None,
            None,
            false,
            cwd.clone(),
        )
        .await?;

    let _ = event_tx.send(AgentEvent::WorkspaceCommand {
        command: "attach_agent_terminal".to_string(),
        args: serde_json::json!({
            "workspace_id": workspace_id.clone(),
            "session_id": new_session_id.to_string(),
            "pane_name": pane_name.clone(),
            "cwd": cwd.clone(),
            "auto_owned": true,
        }),
    });

    Ok(AllocatedTerminalLane {
        source_session_id: source_session.id,
        source_active_command,
        workspace_id,
        session_id: new_session_id,
        pane_name,
    })
}

pub(crate) async fn execute_allocate_terminal(
    args: &serde_json::Value,
    agent: &AgentEngine,
    thread_id: &str,
    task_id: Option<&str>,
    session_manager: &Arc<SessionManager>,
    preferred_session_id: Option<SessionId>,
    event_tx: &broadcast::Sender<AgentEvent>,
) -> Result<String> {
    let default_pane_name =
        if let Some(session_ref) = args.get("session").and_then(|value| value.as_str()) {
            let sessions = session_manager.list().await;
            let workspace_id = sessions
                .iter()
                .find(|session| {
                    session.id.to_string() == session_ref
                        || session.id.to_string().contains(session_ref)
                })
                .and_then(|session| session.workspace_id.as_ref())
                .cloned();
            if let Some(workspace_id) = workspace_id {
                format!(
                    "Work {}",
                    session_manager.list_workspace(&workspace_id).await.len() + 1
                )
            } else {
                "Work".to_string()
            }
        } else {
            "Work".to_string()
        };
    let lane = allocate_terminal_lane(
        args,
        session_manager,
        preferred_session_id,
        event_tx,
        &default_pane_name,
    )
    .await?;
    agent
        .register_agent_terminal_lease(crate::agent::terminal_leases::AgentTerminalLease::new(
            lane.session_id,
            Some(lane.workspace_id.clone()),
            task_id.map(ToOwned::to_owned),
            Some(thread_id.to_string()),
            crate::agent::task_prompt::now_millis(),
        ))
        .await;

    let source_command_suffix = lane
        .source_active_command
        .as_deref()
        .map(|command| format!("\nSource session active command: {command}"))
        .unwrap_or_default();
    Ok(format!(
        "Allocated terminal {} in workspace {} from source session {}. Frontend attachment requested for pane \"{}\". Use the new session ID for subsequent managed commands.{}",
        lane.session_id,
        lane.workspace_id,
        lane.source_session_id,
        lane.pane_name,
        source_command_suffix
    ))
}

pub(crate) fn normalize_task_runtime(value: Option<&str>) -> Result<String> {
    match value.unwrap_or("daemon").trim() {
        "" | "daemon" => Ok("daemon".to_string()),
        "hermes" => Ok("hermes".to_string()),
        "openclaw" => Ok("openclaw".to_string()),
        other => Err(anyhow::anyhow!("unsupported subagent runtime: {other}")),
    }
}

pub(crate) fn leased_session_for_thread<'a>(
    leases: impl IntoIterator<Item = &'a crate::agent::terminal_leases::AgentTerminalLease>,
    thread_id: &str,
    live: &std::collections::HashSet<SessionId>,
) -> Option<SessionId> {
    leases
        .into_iter()
        .find(|lease| {
            lease.owner_thread_id.as_deref() == Some(thread_id) && live.contains(&lease.session_id)
        })
        .map(|lease| lease.session_id)
}

pub(crate) async fn agent_owned_session(
    agent: &AgentEngine,
    session_manager: &Arc<SessionManager>,
    event_tx: &broadcast::Sender<AgentEvent>,
    thread_id: &str,
) -> Result<SessionId> {
    let sessions = session_manager.list().await;
    let live = sessions.iter().map(|session| session.id).collect();
    if let Some(session_id) = leased_session_for_thread(
        agent.agent_terminal_leases.lock().await.values(),
        thread_id,
        &live,
    ) {
        return Ok(session_id);
    }
    let source = sessions
        .iter()
        .find(|session| session.workspace_id.is_some())
        .map(|session| session.id);
    let (session_id, workspace_id) = match source {
        Some(source) => {
            let lane = allocate_terminal_lane(
                &serde_json::json!({}),
                session_manager,
                Some(source),
                event_tx,
                "Agent",
            )
            .await?;
            (lane.session_id, Some(lane.workspace_id))
        }
        None => {
            let cwd = sessions.first().and_then(|session| session.cwd.clone());
            let (session_id, _) = session_manager
                .spawn(None, cwd, None, None, 120, 40)
                .await?;
            (session_id, None)
        }
    };
    agent
        .register_agent_terminal_lease(crate::agent::terminal_leases::AgentTerminalLease::new(
            session_id,
            workspace_id,
            None,
            Some(thread_id.to_string()),
            crate::agent::task_prompt::now_millis(),
        ))
        .await;
    Ok(session_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::terminal_leases::AgentTerminalLease;

    #[test]
    fn an_agent_reuses_only_its_own_live_terminal_never_another_threads() {
        let mine = SessionId::new_v4();
        let closed = SessionId::new_v4();
        let other = SessionId::new_v4();
        let leases = [
            AgentTerminalLease::new(closed, None, None, Some("goal:a".into()), 0),
            AgentTerminalLease::new(other, None, None, Some("goal:b".into()), 0),
            AgentTerminalLease::new(mine, None, None, Some("goal:a".into()), 0),
        ];
        let live = [mine, other].into_iter().collect();
        assert_eq!(
            leased_session_for_thread(&leases, "goal:a", &live),
            Some(mine)
        );
        assert_eq!(leased_session_for_thread(&leases, "goal:c", &live), None);
    }
}
