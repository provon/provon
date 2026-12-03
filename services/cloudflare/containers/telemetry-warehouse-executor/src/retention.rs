use anyhow::{anyhow, Context, Result};
use iceberg::expr::{Predicate, Reference};
use iceberg::spec::Datum;

use crate::manifests::{table_manifest_for_identifier, TableManifest};
use crate::state::AppState;
use crate::storage::{cache_table, delete_matching_data_files, load_table_if_exists};
use crate::time::{normalized_event_date, utc_day_start_millis};
use crate::types::{RetentionDeleteRequest, RetentionDeleteResponse, RetentionMaintenanceStats};

pub(crate) async fn execute_retention_delete(
    state: &AppState,
    request: RetentionDeleteRequest,
) -> Result<RetentionDeleteResponse> {
    if request.max_files == 0 {
        return Err(anyhow!("retention maxFiles must be greater than zero"));
    }
    let table_name = request.table.trim().to_string();
    let manifest = table_manifest_for_identifier(&table_name)?;
    let partitioned_by_event_date = manifest
        .columns
        .iter()
        .any(|column| column.name == "event_date");
    // `usage_facts` partition its UTC day through `occurred_at`; every other
    // warehouse table keeps the stored `event_date` partition column.
    let partitioned_by_occurred_at = manifest.name == "usage_facts"
        && manifest
            .columns
            .iter()
            .any(|column| column.name == "occurred_at");
    if !partitioned_by_event_date && !partitioned_by_occurred_at {
        return Err(anyhow!(
            "retention requires a partitioned event-date column"
        ));
    }
    let runtime = state.cache.table_runtime(&table_name).await;
    let _guard = runtime.mutation_lock.lock().await;
    let Some(table) = load_table_if_exists(state, &table_name, &runtime).await? else {
        return Ok(retention_delete_response(0, 0, 0, 0, false));
    };
    let predicate = retention_delete_predicate(&request, manifest)?;
    let result = delete_matching_data_files(state, &table, predicate, request.max_files).await?;
    if let Some(updated_table) = result.updated_table {
        cache_table(&runtime, updated_table).await;
    }
    Ok(retention_delete_response(
        result.rows_affected,
        result.data_files_deleted,
        result.manifest_files_written,
        result.snapshot_commits,
        result.file_delete_limit_reached,
    ))
}

fn retention_delete_predicate(
    request: &RetentionDeleteRequest,
    manifest: &TableManifest,
) -> Result<Predicate> {
    let cutoff_date = normalized_event_date(Some(request.cutoff_date.as_str()))
        .context("invalid retention cutoffDate")?;
    if manifest.name == "usage_facts" {
        // Files are one UTC day each, so delete whole days strictly before the
        // cutoff by comparing against the last millisecond of the prior day.
        let cutoff_day_start =
            utc_day_start_millis(cutoff_date.as_str()).context("invalid retention cutoffDate")?;
        return Ok(
            Reference::new("occurred_at").less_than_or_equal_to(Datum::long(cutoff_day_start - 1))
        );
    }
    Ok(Reference::new("event_date").less_than(Datum::string(cutoff_date.as_str())))
}

fn retention_delete_response(
    rows_affected: usize,
    data_files_deleted: usize,
    manifest_files_written: usize,
    snapshot_commits: usize,
    file_delete_limit_reached: bool,
) -> RetentionDeleteResponse {
    RetentionDeleteResponse {
        rows_affected,
        maintenance: RetentionMaintenanceStats {
            iceberg_data_files_deleted: data_files_deleted,
            iceberg_rows_deleted: rows_affected,
            iceberg_manifest_files_written: manifest_files_written,
            iceberg_snapshots_committed: snapshot_commits,
            iceberg_file_delete_limit_reached: if file_delete_limit_reached { 1 } else { 0 },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_file_delete_maintenance_stats() {
        let response = retention_delete_response(42, 3, 2, 1, true);

        assert_eq!(response.rows_affected, 42);
        assert_eq!(response.maintenance.iceberg_data_files_deleted, 3);
        assert_eq!(response.maintenance.iceberg_rows_deleted, 42);
        assert_eq!(response.maintenance.iceberg_manifest_files_written, 2);
        assert_eq!(response.maintenance.iceberg_snapshots_committed, 1);
        assert_eq!(response.maintenance.iceberg_file_delete_limit_reached, 1);
    }

    #[test]
    fn builds_cutoff_predicate_without_project_filter() {
        let request = RetentionDeleteRequest {
            table: "org_abc.spans".to_string(),
            cutoff_date: "2026-01-01".to_string(),
            max_files: 100,
        };

        assert!(retention_delete_predicate(
            &request,
            table_manifest_for_identifier("org_abc.spans").unwrap()
        )
        .is_ok());
        assert!(retention_delete_predicate(
            &request,
            table_manifest_for_identifier("org_abc.usage_facts").unwrap()
        )
        .is_ok());
    }
}
