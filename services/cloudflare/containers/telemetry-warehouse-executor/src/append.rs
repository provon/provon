use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{anyhow, Result};
use futures::future::join_all;
use serde_json::Value;
use tokio::sync::{oneshot, Mutex};
use tokio::time::sleep;

use crate::idempotency::{SourceCoverage, SourceRange};
use crate::manifests::{append_groups, summary_key_columns, TableManifest};
use crate::state::{AppState, TableRuntime};
use crate::storage::{
    append_rows_to_table, cache_table, ensure_table, invalidate_cached_table, table_cache_key,
    telemetry_org_namespace,
};
use crate::types::{AppendRequest, AppendSource, Row};

pub(crate) struct AppendBuffer {
    inner: Mutex<AppendBufferState>,
}

#[derive(Default)]
struct AppendBufferState {
    pending: Vec<Row>,
    pending_sources: Vec<PendingAppendSource>,
    pending_bytes: usize,
    waiters: Vec<oneshot::Sender<Result<(), String>>>,
    flush_scheduled: bool,
}

#[derive(Clone, Debug)]
struct PendingAppendSource {
    source: AppendSource,
    row_start: usize,
}

type AppendFlushBatch = (
    Vec<Row>,
    Vec<PendingAppendSource>,
    Vec<oneshot::Sender<Result<(), String>>>,
);

pub(crate) async fn execute_append(state: &AppState, request: AppendRequest) -> Result<usize> {
    let namespace = telemetry_org_namespace(&request.organization_id)?;
    let groups = append_groups(&request.rows)
        .into_iter()
        .filter(|(_, rows)| !rows.is_empty())
        .collect::<Vec<_>>();
    let rows_appended = groups.iter().map(|(_, rows)| rows.len()).sum();
    let results =
        join_all(groups.into_iter().map(|(manifest, rows)| {
            append_group(state, &namespace, manifest, rows, &request.sources)
        }))
        .await;
    let errors = results
        .into_iter()
        .filter_map(Result::err)
        .map(|error| format!("{error:#}"))
        .collect::<Vec<_>>();
    if !errors.is_empty() {
        return Err(anyhow!(
            "one or more telemetry table appends failed: {}",
            errors.join("; ")
        ));
    }
    Ok(rows_appended)
}

async fn append_group(
    state: &AppState,
    namespace: &str,
    manifest: &'static TableManifest,
    rows: &[Row],
    sources: &[AppendSource],
) -> Result<()> {
    validate_sources_cover_rows(sources, rows.len())?;
    let table_key = table_cache_key(namespace, manifest.name);
    let runtime = state.cache.table_runtime(&table_key).await;
    runtime
        .append_buffer
        .clone()
        .enqueue(
            state.clone(),
            runtime,
            namespace.to_string(),
            manifest,
            rows,
            sources,
        )
        .await
}

fn validate_sources_cover_rows(sources: &[AppendSource], row_count: usize) -> Result<()> {
    if sources.is_empty() {
        return Ok(());
    }
    let covered_rows = sources.iter().try_fold(0usize, |total, source| {
        total
            .checked_add(source.record_count)
            .ok_or_else(|| anyhow!("telemetry append source row count overflow"))
    })?;
    if covered_rows != row_count {
        return Err(anyhow!(
            "telemetry append sources must cover every row exactly: covered={covered_rows}, rows={row_count}"
        ));
    }
    Ok(())
}

async fn append_group_direct(
    state: &AppState,
    runtime: &TableRuntime,
    namespace: &str,
    manifest: &'static TableManifest,
    rows: &[Row],
    sources: &[PendingAppendSource],
) -> Result<()> {
    let _guard = runtime.mutation_lock.lock().await;
    let table = ensure_table(state, namespace, manifest, runtime).await?;
    let mut coverage = source_coverage_for_table(runtime, &table).await?;
    let (rows, source_ranges) = append_rows_not_seen(rows, sources, &mut coverage);
    if rows.is_empty() {
        return Ok(());
    }
    let summary_keys = summary_key_columns(manifest.name);
    let rows = match summary_keys {
        Some(key_columns) => latest_summary_rows_by_key(&rows, key_columns)?,
        None => rows,
    };
    let commit = append_rows_to_table(state, &table, manifest, &rows, &source_ranges).await;
    let updated_table = match commit {
        Ok(updated_table) => updated_table,
        Err(error) => {
            // A catalog/network error can be returned after the commit became
            // durable. Force the retry path to reload snapshot markers.
            invalidate_cached_table(runtime).await;
            return Err(error);
        }
    };
    cache_table(runtime, updated_table).await;
    *runtime.append_source_coverage.write().await = Some(coverage);
    Ok(())
}

