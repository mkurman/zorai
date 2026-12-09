use super::*;

use std::fs;

#[cfg(unix)]
#[tokio::test]
async fn list_omits_dead_sessions_and_managed_execution_rejects_them() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(Some("/bin/true".to_string()), None, None, None, 80, 24)
        .await
        .expect("spawn test session");

    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    assert!(
        manager
            .list()
            .await
            .into_iter()
            .all(|session| session.id != session_id),
        "dead sessions should not be offered as active choices"
    );

    let error = manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "echo hello".to_string(),
                rationale: "test".to_string(),
                allow_network: false,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Lowest,
                cwd: None,
                language_hint: None,
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect_err("dead sessions must be rejected for managed execution");

    assert!(error.to_string().contains("not alive"));
}

#[cfg(unix)]
#[tokio::test]
async fn managed_command_governance_persists_evaluation_and_approval() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let message = manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return a daemon message");

    let approval_id = match message {
        DaemonMessage::ApprovalRequired { approval, .. } => {
            assert_eq!(approval.risk_level, "high");
            assert_eq!(approval.workspace_id.as_deref(), Some("workspace-a"));
            assert_eq!(
                approval.transition_kind.as_deref(),
                Some("managed_command_dispatch")
            );
            assert!(approval
                .policy_fingerprint
                .as_deref()
                .is_some_and(|fp| fp.len() > 8));
            assert!(approval.expires_at.is_some());
            assert!(!approval.constraints.is_empty());
            assert!(approval.scope_summary.is_some());
            approval.approval_id
        }
        other => panic!("expected approval required, got {other:?}"),
    };

    let approval = manager
        .history
        .get_approval_record(&approval_id)
        .await
        .expect("approval lookup should succeed")
        .expect("approval record should exist");
    assert_eq!(approval.transition_kind, "managed_command_dispatch");
    assert_eq!(approval.stage_id.as_deref(), Some("managed_dispatch"));
    assert_eq!(approval.risk_class, "high");
    assert!(approval.scope_summary.is_some());
    assert!(approval.policy_fingerprint.len() > 8);
    assert!(approval.target_scope_json.contains("workspace-a"));
    assert!(approval.target_scope_json.contains(&session_id.to_string()));

    let evaluation = manager
        .history
        .conn
        .call(|conn| {
            // Pick the most recent row tagged as a managed_command_dispatch
            // transition. Other transition kinds (e.g. LaneAdmission from the
            // session spawn earlier in the test) also live in this table now,
            // so the assertions below must target the dispatch row specifically.
            let mut stmt = conn.prepare(
                "SELECT input_json FROM governance_evaluations \
                 WHERE transition_kind = 'managed_command_dispatch' \
                 ORDER BY created_at DESC LIMIT 1",
            )?;
            let input_json: String = stmt.query_row([], |row| row.get(0))?;
            Ok(input_json)
        })
        .await
        .expect("evaluation lookup should succeed");
    let evaluation: serde_json::Value =
        serde_json::from_str(&evaluation).expect("evaluation input json should parse");
    let run_id = evaluation["run_id"]
        .as_str()
        .expect("run_id should be a string");
    assert!(run_id.starts_with("exec_"));
    assert_eq!(evaluation["stage_id"], "managed_dispatch");
    assert_eq!(
        evaluation["lane_ids"],
        serde_json::json!([session_id.to_string()])
    );
    assert_eq!(evaluation["target_ids"], serde_json::json!(["workspace-a"]));

    let eval_count: i64 = manager
        .history
        .conn
        .call(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM governance_evaluations \
                 WHERE transition_kind = 'managed_command_dispatch'",
                [],
                |row| row.get(0),
            )?)
        })
        .await
        .expect("evaluation count query should succeed");
    assert_eq!(eval_count, 1);
}

