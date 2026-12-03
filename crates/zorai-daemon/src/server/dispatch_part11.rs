use super::*;
use crate::agent::AgentEngine;
use anyhow::Result;
use std::sync::Arc;
use zorai_protocol::{ClientMessage, DaemonMessage};

async fn send_prompt_queue(
    framed: &mut ConnectionWriter,
    thread_id: Option<String>,
    prompts: Vec<zorai_protocol::QueuedPromptRecord>,
) -> Result<bool> {
    framed
        .send(DaemonMessage::AgentPromptQueue { thread_id, prompts })
        .await?;
    Ok(true)
}

async fn send_queue_error(
    framed: &mut ConnectionWriter,
    agent: &Arc<AgentEngine>,
    op: &str,
    thread_id: Option<String>,
    prompt_id: Option<&str>,
    error: anyhow::Error,
) -> Result<bool> {
    tracing::warn!(
        op,
        thread_id = thread_id.as_deref().unwrap_or(""),
        prompt_id = prompt_id.unwrap_or(""),
        %error,
        "prompt queue request failed"
    );
    let prompts = agent
        .list_prompt_queue(thread_id.as_deref())
        .await
        .unwrap_or_default();
    framed
        .send(DaemonMessage::AgentPromptQueueError {
            thread_id,
            message: error.to_string(),
            prompts,
        })
        .await?;
    Ok(true)
}

pub(crate) async fn dispatch_part11(
    msg: &ClientMessage,
    agent: &Arc<AgentEngine>,
    framed: &mut ConnectionWriter,
) -> Result<bool> {
    if !matches!(
        msg,
        ClientMessage::AgentEnqueuePrompt { .. }
            | ClientMessage::AgentListPromptQueue { .. }
            | ClientMessage::AgentUpdateQueuedPrompt { .. }
            | ClientMessage::AgentCancelQueuedPrompt { .. }
            | ClientMessage::AgentSendQueuedPromptNow { .. }
            | ClientMessage::AgentSetPromptQueueHold { .. }
    ) {
        return Ok(false);
    }
    let msg = msg.clone();
    match msg {
        ClientMessage::AgentEnqueuePrompt {
            thread_id,
            content,
            content_blocks_json,
            prompt_id,
        } => match agent
            .enqueue_prompt(
                &thread_id,
                &content,
                content_blocks_json.as_deref(),
                prompt_id.as_deref(),
            )
            .await
        {
            Ok(prompts) => send_prompt_queue(framed, Some(thread_id), prompts).await,
            Err(error) => {
                send_queue_error(
                    framed,
                    agent,
                    "enqueue",
                    Some(thread_id),
                    prompt_id.as_deref(),
                    error,
                )
                .await
            }
        },
        ClientMessage::AgentListPromptQueue { thread_id } => {
            match agent.list_prompt_queue(thread_id.as_deref()).await {
                Ok(prompts) => send_prompt_queue(framed, thread_id, prompts).await,
                Err(error) => send_queue_error(framed, agent, "list", thread_id, None, error).await,
            }
        }
        ClientMessage::AgentUpdateQueuedPrompt {
            thread_id,
            prompt_id,
            content,
            content_blocks_json,
        } => match agent
            .update_queued_prompt(
                &thread_id,
                &prompt_id,
                &content,
                content_blocks_json.as_deref(),
            )
            .await
        {
            Ok(prompts) => send_prompt_queue(framed, Some(thread_id), prompts).await,
            Err(error) => {
                send_queue_error(
                    framed,
                    agent,
                    "update",
                    Some(thread_id),
                    Some(&prompt_id),
                    error,
                )
                .await
            }
        },
        ClientMessage::AgentCancelQueuedPrompt {
            thread_id,
            prompt_id,
        } => match agent.cancel_queued_prompt(&thread_id, &prompt_id).await {
            Ok(prompts) => send_prompt_queue(framed, Some(thread_id), prompts).await,
            Err(error) => {
                send_queue_error(
                    framed,
                    agent,
                    "cancel",
                    Some(thread_id),
                    Some(&prompt_id),
                    error,
                )
                .await
            }
        },
        ClientMessage::AgentSendQueuedPromptNow {
            thread_id,
            prompt_id,
        } => match agent.send_queued_prompt_now(&thread_id, &prompt_id).await {
            Ok(prompts) => send_prompt_queue(framed, Some(thread_id), prompts).await,
            Err(error) => {
                send_queue_error(
                    framed,
                    agent,
                    "send_now",
                    Some(thread_id),
                    Some(&prompt_id),
                    error,
                )
                .await
            }
        },
        ClientMessage::AgentSetPromptQueueHold { thread_id, held } => {
            match agent.set_prompt_queue_hold(&thread_id, held).await {
                Ok(prompts) => send_prompt_queue(framed, Some(thread_id), prompts).await,
                Err(error) => {
                    send_queue_error(framed, agent, "set_hold", Some(thread_id), None, error).await
                }
            }
        }
        _ => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    async fn dispatch_and_take(msg: ClientMessage, agent: &Arc<AgentEngine>) -> DaemonMessage {
        let (tx, mut rx) = mpsc::channel(8);
        let mut framed = ConnectionWriter::new(tx);
        assert!(dispatch_part11(&msg, agent, &mut framed)
            .await
            .expect("dispatch should succeed"));
        let reply = rx
            .try_recv()
            .expect("every prompt queue request gets a reply");
        assert!(
            rx.try_recv().is_err(),
            "exactly one reply keeps request/reply pairing in order"
        );
        reply
    }

    #[tokio::test]
    async fn prompt_queue_send_now_on_already_dispatched_prompt_replies_with_queue_frame_not_generic_error(
    ) {
        let root = tempfile::tempdir().expect("tempdir should succeed");
        let manager = crate::session_manager::SessionManager::new_test(root.path()).await;
        let agent = AgentEngine::new_test(
            manager,
            crate::agent::types::AgentConfig::default(),
            root.path(),
        )
        .await;
        agent
            .set_prompt_queue_hold("thread-q", true)
            .await
            .expect("hold should succeed");
        agent
            .enqueue_prompt("thread-q", "still queued", None, Some("kept"))
            .await
            .expect("enqueue should succeed");

        for msg in [
            ClientMessage::AgentSendQueuedPromptNow {
                thread_id: "thread-q".to_string(),
                prompt_id: "gone".to_string(),
            },
            ClientMessage::AgentCancelQueuedPrompt {
                thread_id: "thread-q".to_string(),
                prompt_id: "gone".to_string(),
            },
            ClientMessage::AgentUpdateQueuedPrompt {
                thread_id: "thread-q".to_string(),
                prompt_id: "gone".to_string(),
                content: "edited".to_string(),
                content_blocks_json: None,
            },
        ] {
            match dispatch_and_take(msg, &agent).await {
                DaemonMessage::AgentPromptQueueError {
                    thread_id, prompts, ..
                } => {
                    assert_eq!(thread_id.as_deref(), Some("thread-q"));
                    assert_eq!(
                        prompts.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
                        vec!["kept"],
                        "the reply carries daemon truth so the UI can drop the stale row"
                    );
                }
                other => panic!(
                    "a generic Error frame is routed into the active thread transcript and leaves the prompt-queue request to time out: {other:?}"
                ),
            }
        }
    }
}