async fn source_coverage_for_table(
    runtime: &TableRuntime,
    table: &iceberg::table::Table,
) -> Result<SourceCoverage> {
    if let Some(coverage) = runtime.append_source_coverage.read().await.clone() {
        return Ok(coverage);
    }
    let coverage = SourceCoverage::from_table(table)?;
    *runtime.append_source_coverage.write().await = Some(coverage.clone());
    Ok(coverage)
}

fn latest_summary_rows_by_key(rows: &[Row], key_columns: &[&str]) -> Result<Vec<Row>> {
    let mut latest = BTreeMap::<Vec<String>, ((i64, i64), usize, Row)>::new();
    for (index, row) in rows.iter().enumerate() {
        let key = key_columns
            .iter()
            .map(|column| required_summary_string(row, column))
            .collect::<Result<Vec<_>>>()?;
        let version = summary_row_version(row)?;
        match latest.get(&key) {
            Some((current_version, current_index, _))
                if *current_version > version
                    || (*current_version == version && *current_index > index) => {}
            _ => {
                latest.insert(key, (version, index, row.clone()));
            }
        }
    }
    Ok(latest
        .into_values()
        .map(|(_, _, row)| row)
        .collect::<Vec<_>>())
}

fn required_summary_string(row: &Row, column: &str) -> Result<String> {
    row.get(column)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow!("summary row is missing required string field {column}"))
}

fn summary_row_version(row: &Row) -> Result<(i64, i64)> {
    Ok((
        required_summary_i64(row, "updated_at")?,
        required_summary_i64(row, "last_ingested_at")?,
    ))
}

fn required_summary_i64(row: &Row, column: &str) -> Result<i64> {
    row.get(column)
        .and_then(|value| {
            value
                .as_i64()
                .or_else(|| value.as_u64().and_then(|value| i64::try_from(value).ok()))
        })
        .ok_or_else(|| anyhow!("summary row is missing required integer field {column}"))
}

impl AppendBuffer {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(AppendBufferState::default()),
        }
    }

    async fn enqueue(
        self: Arc<Self>,
        state: AppState,
        runtime: Arc<TableRuntime>,
        namespace: String,
        manifest: &'static TableManifest,
        rows: &[Row],
        sources: &[AppendSource],
    ) -> Result<()> {
        let (sender, receiver) = oneshot::channel();
        let (should_schedule, should_flush_now) = {
            let mut inner = self.inner.lock().await;
            let row_start = inner.pending.len();
            inner.pending.extend(rows.iter().cloned());
            inner
                .pending_sources
                .extend(pending_sources_for_rows(sources, row_start, rows.len()));
            inner.pending_bytes += estimated_rows_bytes(rows);
            inner.waiters.push(sender);
            if inner.should_flush_now(
                state.append_coalescing.max_rows,
                state.append_coalescing.max_bytes,
            ) {
                (false, true)
            } else {
                (inner.mark_flush_scheduled(), false)
            }
        };

        if should_flush_now {
            let buffer = self.clone();
            tokio::spawn(async move {
                buffer.flush(state, runtime, namespace, manifest).await;
            });
        } else if should_schedule {
            let buffer = self.clone();
            tokio::spawn(async move {
                sleep(state.append_coalescing.window).await;
                buffer.flush(state, runtime, namespace, manifest).await;
            });
        }

        match receiver.await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => Err(anyhow!(error)),
            Err(_) => Err(anyhow!("append coalescer dropped before flushing rows")),
        }
    }

    async fn flush(
        self: Arc<Self>,
        state: AppState,
        runtime: Arc<TableRuntime>,
        namespace: String,
        manifest: &'static TableManifest,
    ) {
        let (rows, sources, waiters) = {
            let mut inner = self.inner.lock().await;
            inner.take_flush_batch()
        };
        if rows.is_empty() {
            notify_append_waiters(waiters, Ok(()));
            return;
        }

        let result = append_group_direct(&state, &runtime, &namespace, manifest, &rows, &sources)
            .await
            .map_err(|error| error.to_string());
        notify_append_waiters(waiters, result);
    }
}

impl AppendBufferState {
    fn mark_flush_scheduled(&mut self) -> bool {
        if self.flush_scheduled {
            return false;
        }
        self.flush_scheduled = true;
        true
    }

    fn should_flush_now(&self, max_rows: usize, max_bytes: usize) -> bool {
        (max_rows > 0 && self.pending.len() >= max_rows)
            || (max_bytes > 0 && self.pending_bytes >= max_bytes)
    }

