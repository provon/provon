use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) type Row = HashMap<String, Value>;

#[derive(Debug, Deserialize)]
pub(crate) struct AppendRequest {
    #[serde(rename = "organizationId")]
    pub(crate) organization_id: String,
    pub(crate) rows: AppendRows,
    #[serde(default)]
    pub(crate) sources: Vec<AppendSource>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct AppendSource {
    #[serde(rename = "jobId")]
    pub(crate) job_id: String,
    #[serde(rename = "idempotencyKey")]
    pub(crate) idempotency_key: String,
    #[serde(rename = "firstRecordIndex")]
    pub(crate) first_record_index: usize,
    #[serde(rename = "recordCount")]
    pub(crate) record_count: usize,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AppendRows {
    pub(crate) spans: Option<Vec<Row>>,
    pub(crate) logs: Option<Vec<Row>>,
    pub(crate) metrics: Option<Vec<Row>>,
    #[serde(rename = "traceSummaries")]
    pub(crate) trace_summaries: Option<Vec<Row>>,
    #[serde(rename = "usageFacts")]
    pub(crate) usage_facts: Option<Vec<Row>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct AppendResponse {
    #[serde(rename = "rowsAppended")]
    pub(crate) rows_appended: usize,
}

#[derive(Debug, Deserialize)]
pub(crate) struct RetentionDeleteRequest {
    pub(crate) table: String,
    #[serde(rename = "cutoffDate")]
    pub(crate) cutoff_date: String,
    #[serde(rename = "maxFiles")]
    pub(crate) max_files: usize,
}

#[derive(Debug, Serialize)]
pub(crate) struct RetentionDeleteResponse {
    #[serde(rename = "rowsAffected")]
    pub(crate) rows_affected: usize,
    pub(crate) maintenance: RetentionMaintenanceStats,
}

#[derive(Debug, Serialize)]
pub(crate) struct RetentionMaintenanceStats {
    #[serde(rename = "icebergDataFilesDeleted")]
    pub(crate) iceberg_data_files_deleted: usize,
    #[serde(rename = "icebergRowsDeleted")]
    pub(crate) iceberg_rows_deleted: usize,
    #[serde(rename = "icebergManifestFilesWritten")]
    pub(crate) iceberg_manifest_files_written: usize,
    #[serde(rename = "icebergSnapshotsCommitted")]
    pub(crate) iceberg_snapshots_committed: usize,
    #[serde(rename = "icebergFileDeleteLimitReached")]
    pub(crate) iceberg_file_delete_limit_reached: usize,
}
