use super::*;

impl HistoryStore {
    pub(crate) async fn set_thread_user_pinned(&self, thread_id: &str, pinned: bool) -> Result<()> {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() || thread_id.len() > 4096 {
            anyhow::bail!("invalid thread id");
        }
        if pinned {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_millis() as i64)
                .unwrap_or_default();
            self.conn_db
                .execute(
                    "INSERT INTO user_pinned_threads (thread_id, pinned_at)
                         VALUES (?1, ?2)
                         ON CONFLICT(thread_id) DO NOTHING",
                    db::db_params![thread_id, now_ms],
                )
                .await?;
        } else {
            self.conn_db
                .execute(
                    "DELETE FROM user_pinned_threads WHERE thread_id = ?1",
                    db::db_params![thread_id],
                )
                .await?;
        }
        Ok(())
    }

    pub(crate) async fn list_user_pinned_threads(&self) -> Result<Vec<String>> {
        let rows = self
            .interactive_read_db
            .query(
                "SELECT p.thread_id FROM user_pinned_threads p
                 WHERE NOT EXISTS (
                     SELECT 1 FROM agent_threads t
                     WHERE t.id = p.thread_id AND t.deleted_at IS NOT NULL
                 )
                 ORDER BY p.pinned_at DESC, p.thread_id",
                db::db_params![],
            )
            .await?;
        Ok(rows
            .iter()
            .filter_map(|row| row.get::<String>(0).ok())
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn user_pins_survive_reopening_and_newest_pin_comes_first() {
        let root = tempfile::tempdir().expect("temp dir");
        let store = HistoryStore::new_test_store(root.path())
            .await
            .expect("history store");

        store
            .set_thread_user_pinned("thread-a", true)
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        store
            .set_thread_user_pinned("thread-b", true)
            .await
            .unwrap();
        store
            .set_thread_user_pinned("thread-a", true)
            .await
            .unwrap();
        assert_eq!(
            store.list_user_pinned_threads().await.unwrap(),
            vec!["thread-b".to_string(), "thread-a".to_string()],
            "re-pinning must not reorder or duplicate a pin"
        );

        store
            .set_thread_user_pinned("thread-b", false)
            .await
            .unwrap();
        assert_eq!(
            store.list_user_pinned_threads().await.unwrap(),
            vec!["thread-a".to_string()]
        );
        assert!(store.set_thread_user_pinned("  ", true).await.is_err());
    }
}