    fn take_flush_batch(&mut self) -> AppendFlushBatch {
        self.flush_scheduled = false;
        self.pending_bytes = 0;
        (
            std::mem::take(&mut self.pending),
            std::mem::take(&mut self.pending_sources),
            std::mem::take(&mut self.waiters),
        )
    }
}

fn pending_sources_for_rows(
    sources: &[AppendSource],
    row_start: usize,
    row_count: usize,
) -> Vec<PendingAppendSource> {
    let mut out = Vec::new();
    let mut cursor = row_start;
    let row_end = row_start + row_count;
    for source in sources {
        if source.record_count == 0 || cursor >= row_end {
            continue;
        }
        let count = source.record_count.min(row_end - cursor);
        out.push(PendingAppendSource {
            source: AppendSource {
                job_id: source.job_id.clone(),
                idempotency_key: source.idempotency_key.clone(),
                first_record_index: source.first_record_index,
                record_count: count,
            },
            row_start: cursor,
        });
        cursor += count;
    }
    out
}

fn append_rows_not_seen(
    rows: &[Row],
    sources: &[PendingAppendSource],
    coverage: &mut SourceCoverage,
) -> (Vec<Row>, Vec<SourceRange>) {
    if rows.is_empty() {
        return (Vec::new(), Vec::new());
    }
    if sources.is_empty() {
        return (rows.to_vec(), Vec::new());
    }

    let mut out = Vec::new();
    let mut source_ranges = Vec::new();
    let mut cursor = 0usize;
    for pending in sources {
        let start = pending.row_start.min(rows.len());
        if cursor < start {
            out.extend(rows[cursor..start].iter().cloned());
        }
        let end = (start + pending.source.record_count).min(rows.len());
        let source_range = SourceRange::from_source(&AppendSource {
            record_count: end.saturating_sub(start),
            ..pending.source.clone()
        });
        if let Some(source_range) = source_range {
            for uncovered in coverage.uncovered(&source_range) {
                let source_offset = uncovered.first_record_index - source_range.first_record_index;
                let uncovered_start = start + source_offset;
                let uncovered_end = uncovered_start + uncovered.record_count;
                out.extend(rows[uncovered_start..uncovered_end].iter().cloned());
                coverage.insert(uncovered.clone());
                source_ranges.push(uncovered);
            }
        } else {
            out.extend(rows[start..end].iter().cloned());
        }
        cursor = end;
    }
    if cursor < rows.len() {
        out.extend(rows[cursor..].iter().cloned());
    }
    (out, source_ranges)
}

fn estimated_rows_bytes(rows: &[Row]) -> usize {
    rows.iter()
        .map(|row| {
            serde_json::to_vec(row)
                .map(|bytes| bytes.len())
                .unwrap_or(1)
        })
        .sum()
}