#[cfg(unix)]
#[tokio::test]
async fn managed_command_governance_persists_causal_trace_and_audit_for_risky_transition() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return a daemon message");

    let records = manager
        .history
        .list_recent_causal_trace_records("governance_evaluation", 1)
        .await
        .expect("governance causal trace query should succeed");
    assert_eq!(records.len(), 1);

    let selected: serde_json::Value =
        serde_json::from_str(&records[0].selected_json).expect("deserialize selected option");
    assert_eq!(
        selected["option_type"].as_str(),
        Some("governance_evaluation")
    );
    assert!(selected["reasoning"].as_str().is_some_and(|text| {
        text.contains("require_approval") && !text.contains("sandbox_required")
    }));

    let factors: Vec<crate::agent::learning::traces::CausalFactor> =
        serde_json::from_str(&records[0].causal_factors_json).expect("deserialize factors");
    assert!(factors
        .iter()
        .any(|factor| factor.description.contains("policy fingerprint")));
    assert!(factors
        .iter()
        .any(|factor| factor.description.contains("triggered constraints")));
    assert!(factors.iter().any(|factor| {
        factor
            .description
            .contains("provenance completeness: complete")
    }));

    let outcome: crate::agent::learning::traces::CausalTraceOutcome =
        serde_json::from_str(&records[0].outcome_json).expect("deserialize outcome");
    assert!(matches!(
        outcome,
        crate::agent::learning::traces::CausalTraceOutcome::Unresolved
    ));

    let filters = vec!["governance_evaluation".to_string()];
    let audits = manager
        .history
        .list_action_audit(Some(filters.as_slice()), None, 5)
        .await
        .expect("governance audit query should succeed");
    assert_eq!(audits.len(), 1);

    let raw_json: serde_json::Value = audits[0]
        .raw_data_json
        .as_deref()
        .map(|text| serde_json::from_str(text).expect("deserialize audit raw json"))
        .expect("raw_data_json should exist");
    assert_eq!(raw_json["verdict_class"].as_str(), Some("require_approval"));
    assert_eq!(raw_json["risk_class"].as_str(), Some("high"));
    assert_eq!(
        raw_json["provenance_completeness"].as_str(),
        Some("complete")
    );
    assert!(raw_json["policy_fingerprint"]
        .as_str()
        .is_some_and(|fingerprint| fingerprint.len() > 8));
    assert!(raw_json["constraints"].as_array().is_some_and(|items| {
        items
            .iter()
            .all(|value| value.as_str() != Some("sandbox_required"))
    }));
}

#[cfg(unix)]
#[tokio::test]
async fn resolve_approval_updates_persisted_resolution() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let message = manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return a daemon message");

    let approval_id = match message {
        DaemonMessage::ApprovalRequired { approval, .. } => approval.approval_id,
        other => panic!("expected approval required, got {other:?}"),
    };

    let responses = manager
        .resolve_approval(
            session_id,
            &approval_id,
            zorai_protocol::ApprovalDecision::Deny,
        )
        .await
        .expect("approval resolution should succeed");

    assert!(matches!(
        responses.first(),
        Some(DaemonMessage::ApprovalResolved { .. })
    ));
    assert!(matches!(
        responses.get(1),
        Some(DaemonMessage::ManagedCommandRejected { .. })
    ));

    let approval = manager
        .history
        .get_approval_record(&approval_id)
        .await
        .expect("approval lookup should succeed")
        .expect("approval record should exist");
    assert_eq!(approval.resolution.as_deref(), Some("denied"));
    assert!(approval.resolved_at.is_some());
}

#[cfg(unix)]
#[tokio::test]
async fn managed_command_approval_persists_inbox_entry_and_rehydrates_manager_state() {
    let root = tempfile::tempdir().expect("tempdir");
    let history = std::sync::Arc::new(
        HistoryStore::new_test_store(root.path())
            .await
            .expect("test history store initialization failed"),
    );
    let manager = SessionManager::new_with_history(history.clone(), 256);
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let approval = match manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return approval")
    {
        DaemonMessage::ApprovalRequired { approval, .. } => approval,
        other => panic!("expected approval required, got {other:?}"),
    };

    let inbox_entries = history
        .list_pending_inbox_entries()
        .await
        .expect("approval inbox query should succeed");
    assert_eq!(inbox_entries.len(), 1);
    let inbox = &inbox_entries[0];
    assert_eq!(inbox.approval_id, approval.approval_id);
    assert_eq!(inbox.session_id, session_id.to_string());
    assert_eq!(inbox.execution_id, approval.execution_id);
    assert_eq!(inbox.workspace_id.as_deref(), Some("workspace-a"));
    assert_eq!(inbox.request.command, "sudo terraform destroy");
    assert_eq!(inbox.approval.command, "sudo terraform destroy");
    assert_eq!(inbox.gateway_surface, None);

    let rehydrated = SessionManager::new_with_history(history.clone(), 256);
    rehydrated
        .hydrate_pending_approvals()
        .await
        .expect("pending approvals should rehydrate from inbox");
    let pending = rehydrated.list_pending_approvals().await;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].approval_id, approval.approval_id);
    assert_eq!(pending[0].execution_id, approval.execution_id);

    fs::remove_dir_all(root.path()).expect("cleanup test root");
}

#[cfg(unix)]
#[tokio::test]
async fn resolving_approval_removes_inbox_entry() {
    let root = tempfile::tempdir().expect("tempdir");
    let history = std::sync::Arc::new(
        HistoryStore::new_test_store(root.path())
            .await
            .expect("test history store initialization failed"),
    );
    let manager = SessionManager::new_with_history(history.clone(), 256);
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let approval_id = match manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return approval")
    {
        DaemonMessage::ApprovalRequired { approval, .. } => approval.approval_id,
        other => panic!("expected approval required, got {other:?}"),
    };

    assert_eq!(
        history
            .list_pending_inbox_entries()
            .await
            .expect("approval inbox query should succeed")
            .len(),
        1
    );

    manager
        .resolve_approval(
            session_id,
            &approval_id,
            zorai_protocol::ApprovalDecision::Deny,
        )
        .await
        .expect("approval resolution should succeed");

    assert!(history
        .list_pending_inbox_entries()
        .await
        .expect("approval inbox query should succeed")
        .is_empty());

    fs::remove_dir_all(root.path()).expect("cleanup test root");
}

#[cfg(unix)]
#[tokio::test]
async fn approve_session_reuses_matching_governance_grant() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let request = ManagedCommandRequest {
        command: "sudo terraform destroy".to_string(),
        rationale: "apply risky infra change".to_string(),
        allow_network: true,
        sandbox_enabled: false,
        security_level: zorai_protocol::SecurityLevel::Moderate,
        cwd: Some("/tmp".to_string()),
        language_hint: Some("bash".to_string()),
        source: zorai_protocol::ManagedCommandSource::Agent,
    };

    let approval_id = match manager
        .execute_managed_command(session_id, request.clone())
        .await
        .expect("managed command should return a daemon message")
    {
        DaemonMessage::ApprovalRequired { approval, .. } => approval.approval_id,
        other => panic!("expected approval required, got {other:?}"),
    };

    let responses = manager
        .resolve_approval(
            session_id,
            &approval_id,
            zorai_protocol::ApprovalDecision::ApproveSession,
        )
        .await
        .expect("approval resolution should succeed");
    assert!(matches!(
        responses.first(),
        Some(DaemonMessage::ApprovalResolved { .. })
    ));
    assert!(matches!(
        responses.get(1),
        Some(DaemonMessage::ManagedCommandQueued { .. })
    ));

    let reused = manager
        .execute_managed_command(session_id, request)
        .await
        .expect("matching session grant should allow queueing");
    assert!(matches!(reused, DaemonMessage::ManagedCommandQueued { .. }));
}

#[cfg(unix)]
#[tokio::test]
async fn stale_approval_is_invalidated_before_resolution() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("workspace-a".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let approval_id = match manager
        .execute_managed_command(
            session_id,
            ManagedCommandRequest {
                command: "sudo terraform destroy".to_string(),
                rationale: "apply risky infra change".to_string(),
                allow_network: true,
                sandbox_enabled: false,
                security_level: zorai_protocol::SecurityLevel::Moderate,
                cwd: Some("/tmp".to_string()),
                language_hint: Some("bash".to_string()),
                source: zorai_protocol::ManagedCommandSource::Agent,
            },
        )
        .await
        .expect("managed command should return a daemon message")
    {
        DaemonMessage::ApprovalRequired { approval, .. } => approval.approval_id,
        other => panic!("expected approval required, got {other:?}"),
    };

    {
        let mut pending = manager.pending_approvals.write().await;
        let entry = pending
            .get_mut(&approval_id)
            .expect("pending approval should exist");
        entry.request.rationale = "different rationale after approval issue".to_string();
    }

    let error = manager
        .resolve_approval(
            session_id,
            &approval_id,
            zorai_protocol::ApprovalDecision::ApproveOnce,
        )
        .await
        .expect_err("stale approvals must not be reused");
    assert!(error.to_string().contains("approval is stale"));

    let approval = manager
        .history
        .get_approval_record(&approval_id)
        .await
        .expect("approval lookup should succeed")
        .expect("approval record should exist");
    assert!(approval.invalidated_at.is_some());
    assert!(approval
        .invalidation_reason
        .as_deref()
        .is_some_and(|reason| reason.contains("governance conditions changed")));
}