fn notify_append_waiters(
    waiters: Vec<oneshot::Sender<Result<(), String>>>,
    result: Result<(), String>,
) {
    for waiter in waiters {
        let _ = waiter.send(result.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn append_buffer_state_schedules_one_flush_and_drains_pending_rows() {
        let (first_sender, _first_receiver) = oneshot::channel();
        let (second_sender, _second_receiver) = oneshot::channel();
        let mut state = AppendBufferState::default();

        state
            .pending
            .push(Row::from([("id".to_string(), Value::from("row_1"))]));
        state.waiters.push(first_sender);
        assert!(state.mark_flush_scheduled());

        state
            .pending
            .push(Row::from([("id".to_string(), Value::from("row_2"))]));
        state.waiters.push(second_sender);
        assert!(!state.mark_flush_scheduled());

        let (rows, sources, waiters) = state.take_flush_batch();
        assert_eq!(rows.len(), 2);
        assert!(sources.is_empty());
        assert_eq!(waiters.len(), 2);
        assert!(state.pending.is_empty());
        assert!(state.pending_sources.is_empty());
        assert!(state.waiters.is_empty());
        assert!(!state.flush_scheduled);
        assert!(state.mark_flush_scheduled());
    }

    #[test]
    fn append_buffer_state_flushes_when_row_or_byte_threshold_is_reached() {
        let mut state = AppendBufferState::default();
        state
            .pending
            .push(Row::from([("id".to_string(), Value::from("row_1"))]));
        state.pending_bytes = 10;

        assert!(state.should_flush_now(1, 0));
        assert!(state.should_flush_now(10, 10));
        assert!(!state.should_flush_now(10, 11));
    }

    #[test]
    fn append_rows_not_seen_filters_replayed_source_segments() {
        let rows = vec![row("row_1"), row("row_2"), row("row_3"), row("row_4")];
        let sources = vec![
            pending_source("job_1", "idem_1", 0, 2, 0),
            pending_source("job_2", "idem_2", 0, 2, 2),
        ];
        let mut coverage = SourceCoverage::default();
        coverage.insert(SourceRange::from_source(&sources[0].source).unwrap());

        let (filtered, ranges) = append_rows_not_seen(&rows, &sources, &mut coverage);

        assert_eq!(
            filtered
                .iter()
                .map(|row| row.get("id").and_then(Value::as_str).unwrap_or_default())
                .collect::<Vec<_>>(),
            vec!["row_3", "row_4"]
        );
        assert_eq!(
            ranges,
            vec![SourceRange::from_source(&sources[1].source).unwrap()]
        );
    }

    #[test]
    fn pending_sources_for_rows_clips_to_enqueued_rows_and_ignores_empty_sources() {
        let sources = vec![
            AppendSource {
                job_id: "job_empty".to_string(),
                idempotency_key: "idem_empty".to_string(),
                first_record_index: 0,
                record_count: 0,
            },
            AppendSource {
                job_id: "job_1".to_string(),
                idempotency_key: "idem_1".to_string(),
                first_record_index: 10,
                record_count: 2,
            },
            AppendSource {
                job_id: "job_2".to_string(),
                idempotency_key: "idem_2".to_string(),
                first_record_index: 12,
                record_count: 10,
            },
        ];

        let pending = pending_sources_for_rows(&sources, 5, 3);

        assert_eq!(pending.len(), 2);
        assert_eq!(pending[0].row_start, 5);
        assert_eq!(pending[0].source.job_id, "job_1");
        assert_eq!(pending[0].source.first_record_index, 10);
        assert_eq!(pending[0].source.record_count, 2);
        assert_eq!(pending[1].row_start, 7);
        assert_eq!(pending[1].source.job_id, "job_2");
        assert_eq!(pending[1].source.first_record_index, 12);
        assert_eq!(pending[1].source.record_count, 1);
    }

    #[test]
    fn append_rows_not_seen_dedupes_batch_replays_and_keeps_unsourced_tail_rows() {
        let rows = vec![row("row_1"), row("row_2"), row("row_3"), row("row_4")];
        let sources = vec![
            pending_source("job_1", "idem_1", 0, 2, 0),
            pending_source("job_1", "idem_1", 0, 1, 2),
        ];

        let (filtered, ranges) =
            append_rows_not_seen(&rows, &sources, &mut SourceCoverage::default());

        assert_eq!(
            filtered
                .iter()
                .map(|row| row.get("id").and_then(Value::as_str).unwrap_or_default())
                .collect::<Vec<_>>(),
            vec!["row_1", "row_2", "row_4"]
        );
        assert_eq!(
            ranges,
            vec![SourceRange::from_source(&sources[0].source).unwrap()]
        );
    }

    #[test]
    fn append_rows_not_seen_skips_duplicate_source_key_within_same_batch() {
        let rows = vec![row("row_1"), row("row_2"), row("row_3"), row("row_4")];
        let duplicate = pending_source("job_1", "idem_1", 0, 2, 0);
        let sources = vec![
            duplicate.clone(),
            PendingAppendSource {
                row_start: 2,
                ..duplicate
            },
        ];

        let (filtered, ranges) =
            append_rows_not_seen(&rows, &sources, &mut SourceCoverage::default());

        assert_eq!(
            filtered
                .iter()
                .map(|row| row.get("id").and_then(Value::as_str).unwrap_or_default())
                .collect::<Vec<_>>(),
            vec!["row_1", "row_2"]
        );
        assert_eq!(
            ranges,
            vec![SourceRange::from_source(&sources[0].source).unwrap()]
        );
    }

    #[test]
    fn append_rows_not_seen_filters_replay_with_a_new_job_id() {
        let rows = vec![row("row_1"), row("row_2")];
        let first = pending_source("job_1", "payload_sha", 0, 2, 0);
        let replay = pending_source("job_2", "payload_sha", 0, 2, 0);
        let mut coverage = SourceCoverage::default();
        coverage.insert(SourceRange::from_source(&first.source).unwrap());

        let (filtered, ranges) = append_rows_not_seen(&rows, &[replay], &mut coverage);

        assert!(filtered.is_empty());
        assert!(ranges.is_empty());
    }

    #[test]
    fn append_rows_not_seen_crops_partially_committed_source_range() {
        let rows = (0..2_000)
            .map(|index| row(&format!("row_{index}")))
            .collect::<Vec<_>>();
        let replay = pending_source("job_2", "payload_sha", 0, 2_000, 0);
        let mut coverage = SourceCoverage::default();
        coverage.insert(SourceRange::new("payload_sha".to_string(), 0, 1_000).unwrap());

        let (filtered, ranges) = append_rows_not_seen(&rows, &[replay], &mut coverage);

        assert_eq!(filtered.len(), 1_000);
        assert_eq!(
            filtered[0].get("id").and_then(Value::as_str),
            Some("row_1000")
        );
        assert_eq!(
            ranges,
            vec![SourceRange::new("payload_sha".to_string(), 1_000, 1_000).unwrap()]
        );
    }

    #[test]
    fn source_ranges_must_cover_every_row() {
        let incomplete = vec![AppendSource {
            job_id: "job_1".to_string(),
            idempotency_key: "payload_sha".to_string(),
            first_record_index: 0,
            record_count: 1,
        }];

        assert!(validate_sources_cover_rows(&incomplete, 2)
            .unwrap_err()
            .to_string()
            .contains("must cover every row exactly"));
        assert!(validate_sources_cover_rows(&[], 2).is_ok());
    }

    #[test]
    fn summary_rows_keep_the_highest_explicit_version_per_natural_key() {
        let rows = vec![
            summary_row("project_1", "trace_1", 2, 20, "new"),
            summary_row("project_1", "trace_1", 1, 10, "old"),
            summary_row("project_2", "trace_1", 1, 10, "other-project"),
        ];

        let latest = latest_summary_rows_by_key(&rows, &["project_id", "trace_id"]).unwrap();

        assert_eq!(latest.len(), 2);
        assert_eq!(
            latest
                .iter()
                .find(|row| row.get("project_id") == Some(&Value::from("project_1")))
                .and_then(|row| row.get("name"))
                .and_then(Value::as_str),
            Some("new")
        );
        assert_eq!(
            latest
                .iter()
                .find(|row| row.get("project_id") == Some(&Value::from("project_2")))
                .and_then(|row| row.get("name"))
                .and_then(Value::as_str),
            Some("other-project")
        );
    }

    #[test]
    fn summary_coalescing_persists_source_markers_for_superseded_rows() {
        let rows = vec![
            summary_row("project_1", "trace_1", 1, 10, "old"),
            summary_row("project_1", "trace_1", 2, 20, "new"),
        ];
        let sources = vec![
            pending_source("job_1", "summary_1", 0, 1, 0),
            pending_source("job_2", "summary_2", 0, 1, 1),
        ];
        let (accepted, ranges) =
            append_rows_not_seen(&rows, &sources, &mut SourceCoverage::default());

        let latest = latest_summary_rows_by_key(&accepted, &["project_id", "trace_id"]).unwrap();

        assert_eq!(latest.len(), 1);
        assert_eq!(latest[0].get("name").and_then(Value::as_str), Some("new"));
        assert_eq!(ranges.len(), 2);
    }

    #[test]
    fn summary_rows_require_natural_key_and_version_fields() {
        let missing_key = Row::from([
            ("updated_at".to_string(), Value::from(2)),
            ("last_ingested_at".to_string(), Value::from(2)),
        ]);
        let missing_version = Row::from([
            ("project_id".to_string(), Value::from("project_1")),
            ("trace_id".to_string(), Value::from("trace_1")),
        ]);

        assert!(
            latest_summary_rows_by_key(&[missing_key], &["project_id", "trace_id"])
                .unwrap_err()
                .to_string()
                .contains("project_id")
        );
        assert!(
            latest_summary_rows_by_key(&[missing_version], &["project_id", "trace_id"])
                .unwrap_err()
                .to_string()
                .contains("updated_at")
        );
    }

    fn row(id: &str) -> Row {
        Row::from([("id".to_string(), Value::from(id))])
    }

    fn pending_source(
        job_id: &str,
        idempotency_key: &str,
        first_record_index: usize,
        record_count: usize,
        row_start: usize,
    ) -> PendingAppendSource {
        PendingAppendSource {
            source: AppendSource {
                job_id: job_id.to_string(),
                idempotency_key: idempotency_key.to_string(),
                first_record_index,
                record_count,
            },
            row_start,
        }
    }

    fn summary_row(
        project_id: &str,
        trace_id: &str,
        updated_at: i64,
        last_ingested_at: i64,
        name: &str,
    ) -> Row {
        Row::from([
            ("project_id".to_string(), Value::from(project_id)),
            ("trace_id".to_string(), Value::from(trace_id)),
            ("updated_at".to_string(), Value::from(updated_at)),
            (
                "last_ingested_at".to_string(),
                Value::from(last_ingested_at),
            ),
            ("name".to_string(), Value::from(name)),
        ])
    }
}