#[cfg(unix)]
#[tokio::test]
async fn yolo_managed_command_queues_when_governance_constraints_cannot_be_honored() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(
            Some("/bin/sh".to_string()),
            None,
            Some("/mnt/e/gitlab/it/zorai".to_string()),
            None,
            80,
            24,
        )
        .await
        .expect("spawn test session");

    let mut request = ManagedCommandRequest {
        command: "set -a; . /etc/environment; set +a; echo ok".to_string(),
        rationale: "read process-scoped environment then continue".to_string(),
        allow_network: true,
        sandbox_enabled: false,
        security_level: zorai_protocol::SecurityLevel::Moderate,
        cwd: Some("/tmp".to_string()),
        language_hint: Some("bash".to_string()),
        source: zorai_protocol::ManagedCommandSource::Agent,
    };

    let moderate = manager
        .execute_managed_command(session_id, request.clone())
        .await
        .expect("moderate dispatch should return a daemon message");
    match moderate {
        DaemonMessage::ManagedCommandRejected { message, .. } => {
            assert!(
                message.contains("cannot honor governance constraints"),
                "moderate must fail closed when sandbox/scope constraints cannot be honored: {message}"
            );
        }
        other => panic!("expected moderate rejection, got {other:?}"),
    }

    request.security_level = zorai_protocol::SecurityLevel::Yolo;
    let yolo = manager
        .execute_managed_command(session_id, request)
        .await
        .expect("yolo dispatch should return a daemon message");
    assert!(
        matches!(yolo, DaemonMessage::ManagedCommandQueued { .. }),
        "operator YOLO must queue the same command instead of inheriting dispatch gating: {yolo:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn highest_security_level_asks_before_every_managed_command() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(Some("/bin/sh".to_string()), None, None, None, 80, 24)
        .await
        .expect("spawn test session");
    let request = |security_level| ManagedCommandRequest {
        command: "rmdir -- /tmp/zorai-highest-security-probe".to_string(),
        rationale: "remove an empty directory".to_string(),
        allow_network: false,
        sandbox_enabled: false,
        security_level,
        cwd: None,
        language_hint: Some("shell".to_string()),
        source: zorai_protocol::ManagedCommandSource::Agent,
    };

    let strict = manager
        .execute_managed_command(session_id, request(zorai_protocol::SecurityLevel::Highest))
        .await
        .expect("managed command should return a daemon message");
    match strict {
        DaemonMessage::ApprovalRequired { approval, .. } => assert!(approval
            .reasons
            .iter()
            .any(|reason| reason.contains("highest security level"))),
        other => panic!("highest must ask even for low-risk commands, got {other:?}"),
    }

    let moderate = manager
        .execute_managed_command(session_id, request(zorai_protocol::SecurityLevel::Moderate))
        .await
        .expect("managed command should return a daemon message");
    assert!(
        matches!(moderate, DaemonMessage::ManagedCommandQueued { .. }),
        "moderate keeps running low-risk commands without asking, got {moderate:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn allow_for_session_at_highest_stops_asking_for_routine_commands_in_that_session() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    let (session_id, _rx) = manager
        .spawn(Some("/bin/sh".to_string()), None, None, None, 80, 24)
        .await
        .expect("spawn test session");
    let (other_session_id, _other_rx) = manager
        .spawn(Some("/bin/sh".to_string()), None, None, None, 80, 24)
        .await
        .expect("spawn other session");
    let request = |command: &str| ManagedCommandRequest {
        command: command.to_string(),
        rationale: format!("run {command}"),
        allow_network: false,
        sandbox_enabled: false,
        security_level: zorai_protocol::SecurityLevel::Highest,
        cwd: None,
        language_hint: Some("shell".to_string()),
        source: zorai_protocol::ManagedCommandSource::Agent,
    };

    let first = manager
        .execute_managed_command(session_id, request("echo first"))
        .await
        .expect("managed command should return a daemon message");
    let DaemonMessage::ApprovalRequired { approval, .. } = first else {
        panic!("highest must ask before the first command, got {first:?}");
    };
    manager
        .resolve_approval(
            session_id,
            &approval.approval_id,
            zorai_protocol::ApprovalDecision::ApproveSession,
        )
        .await
        .expect("approve for session");

    let second = manager
        .execute_managed_command(session_id, request("python3 -c 'print(2)'"))
        .await
        .expect("managed command should return a daemon message");
    assert!(
        matches!(second, DaemonMessage::ManagedCommandQueued { .. }),
        "after allow-for-session, a different routine command must not ask again, got {second:?}"
    );

    let elsewhere = manager
        .execute_managed_command(other_session_id, request("echo elsewhere"))
        .await
        .expect("managed command should return a daemon message");
    assert!(
        matches!(elsewhere, DaemonMessage::ApprovalRequired { .. }),
        "the waiver is scoped to the approved session, got {elsewhere:?}"
    );
}

async fn seed_export_thread(manager: &SessionManager, thread_id: &str) {
    manager
        .history
        .create_thread(&zorai_protocol::AgentDbThread {
            id: thread_id.to_string(),
            workspace_id: None,
            surface_id: None,
            pane_id: None,
            agent_name: None,
            title: "export".to_string(),
            created_at: 1,
            updated_at: 1,
            message_count: 0,
            total_tokens: 0,
            last_preview: String::new(),
            metadata_json: None,
        })
        .await
        .expect("seed thread");
    for (index, role) in ["user", "assistant", "tool"].into_iter().enumerate() {
        manager
            .add_agent_message(&zorai_protocol::AgentDbMessage {
                reasoning_tokens: None,
                thinking_ms: None,
                id: format!("{thread_id}-m{index}"),
                thread_id: thread_id.to_string(),
                created_at: index as i64 + 1,
                role: role.to_string(),
                content: String::new(),
                provider: None,
                model: None,
                input_tokens: None,
                output_tokens: None,
                total_tokens: None,
                cost_usd: None,
                reasoning: None,
                tool_calls_json: None,
                metadata_json: None,
            })
            .await
            .expect("seed message");
    }
}

#[tokio::test]
async fn whole_thread_export_and_fork_do_not_depend_on_a_ui_local_message_id() {
    let root = tempfile::tempdir().expect("tempdir");
    let manager = SessionManager::new_test(root.path()).await;
    seed_export_thread(&manager, "thread-export").await;

    let missing = manager
        .export_agent_thread("thread-export", "msg_448")
        .await
        .expect_err("an id the daemon never stored must still be rejected for a cut-off export");
    assert!(missing.to_string().contains("msg_448"));

    let path = manager
        .export_agent_thread("thread-export", "")
        .await
        .expect("whole-thread export needs no message id, because the UI may only hold local ids");
    let exported: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).expect("read export")).expect("json");
    assert_eq!(exported["messages"].as_array().map(Vec::len), Some(3));
    assert_eq!(exported["exported_through_message_id"], "thread-export-m2");

    let cut = manager
        .export_agent_thread("thread-export", "thread-export-m1")
        .await
        .expect("cut-off export");
    let cut: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cut).expect("read export")).expect("json");
    assert_eq!(cut["messages"].as_array().map(Vec::len), Some(2));

    let (fork_id, _) = manager
        .fork_agent_thread("thread-export", "")
        .await
        .expect("whole-thread fork needs no message id");
    let forked = manager
        .list_agent_messages(&fork_id, None)
        .await
        .expect("forked messages");
    assert_eq!(forked.len(), 3);
}
