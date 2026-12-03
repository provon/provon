use std::collections::{BTreeMap, HashMap};
use std::env;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context, Result};
use arrow_array::{ArrayRef, BooleanArray, Float64Array, Int64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema as ArrowSchema};
use futures::TryStreamExt;
use iceberg::expr::Predicate;
use iceberg::spec::{
    DataContentType, DataFile, DataFileBuilder, DataFileFormat, FormatVersion, Literal,
    ManifestFile, ManifestList, ManifestListWriter, ManifestWriterBuilder, NestedField, Operation,
    PartitionKey, PartitionSpec, Schema, Snapshot, SnapshotReference, SnapshotRetention, Struct,
    Summary, Transform, MAIN_BRANCH,
};
use iceberg::table::Table;
use iceberg::transaction::{ApplyTransactionAction, Transaction};
use iceberg::writer::base_writer::data_file_writer::DataFileWriterBuilder;
use iceberg::writer::file_writer::location_generator::{
    DefaultFileNameGenerator, DefaultLocationGenerator,
};
use iceberg::writer::file_writer::rolling_writer::RollingFileWriterBuilder;
use iceberg::writer::file_writer::ParquetWriterBuilder;
use iceberg::writer::{IcebergWriter, IcebergWriterBuilder};
use iceberg::{Catalog, NamespaceIdent, TableCreation, TableIdent, TableRequirement, TableUpdate};
use parquet::file::properties::{EnabledStatistics, WriterProperties};
use parquet::schema::types::ColumnPath;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::idempotency::{source_range_snapshot_properties, SourceRange};
use crate::manifests::{Column, ColumnKind, TableManifest};
use crate::state::{AppState, TableRuntime};
use crate::time::normalized_event_date;
use crate::types::Row;
use crate::values::{json_f64, json_i64, json_string};

const PARQUET_FIELD_ID_META_KEY: &str = "PARQUET:field_id";
/// One UTC day in milliseconds: the truncate width that partitions
/// `usage_facts` by `occurred_at` without storing a derived date column.
const EVENT_DAY_MILLIS: i64 = 86_400_000;
static FILE_NAME_COUNTER: AtomicU64 = AtomicU64::new(0);

pub(crate) struct DeleteDataFilesResult {
    pub(crate) rows_affected: usize,
    pub(crate) data_files_deleted: usize,
    pub(crate) manifest_files_written: usize,
    pub(crate) snapshot_commits: usize,
    pub(crate) file_delete_limit_reached: bool,
    pub(crate) updated_table: Option<Table>,
}

pub(crate) async fn load_table_if_exists(
    state: &AppState,
    table_name: &str,
    runtime: &TableRuntime,
) -> Result<Option<Table>> {
    if let Some(table) = runtime.table.read().await.clone() {
        return Ok(Some((*table).clone()));
    }
    let ident = table_ident(table_name)?;
    if !state.catalog.table_exists(&ident).await? {
        return Ok(None);
    }
    let table = state.catalog.load_table(&ident).await?;
    cache_table(runtime, table.clone()).await;
    Ok(Some(table))
}

pub(crate) async fn delete_matching_data_files(
    state: &AppState,
    table: &Table,
    predicate: Predicate,
    max_files: usize,
) -> Result<DeleteDataFilesResult> {
    let delete_entries = retention_delete_entries(table, predicate, max_files).await?;
    if delete_entries.entries.is_empty() {
        return Ok(DeleteDataFilesResult {
            rows_affected: 0,
            data_files_deleted: 0,
            manifest_files_written: 0,
            snapshot_commits: 0,
            file_delete_limit_reached: delete_entries.limit_reached,
            updated_table: None,
        });
    }

    let snapshot_id = unique_snapshot_id(table);
    let delete_manifest =
        write_data_file_delete_manifest(table, snapshot_id, &delete_entries.entries).await?;
    let existing_manifests = current_snapshot_manifests(table).await?;
    let manifest_list_path = write_manifest_list(
        table,
        snapshot_id,
        [delete_manifest.clone()]
            .into_iter()
            .chain(existing_manifests),
        "provon-retention",
    )
    .await?;
    let rows_affected = delete_entries
        .entries
        .iter()
        .map(|entry| entry.data_file.record_count() as usize)
        .sum::<usize>();
    let snapshot = retention_delete_snapshot(
        table,
        snapshot_id,
        manifest_list_path,
        &delete_entries.entries,
    );
    commit_table_snapshot(table, snapshot_id, snapshot).await?;
    let updated_table = state.catalog.load_table(table.identifier()).await?;

    Ok(DeleteDataFilesResult {
        rows_affected,
        data_files_deleted: delete_entries.entries.len(),
        manifest_files_written: 2,
        snapshot_commits: 1,
        file_delete_limit_reached: delete_entries.limit_reached,
        updated_table: Some(updated_table),
    })
}

struct RetentionDeleteEntries {
    entries: Vec<RetentionDeleteEntry>,
    limit_reached: bool,
}

struct RetentionDeleteEntry {
    data_file: DataFile,
    sequence_number: i64,
    file_sequence_number: Option<i64>,
}

async fn retention_delete_entries(
    table: &Table,
    predicate: Predicate,
    max_files: usize,
) -> Result<RetentionDeleteEntries> {
    let scan = table.scan().with_filter(predicate).select_empty().build()?;
    let mut stream = scan.plan_files().await?;
    let mut entries = Vec::new();
    let mut limit_reached = false;

    while let Some(task) = stream.try_next().await? {
        if entries.len() >= max_files {
            limit_reached = true;
            break;
        }
        let data_file = DataFileBuilder::default()
            .content(DataContentType::Data)
            .file_path(task.data_file_path().to_string())
            .file_format(task.data_file_format())
            .partition(task.partition().cloned().unwrap_or_else(Struct::empty))
            .partition_spec_id(
                task.partition_spec()
                    .map(|spec| spec.spec_id())
                    .unwrap_or(0),
            )
            .record_count(task.record_count().unwrap_or(0))
            .file_size_in_bytes(task.file_size_in_bytes())
            .build()?;
        let sequence_number = task.data_sequence_number().unwrap_or(0);
        entries.push(RetentionDeleteEntry {
            data_file,
            sequence_number,
            file_sequence_number: Some(sequence_number),
        });
    }

    Ok(RetentionDeleteEntries {
        entries,
        limit_reached,
    })
}

async fn current_snapshot_manifests(table: &Table) -> Result<Vec<ManifestFile>> {
    let Some(snapshot) = table.metadata().current_snapshot() else {
        return Ok(Vec::new());
    };
    let bytes = table
        .file_io()
        .new_input(snapshot.manifest_list())?
        .read()
        .await?;
    Ok(
        ManifestList::parse_with_version(&bytes, table.metadata().format_version())?
            .entries()
            .to_vec(),
    )
}

async fn write_data_file_delete_manifest(
    table: &Table,
    snapshot_id: i64,
    delete_entries: &[RetentionDeleteEntry],
) -> Result<ManifestFile> {
    let mut writer = retention_manifest_writer(table, snapshot_id)?;
    for entry in delete_entries {
        writer.add_delete_file(
            entry.data_file.clone(),
            entry.sequence_number,
            entry.file_sequence_number,
        )?;
    }
    writer.write_manifest_file().await.map_err(Into::into)
}

fn retention_manifest_writer(
    table: &Table,
    snapshot_id: i64,
) -> Result<iceberg::spec::ManifestWriter> {
    let output = table.file_io().new_output(format!(
        "{}/metadata/{}.{}",
        table.metadata().location(),
        unique_file_prefix("provon-retention-delete"),
        DataFileFormat::Avro
    ))?;
    let builder = ManifestWriterBuilder::new(
        output,
        Some(snapshot_id),
        table.metadata().current_schema().clone(),
        table.metadata().default_partition_spec().as_ref().clone(),
    );
    Ok(match table.metadata().format_version() {
        FormatVersion::V1 => builder.build_v1(),
        FormatVersion::V2 | FormatVersion::V3 => builder.build_v2_data(),
    })
}

async fn write_manifest_list(
    table: &Table,
    snapshot_id: i64,
    manifests: impl IntoIterator<Item = ManifestFile>,
    label: &str,
) -> Result<String> {
    let path = format!(
        "{}/metadata/snap-{}-{}.{}",
        table.metadata().location(),
        snapshot_id,
        unique_file_prefix(label),
        DataFileFormat::Avro
    );
    let output = table.file_io().new_output(path.clone())?;
    let manifest_list_writer = output.writer().await?;
    let mut writer = match table.metadata().format_version() {
        FormatVersion::V1 => ManifestListWriter::v1(
            manifest_list_writer,
            snapshot_id,
            table.metadata().current_snapshot_id(),
        ),
        FormatVersion::V2 | FormatVersion::V3 => ManifestListWriter::v2(
            manifest_list_writer,
            snapshot_id,
            table.metadata().current_snapshot_id(),
            table.metadata().next_sequence_number(),
        ),
    };
    writer.add_manifests(manifests.into_iter())?;
    writer.close().await?;
    Ok(path)
}

fn retention_delete_snapshot(
    table: &Table,
    snapshot_id: i64,
    manifest_list_path: String,
    delete_entries: &[RetentionDeleteEntry],
) -> Snapshot {
    let deleted_files = delete_entries.len();
    let deleted_rows = delete_entries
        .iter()
        .map(|entry| entry.data_file.record_count())
        .sum::<u64>();
    let summary = Summary {
        operation: Operation::Delete,
        additional_properties: HashMap::from([
            ("deleted-data-files".to_string(), deleted_files.to_string()),
            ("deleted-records".to_string(), deleted_rows.to_string()),
        ]),
    };
    Snapshot::builder()
        .with_manifest_list(manifest_list_path)
        .with_snapshot_id(snapshot_id)
        .with_parent_snapshot_id(table.metadata().current_snapshot_id())
        .with_sequence_number(table.metadata().next_sequence_number())
        .with_summary(summary)
        .with_schema_id(table.metadata().current_schema_id())
        .with_timestamp_ms(current_time_ms())
        .build()
}

async fn commit_table_snapshot(table: &Table, snapshot_id: i64, snapshot: Snapshot) -> Result<()> {
    let config = RestCommitConfig::load().context("load REST catalog commit config")?;
    let endpoint = config.table_endpoint(table).await?;
    let request = CommitTableRequest {
        requirements: vec![
            TableRequirement::UuidMatch {
                uuid: table.metadata().uuid(),
            },
            TableRequirement::RefSnapshotIdMatch {
                r#ref: MAIN_BRANCH.to_string(),
                snapshot_id: table.metadata().current_snapshot_id(),
            },
        ],
        updates: vec![
            TableUpdate::AddSnapshot { snapshot },
            TableUpdate::SetSnapshotRef {
                ref_name: MAIN_BRANCH.to_string(),
                reference: SnapshotReference::new(
                    snapshot_id,
                    SnapshotRetention::branch(None, None, None),
                ),
            },
        ],
    };
    config.post_commit(endpoint, &request).await
}

#[derive(Serialize)]
struct CommitTableRequest {
    requirements: Vec<TableRequirement>,
    updates: Vec<TableUpdate>,
}

#[derive(Deserialize)]
struct CatalogConfigResponse {
    #[serde(default)]
    defaults: HashMap<String, String>,
    #[serde(default)]
    overrides: HashMap<String, String>,
}

struct RestCommitConfig {
    uri: String,
    warehouse: String,
    token: String,
}

impl RestCommitConfig {
    fn load() -> Result<Self> {
        Ok(Self {
            uri: required_env("PROVON_BASIN_CATALOG_URI")?,
            warehouse: required_env("PROVON_BASIN_CATALOG_WAREHOUSE")?,
            token: required_env("PROVON_BASIN_CATALOG_TOKEN")?,
        })
    }

    async fn table_endpoint(&self, table: &Table) -> Result<String> {
        let prefix = self.catalog_prefix().await?;
        let ident = table.identifier();
        let namespace = ident.namespace.to_url_string();
        let table_name = ident.name.as_str();
        Ok(join_url_parts(
            self.uri.trim_end_matches('/'),
            [
                "v1",
                prefix.as_deref().unwrap_or(""),
                "namespaces",
                &namespace,
                "tables",
                table_name,
            ]
            .into_iter()
            .filter(|part| !part.is_empty()),
        ))
    }

    async fn catalog_prefix(&self) -> Result<Option<String>> {
        let url = format!("{}/v1/config", self.uri.trim_end_matches('/'));
        let response = self
            .client()
            .get(url)
            .bearer_auth(&self.token)
            .query(&[("warehouse", self.warehouse.as_str())])
            .send()
            .await?;
        if !response.status().is_success() {
            return Err(anyhow!(
                "REST catalog config failed: {} {}",
                response.status(),
                response.text().await.unwrap_or_default()
            ));
        }
        let mut payload = response.json::<CatalogConfigResponse>().await?;
        payload.defaults.extend(payload.overrides);
        Ok(payload
            .defaults
            .remove("prefix")
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty()))
    }

    async fn post_commit(&self, endpoint: String, request: &CommitTableRequest) -> Result<()> {
        let response = self
            .client()
            .post(endpoint)
            .bearer_auth(&self.token)
            .json(request)
            .send()
            .await?;
        if response.status().is_success() {
            return Ok(());
        }
        Err(anyhow!(
            "REST catalog table commit failed: {} {}",
            response.status(),
            response.text().await.unwrap_or_default()
        ))
    }

    fn client(&self) -> reqwest::Client {
        reqwest::Client::new()
    }
}

fn required_env(name: &str) -> Result<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("missing required env: {name}"))
}

fn join_url_parts<'a>(base: &str, parts: impl IntoIterator<Item = &'a str>) -> String {
    parts.into_iter().fold(base.to_string(), |mut url, part| {
        url.push('/');
        url.push_str(part.trim_matches('/'));
        url
    })
}

fn unique_snapshot_id(table: &Table) -> i64 {
    let counter = FILE_NAME_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut snapshot_id =
        ((current_time_ms() as u64) ^ counter ^ (std::process::id() as u64)) as i64 & i64::MAX;
    while table
        .metadata()
        .snapshots()
        .any(|snapshot| snapshot.snapshot_id() == snapshot_id)
    {
        snapshot_id = snapshot_id.saturating_add(1);
    }
    snapshot_id
}

pub(crate) async fn ensure_table(
    state: &AppState,
    namespace: &str,
    manifest: &TableManifest,
    runtime: &TableRuntime,
) -> Result<Table> {
    if let Some(table) = runtime.table.read().await.clone() {
        return Ok((*table).clone());
    }

    let namespace_ident = NamespaceIdent::from_vec(vec![namespace.to_string()])?;
    ensure_namespace(state, namespace, &namespace_ident).await?;

    let ident = TableIdent::new(namespace_ident, manifest.name.to_string());
    let table = match state.catalog.load_table(&ident).await {
        Ok(table) => table,
        Err(_) => {
            let schema = cached_iceberg_schema(state, manifest).await?;
            let properties =
                HashMap::from([("write.format.default".to_string(), "parquet".to_string())]);
            let builder = TableCreation::builder()
                .name(manifest.name.to_string())
                .schema(schema.clone())
                .properties(properties)
                .format_version(FormatVersion::V2);
            let creation = match partition_spec_for(manifest, &schema)? {
                Some(spec) => builder.partition_spec(spec.into_unbound()).build(),
                None => builder.build(),
            };
            state
                .catalog
                .create_table(ident.namespace(), creation)
                .await
                .with_context(|| {
                    format!(
                        "failed to create Iceberg table {namespace}.{}",
                        manifest.name
                    )
                })?
        }
    };
    let table = evolve_table_schema(state, table, manifest).await?;
    cache_table(runtime, table.clone()).await;
    Ok(table)
}

async fn evolve_table_schema(
    state: &AppState,
    table: Table,
    manifest: &TableManifest,
) -> Result<Table> {
    let current = table.metadata().current_schema();
    let expected = cached_iceberg_schema(state, manifest).await?;
    if is_bootstrap_table(&table) {
        // Bootstrap phase (initial schema, no snapshot history): the catalog owns
        // initial field-id assignment and Iceberg permits id re-assignment at table
        // creation. Validate structural compatibility (name/type/nullability) but do
        // NOT require id equality and do NOT emit an AddSchema commit. The
        // catalog-returned current schema stays canonical; the Parquet writer reads
        // its ids from `table.metadata().current_schema()`, so data files always
        // carry the same ids as the persisted metadata.
        bootstrap_align(current, &expected)?;
        return Ok(table);
    }
    // Evolution phase (prior schema/snapshot exists): existing fields keep their
    // persisted ids strictly; mismatched ids/types/nullability are rejected rather
    // than reconciled by name. New columns are added only when safe.
    let Some(schema) = extended_iceberg_schema(current, &expected)? else {
        return Ok(table);
    };
    let config = RestCommitConfig::load()?;
    let request = CommitTableRequest {
        requirements: vec![
            TableRequirement::UuidMatch {
                uuid: table.metadata().uuid(),
            },
            TableRequirement::CurrentSchemaIdMatch {
                current_schema_id: table.metadata().current_schema_id(),
            },
        ],
        updates: vec![
            TableUpdate::AddSchema { schema },
            TableUpdate::SetCurrentSchema { schema_id: -1 },
        ],
    };
    config
        .post_commit(config.table_endpoint(&table).await?, &request)
        .await?;
    Ok(state.catalog.load_table(table.identifier()).await?)
}

/// A table is in its bootstrap phase when it has no committed snapshot history and
/// only its initial schema exists. This is the only phase where catalog-assigned
/// field ids are adopted without an id-equality requirement.
fn is_bootstrap_table(table: &Table) -> bool {
    table.metadata().current_snapshot().is_none() && table.metadata().schemas_iter().count() <= 1
}

/// Validate that the materialized bootstrap schema matches the manifest contract in
/// name, data type and nullability. Field ids are intentionally not compared:
/// creation-time ids are assigned by the catalog and become the canonical ids used
/// for writes. Any real structural incompatibility still fails loudly.
fn bootstrap_align(current: &Schema, expected: &Schema) -> Result<()> {
    for expected_field in expected.as_struct().fields() {
        let Some(existing) = current.field_by_name(expected_field.name.as_str()) else {
            return Err(anyhow!(
                "bootstrap table schema is missing expected column {}",
                expected_field.name
            ));
        };
        if existing.field_type != expected_field.field_type
            || existing.required != expected_field.required
        {
            return Err(anyhow!(
                "bootstrap column {} has incompatible type or nullability (current required={}, type={:?}; expected required={}, type={:?})",
                expected_field.name,
                existing.required,
                existing.field_type,
                expected_field.required,
                expected_field.field_type
            ));
        }
    }
    for existing in current.as_struct().fields() {
        if expected.field_by_name(existing.name.as_str()).is_none() {
            return Err(anyhow!(
                "bootstrap table schema contains unexpected column {}",
                existing.name
            ));
        }
    }
    Ok(())
}

/// Evolution-phase reconciliation after a snapshot already exists. The persisted
/// `current` schema is the sole authority for existing field identities: stable
/// field ids are preserved verbatim into the emitted candidate, and the manifest
/// (create contract) contributes only logical name/type/nullability expectations.
///
/// - Existing field: validate persisted type and required (nullability); never
///   overwrite a persisted id with a manifest-declared constant.
/// - Missing manifest column: only a nullable column may be added; its id is the
///   current high-water mark plus one and never reuses a retired id.
/// - When nothing structural changed, return `None` so repeated appends do not
///   emit a redundant `AddSchema` commit that could reassign ids.
fn extended_iceberg_schema(current: &Schema, expected: &Schema) -> Result<Option<Schema>> {
    let current_fields = current.as_struct().fields();
    let mut high_water: i32 = current_fields
        .iter()
        .map(|field| field.id)
        .max()
        .unwrap_or(0);
    let mut emitted: Vec<Arc<NestedField>> = Vec::new();
    let mut changed = false;

    for expected_field in expected.as_struct().fields() {
        if let Some(existing) = current.field_by_name(&expected_field.name) {
            if existing.field_type != expected_field.field_type
                || existing.required != expected_field.required
            {
                return Err(anyhow!(
                    "Iceberg column {} has incompatible persisted type or nullability (persisted required={}, type={:?}; manifest required={}, type={:?})",
                    expected_field.name,
                    existing.required,
                    existing.field_type,
                    expected_field.required,
                    expected_field.field_type
                ));
            }
            // Canonical identity = persisted id; drop the manifest-declared id.
            emitted.push(existing.clone());
        } else {
            if expected_field.required {
                return Err(anyhow!(
                    "Iceberg column {} cannot be added as required; evolution columns must be nullable",
                    expected_field.name
                ));
            }
            // The manifest declares no persistent id: create-contract slot ids are
            // not authoritative here. New columns are numbered monotonically above
            // the persisted high-water mark, so an older retired id is never reused.
            high_water += 1;
            let assigned_id = high_water;
            emitted.push(Arc::new(NestedField::new(
                assigned_id,
                expected_field.name.clone(),
                *expected_field.field_type.clone(),
                expected_field.required,
            )));
            changed = true;
        }
    }

    if !changed {
        // No new columns; existing identities are already canonical. Emit no
        // schema commit so repeated stable appends stay idempotent.
        return Ok(None);
    }

    let candidate = Schema::builder().with_fields(emitted).build()?;
    Ok(Some(candidate))
}

async fn ensure_namespace(
    state: &AppState,
    namespace: &str,
    namespace_ident: &NamespaceIdent,
) -> Result<()> {
    if state.cache.namespace_is_cached(namespace).await {
        return Ok(());
    }
    let _guard = state.cache.namespace_lock.lock().await;
    if state.cache.namespace_is_cached(namespace).await {
        return Ok(());
    }
    if !state.catalog.namespace_exists(namespace_ident).await? {
        state
            .catalog
            .create_namespace(namespace_ident, HashMap::new())
            .await?;
    }
    state.cache.remember_namespace(namespace).await;
    Ok(())
}

async fn cached_iceberg_schema(state: &AppState, manifest: &TableManifest) -> Result<Schema> {
    if let Some(schema) = state.cache.schemas.read().await.get(manifest.name).cloned() {
        return Ok(schema);
    }
    let schema = iceberg_schema(manifest)?;
    state
        .cache
        .schemas
        .write()
        .await
        .insert(manifest.name, schema.clone());
    Ok(schema)
}

fn partition_spec_for(manifest: &TableManifest, schema: &Schema) -> Result<Option<PartitionSpec>> {
    let builder = PartitionSpec::builder(Arc::new(schema.clone()));
    if manifest_has_column(manifest, "event_date") {
        return Ok(Some(
            builder
                .add_partition_field("event_date", "event_date", Transform::Identity)?
                .build()?,
        ));
    }
    // `usage_facts` keeps only the exact business timestamp. Grouping by UTC day
    // is a partition transform, not a stored duplicate column.
    if manifest.name == "usage_facts" {
        return Ok(Some(
            builder
                .add_partition_field(
                    "occurred_at",
                    "occurred_at_day",
                    Transform::Truncate(EVENT_DAY_MILLIS as u32),
                )?
                .build()?,
        ));
    }
    Ok(None)
}

fn manifest_has_column(manifest: &TableManifest, name: &str) -> bool {
    manifest.columns.iter().any(|column| column.name == name)
}

pub(crate) fn table_cache_key(namespace: &str, table_name: &str) -> String {
    format!("{namespace}.{table_name}")
}

pub(crate) async fn cache_table(runtime: &TableRuntime, table: Table) {
    *runtime.table.write().await = Some(Arc::new(table));
}

pub(crate) async fn invalidate_cached_table(runtime: &TableRuntime) {
    *runtime.table.write().await = None;
    *runtime.append_source_coverage.write().await = None;
}

pub(crate) async fn append_rows_to_table(
    state: &AppState,
    table: &Table,
    manifest: &TableManifest,
    rows: &[Row],
    source_ranges: &[SourceRange],
) -> Result<Table> {
    let data_files = if manifest_has_column(manifest, "event_date") {
        let mut data_files = Vec::new();
        for (event_date, partition_rows) in event_date_row_groups(rows)? {
            data_files.extend(
                write_rows_to_data_files(
                    table,
                    manifest,
                    &partition_rows,
                    Some(Struct::from_iter([Some(Literal::string(event_date))])),
                )
                .await?,
            );
        }
        data_files
    } else if manifest.name == "usage_facts" {
        let mut data_files = Vec::new();
        for (day_start_ms, partition_rows) in usage_day_row_groups(rows)? {
            data_files.extend(
                write_rows_to_data_files(
                    table,
                    manifest,
                    &partition_rows,
                    Some(Struct::from_iter([Some(Literal::long(day_start_ms))])),
                )
                .await?,
            );
        }
        data_files
    } else {
        let row_refs = rows.iter().collect::<Vec<_>>();
        write_rows_to_data_files(table, manifest, &row_refs, None).await?
    };
    let tx = Transaction::new(table);
    let tx = tx
        .fast_append()
        .set_snapshot_properties(source_range_snapshot_properties(source_ranges))
        .add_data_files(data_files)
        .apply(tx)?;
    Ok(tx.commit(state.catalog.as_ref()).await?)
}

async fn write_rows_to_data_files(
    table: &Table,
    manifest: &TableManifest,
    rows: &[&Row],
    partition_value: Option<Struct>,
) -> Result<Vec<DataFile>> {
    let persisted_ids = persisted_field_ids(table.metadata().current_schema());
    let batch = record_batch(manifest, rows, &persisted_ids)?;
    let location_generator = DefaultLocationGenerator::new(table.metadata())?;
    let file_name_generator =
        DefaultFileNameGenerator::new(unique_file_prefix("provon"), None, DataFileFormat::Parquet);
    let parquet_writer_builder = ParquetWriterBuilder::new(
        parquet_writer_properties(manifest),
        table.metadata().current_schema().clone(),
    );
    let rolling_writer_builder = RollingFileWriterBuilder::new_with_default_file_size(
        parquet_writer_builder,
        table.file_io().clone(),
        location_generator,
        file_name_generator,
    );
    let partition_key = partition_value.map(|value| {
        PartitionKey::new(
            table.metadata().default_partition_spec().as_ref().clone(),
            table.metadata().current_schema().clone(),
            value,
        )
    });
    let data_file_writer_builder = DataFileWriterBuilder::new(rolling_writer_builder);
    let mut writer = data_file_writer_builder.build(partition_key).await?;
    writer.write(batch).await?;
    writer.close().await.map_err(Into::into)
}

fn parquet_writer_properties(manifest: &TableManifest) -> WriterProperties {
    let mut builder = WriterProperties::builder();
    if manifest_has_column(manifest, "raw_span_json") {
        let path = ColumnPath::from("raw_span_json");
        builder = builder
            .set_column_dictionary_enabled(path.clone(), false)
            .set_column_statistics_enabled(path, EnabledStatistics::None);
    }
    builder.build()
}

fn event_date_row_groups(rows: &[Row]) -> Result<Vec<(String, Vec<&Row>)>> {
    let mut groups = BTreeMap::<String, Vec<&Row>>::new();
    for row in rows {
        let event_date = normalized_event_date(row.get("event_date").and_then(Value::as_str))
            .context("partitioned telemetry row is missing or has invalid event_date")?;
        groups.entry(event_date).or_default().push(row);
    }
    Ok(groups.into_iter().collect())
}

fn usage_day_row_groups(rows: &[Row]) -> Result<Vec<(i64, Vec<&Row>)>> {
    let mut groups = BTreeMap::<i64, Vec<&Row>>::new();
    for row in rows {
        let occurred_at = row
            .get("occurred_at")
            .and_then(Value::as_i64)
            .context("partitioned usage fact row is missing or has invalid occurred_at")?;
        let day_start_ms = occurred_at - occurred_at.rem_euclid(EVENT_DAY_MILLIS);
        groups.entry(day_start_ms).or_default().push(row);
    }
    Ok(groups.into_iter().collect())
}

fn unique_file_prefix(label: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let counter = FILE_NAME_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{label}-{nanos}-{}-{counter}", std::process::id())
}

fn current_time_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

/// Authoritative name -> field-id map taken from the persisted current schema.
/// The SDK writer resolves columns in `FieldMatchMode::Id`, so a row file must
/// carry these exact ids in Arrow metadata; a manifest column missing from the
/// persisted schema fails loudly instead of falling back to a positional id.
fn persisted_field_ids(schema: &Schema) -> HashMap<String, i32> {
    schema
        .as_struct()
        .fields()
        .iter()
        .map(|field| (field.name.to_string(), field.id))
        .collect()
}

/// Build the RecordBatch for a persisted Parquet file. Field ids come from the
/// catalog-returned current schema (canonical at both bootstrap and evolution);
/// manifest-declared create-request ids are never written into row files.
fn record_batch(
    manifest: &TableManifest,
    rows: &[&Row],
    persisted_ids: &HashMap<String, i32>,
) -> Result<RecordBatch> {
    let fields = manifest
        .columns
        .iter()
        .map(|column| {
            let field_id = persisted_ids.get(column.name).ok_or_else(|| {
                anyhow!(
                    "persisted current schema has no field id for manifest column {}",
                    column.name
                )
            })?;
            Ok(persisted_arrow_field(column, *field_id))
        })
        .collect::<Result<Vec<_>>>()?;
    let arrays = manifest
        .columns
        .iter()
        .map(|column| array_for_column(column, rows))
        .collect::<Result<Vec<_>>>()?;
    Ok(RecordBatch::try_new(
        Arc::new(ArrowSchema::new(fields)),
        arrays,
    )?)
}

fn array_for_column(column: &Column, rows: &[&Row]) -> Result<ArrayRef> {
    match column.kind {
        ColumnKind::Utf8 => Ok(Arc::new(StringArray::from(
            rows.iter()
                .map(|row| json_string(row.get(column.name)))
                .collect::<Vec<_>>(),
        ))),
        ColumnKind::Bool => Ok(Arc::new(BooleanArray::from(
            rows.iter()
                .map(|row| row.get(column.name).and_then(Value::as_bool))
                .collect::<Vec<_>>(),
        ))),
        ColumnKind::Int64 => Ok(Arc::new(Int64Array::from(
            rows.iter()
                .map(|row| row.get(column.name).and_then(json_i64))
                .collect::<Vec<_>>(),
        ))),
        ColumnKind::Float64 => Ok(Arc::new(Float64Array::from(
            rows.iter()
                .map(|row| row.get(column.name).and_then(json_f64))
                .collect::<Vec<_>>(),
        ))),
    }
}

fn iceberg_schema(manifest: &TableManifest) -> Result<Schema> {
    let fields = manifest
        .columns
        .iter()
        .enumerate()
        .map(|(index, column)| arrow_field(index, column))
        .collect::<Vec<_>>();
    Schema::try_from(&ArrowSchema::new(fields)).map_err(Into::into)
}

/// Declared ids for the create-table request only. The manifest describes a
/// logical column (name/type/nullability); the catalog owns the canonical dense
/// id assignment at create, and those returned ids flow to row files via
/// `persisted_*`. This helper must never be used to build persisted RecordBatches
/// and must not pin a persistent id constant for any column.
fn arrow_field(index: usize, column: &Column) -> Field {
    Field::new(column.name, arrow_type(column.kind), column.nullable).with_metadata(HashMap::from(
        [(
            PARQUET_FIELD_ID_META_KEY.to_string(),
            (index + 1).to_string(),
        )],
    ))
}

/// Arrow field for a persisted row file; the id is the catalog-returned canonical
/// id, identical at bootstrap and evolution so there is no legacy branch.
fn persisted_arrow_field(column: &Column, field_id: i32) -> Field {
    Field::new(column.name, arrow_type(column.kind), column.nullable).with_metadata(HashMap::from(
        [(PARQUET_FIELD_ID_META_KEY.to_string(), field_id.to_string())],
    ))
}

fn arrow_type(kind: ColumnKind) -> DataType {
    match kind {
        ColumnKind::Utf8 => DataType::Utf8,
        ColumnKind::Bool => DataType::Boolean,
        ColumnKind::Int64 => DataType::Int64,
        ColumnKind::Float64 => DataType::Float64,
    }
}

pub(crate) fn table_ident(value: &str) -> Result<TableIdent> {
    let parts = value.split('.').map(str::to_string).collect::<Vec<_>>();
    if parts.len() != 2 {
        return Err(anyhow!("expected namespace.table identifier: {value}"));
    }
    Ok(TableIdent::new(
        NamespaceIdent::from_vec(vec![parts[0].clone()])?,
        parts[1].clone(),
    ))
}

pub(crate) fn telemetry_org_namespace(organization_id: &str) -> Result<String> {
    let org_id = organization_id.trim();
    if org_id.is_empty() {
        return Err(anyhow!("organization id is required"));
    }
    if !is_valid_iceberg_identifier(org_id) {
        return Err(anyhow!("invalid organization namespace: {org_id}"));
    }
    Ok(org_id.to_string())
}

fn is_valid_iceberg_identifier(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|char| char.is_ascii_alphanumeric() || char == '_' || char == '$')
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow_array::Array;
    use serde_json::json;

    #[test]
    fn telemetry_org_namespace_trims_and_validates_iceberg_identifier_shape() {
        assert_eq!(telemetry_org_namespace(" org_1 ").unwrap(), "org_1");
        assert_eq!(telemetry_org_namespace("_tenant$1").unwrap(), "_tenant$1");
        assert!(telemetry_org_namespace("").is_err());
        assert!(telemetry_org_namespace("1_org").is_err());
        assert!(telemetry_org_namespace("org-1").is_err());
    }

    #[test]
    fn table_ident_requires_namespace_and_table() {
        assert!(table_ident("org_1.spans").is_ok());
        assert!(table_ident("spans").is_err());
        assert!(table_ident("org_1.project_1.spans").is_err());
    }

    #[test]
    fn schema_extension_adds_projection_columns_without_reassigning_ids() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let old_fields = expected
            .as_struct()
            .fields()
            .iter()
            .filter(|field| field.name != "events_json")
            .cloned()
            .collect::<Vec<_>>();
        let current = Schema::builder()
            .with_fields(old_fields.clone())
            .build()
            .unwrap();
        let upgraded = extended_iceberg_schema(&current, &expected)
            .unwrap()
            .unwrap();
        for field in &old_fields {
            assert_eq!(
                upgraded.field_by_name(&field.name).unwrap().id,
                field.id,
                "existing column {} keeps its persisted id",
                field.name
            );
        }
        let added = upgraded.field_by_name("events_json").unwrap();
        assert!(
            added.required == false,
            "added projection column stays nullable"
        );
        assert!(added.id > 0);
        assert!(
            old_fields.iter().all(|f| f.id != added.id),
            "added column receives a fresh id, not an existing one"
        );
        // Reconciliation on the upgraded schema is a stable no-op (no second commit).
        assert!(extended_iceberg_schema(&upgraded, &expected)
            .unwrap()
            .is_none());
    }

    #[test]
    fn schema_extension_removes_retired_columns_without_reusing_field_ids() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let mut fields = expected.as_struct().fields().to_vec();
        let mut retired = fields.pop().unwrap().as_ref().clone();
        retired.id = 55;
        retired.name = "guardrail_hits".to_string();
        fields.push(Arc::new(retired));
        let current = Schema::builder().with_fields(fields).build().unwrap();
        let upgraded = extended_iceberg_schema(&current, &expected)
            .unwrap()
            .unwrap();
        // Retired id 55 must not appear in the candidate, and a newly added column
        // must not take it over.
        assert!(upgraded.field_by_id(55).is_none());
        assert!(upgraded.field_by_name("guardrail_hits").is_none());
        let events_json = upgraded.field_by_name("events_json").unwrap();
        assert_ne!(events_json.id, 55, "retired id 55 is not reused");
        let expected_names: std::collections::BTreeSet<&str> = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| field.name.as_str())
            .collect();
        let actual_names: std::collections::BTreeSet<&str> = upgraded
            .as_struct()
            .fields()
            .iter()
            .map(|field| field.name.as_str())
            .collect();
        assert_eq!(actual_names, expected_names);
        assert!(extended_iceberg_schema(&upgraded, &expected)
            .unwrap()
            .is_none());
    }

    #[test]
    fn schema_extension_rejects_required_new_column() {
        use iceberg::spec::{PrimitiveType, Type};
        let current = Schema::builder()
            .with_fields(vec![Arc::new(NestedField::new(
                1,
                "project_id".to_string(),
                Type::Primitive(PrimitiveType::String),
                true,
            ))])
            .build()
            .unwrap();
        let expected = Schema::builder()
            .with_fields(vec![
                Arc::new(NestedField::new(
                    1,
                    "project_id".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
                Arc::new(NestedField::new(
                    2,
                    "must_be_optional".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
            ])
            .build()
            .unwrap();
        assert!(extended_iceberg_schema(&current, &expected).is_err());
    }

    #[test]
    fn bootstrap_align_adopts_catalog_dense_ids_and_ignores_id_drift() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| {
                let mut f = (**field).clone();
                // Catalog re-assigns dense ids at create; events_json may land on
                // 55 while the create contract carries only a positional slot id.
                if f.name == "events_json" {
                    f.id = 55;
                }
                Arc::new(f)
            })
            .collect::<Vec<_>>();
        let current = Schema::builder().with_fields(fields).build().unwrap();
        assert!(bootstrap_align(&current, &expected).is_ok());
        assert_eq!(
            current.field_by_name("events_json").unwrap().id,
            55,
            "catalog-returned id stays authoritative"
        );
    }

    #[test]
    fn bootstrap_align_rejects_type_mismatch() {
        use iceberg::spec::{PrimitiveType, Type};
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let mut fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| (**field).clone())
            .collect::<Vec<_>>();
        for field in fields.iter_mut() {
            if field.name == "events_json" {
                field.field_type = Box::new(Type::Primitive(PrimitiveType::Boolean));
            }
        }
        let current = Schema::builder()
            .with_fields(fields.into_iter().map(Arc::new).collect::<Vec<_>>())
            .build()
            .unwrap();
        assert!(bootstrap_align(&current, &expected).is_err());
    }

    #[test]
    fn bootstrap_align_rejects_required_nullability_mismatch() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let mut fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| (**field).clone())
            .collect::<Vec<_>>();
        for field in fields.iter_mut() {
            if field.name == "events_json" {
                field.required = true;
            }
        }
        let current = Schema::builder()
            .with_fields(fields.into_iter().map(Arc::new).collect::<Vec<_>>())
            .build()
            .unwrap();
        assert!(bootstrap_align(&current, &expected).is_err());
    }

    #[test]
    fn bootstrap_align_rejects_missing_and_extra_columns() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let mut missing = expected
            .as_struct()
            .fields()
            .iter()
            .map(|f| (**f).clone())
            .collect::<Vec<_>>();
        missing.pop();
        let missing_current = Schema::builder()
            .with_fields(missing.into_iter().map(Arc::new).collect::<Vec<_>>())
            .build()
            .unwrap();
        assert!(bootstrap_align(&missing_current, &expected).is_err());

        let mut extra = expected
            .as_struct()
            .fields()
            .iter()
            .map(|f| (**f).clone())
            .collect::<Vec<_>>();
        extra.push(iceberg::spec::NestedField::new(
            999,
            "zz_unexpected",
            iceberg::spec::Type::Primitive(iceberg::spec::PrimitiveType::String),
            true,
        ));
        let extra_current = Schema::builder()
            .with_fields(extra.into_iter().map(Arc::new).collect::<Vec<_>>())
            .build()
            .unwrap();
        assert!(bootstrap_align(&extra_current, &expected).is_err());
    }

    #[test]
    fn evolution_rejects_existing_field_type_drift() {
        use iceberg::spec::{PrimitiveType, Type};
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| {
                let mut f = (**field).clone();
                if f.name == "events_json" {
                    f.field_type = Box::new(Type::Primitive(PrimitiveType::Boolean));
                }
                Arc::new(f)
            })
            .collect::<Vec<_>>();
        let current = Schema::builder().with_fields(fields).build().unwrap();
        assert!(extended_iceberg_schema(&current, &expected).is_err());
    }

    #[test]
    fn evolution_rejects_existing_required_nullability_drift() {
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| {
                let mut f = (**field).clone();
                if f.name == "events_json" {
                    f.required = true;
                }
                Arc::new(f)
            })
            .collect::<Vec<_>>();
        let current = Schema::builder().with_fields(fields).build().unwrap();
        assert!(extended_iceberg_schema(&current, &expected).is_err());
    }

    #[test]
    fn evolution_repeated_append_keeps_persisted_ids_and_emits_no_commit() {
        // Catalog dense ids differ from the create-contract positional ids after
        // bootstrap; a repeated append must not compare ids and must not emit a
        // redundant AddSchema commit.
        let expected = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let fields = expected
            .as_struct()
            .fields()
            .iter()
            .map(|field| {
                let mut f = (**field).clone();
                if f.name == "events_json" {
                    f.id = 55; // catalog persisted dense id
                }
                Arc::new(f)
            })
            .collect::<Vec<_>>();
        let current = Schema::builder().with_fields(fields).build().unwrap();
        let candidate = extended_iceberg_schema(&current, &expected).unwrap();
        assert!(
            candidate.is_none(),
            "stable repeat append emits no schema commit"
        );
        assert_eq!(
            current.field_by_name("events_json").unwrap().id,
            55,
            "persisted id stays authoritative and is not overwritten by manifest id"
        );
    }

    #[test]
    fn evolution_new_column_uses_high_water_plus_one_and_skips_retired_id() {
        use iceberg::spec::{PrimitiveType, Type};
        // Current persisted ids: 1..3 plus a retired slot 2 reused below as a
        // removed column; the manifest adds one nullable column.
        let current = Schema::builder()
            .with_fields(vec![
                Arc::new(NestedField::new(
                    1,
                    "project_id".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
                Arc::new(NestedField::new(
                    3,
                    "trace_id".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
                Arc::new(NestedField::new(
                    2,
                    "retired_col".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    false,
                )),
            ])
            .build()
            .unwrap();
        let expected = Schema::builder()
            .with_fields(vec![
                Arc::new(NestedField::new(
                    1,
                    "project_id".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
                Arc::new(NestedField::new(
                    99,
                    "trace_id".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    true,
                )),
                Arc::new(NestedField::new(
                    98,
                    "new_col".to_string(),
                    Type::Primitive(PrimitiveType::String),
                    false,
                )),
            ])
            .build()
            .unwrap();
        let upgraded = extended_iceberg_schema(&current, &expected)
            .unwrap()
            .expect("nullable new column should be added");
        let new_field = upgraded.field_by_name("new_col").unwrap();
        assert_eq!(new_field.id, 4, "high-water (3) + 1");
        assert_ne!(new_field.id, 2, "retired id 2 is not reused");
        assert_eq!(
            upgraded.field_by_name("trace_id").unwrap().id,
            3,
            "existing column keeps persisted id 3 despite manifest id 99"
        );
        assert!(upgraded.field_by_name("retired_col").is_none());
    }

    #[test]
    fn usage_facts_partition_on_utc_day_derived_from_occurred_at() {
        let usage_schema = iceberg_schema(&crate::manifests::USAGE_FACTS).unwrap();
        let usage_spec = partition_spec_for(&crate::manifests::USAGE_FACTS, &usage_schema)
            .unwrap()
            .unwrap();
        assert_eq!(usage_spec.fields().len(), 1);
        let field = &usage_spec.fields()[0];
        assert_eq!(
            field.source_id,
            usage_schema.field_by_name("occurred_at").unwrap().id
        );
        assert_eq!(field.transform.to_string(), "truncate[86400000]");

        let spans_schema = iceberg_schema(&crate::manifests::SPANS).unwrap();
        let spans_spec = partition_spec_for(&crate::manifests::SPANS, &spans_schema)
            .unwrap()
            .unwrap();
        assert_eq!(spans_spec.fields()[0].transform.to_string(), "identity");
    }

    #[test]
    fn usage_day_row_groups_split_on_utc_day_start() {
        const JAN_1_2026: i64 = 1_767_225_600_000;
        let rows = vec![
            Row::from([("occurred_at".to_string(), Value::from(JAN_1_2026))]),
            Row::from([(
                "occurred_at".to_string(),
                Value::from(JAN_1_2026 + EVENT_DAY_MILLIS - 1),
            )]),
            Row::from([(
                "occurred_at".to_string(),
                Value::from(JAN_1_2026 + EVENT_DAY_MILLIS),
            )]),
        ];

        let groups = usage_day_row_groups(&rows).unwrap();

        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].0, JAN_1_2026);
        assert_eq!(groups[0].1.len(), 2);
        assert_eq!(groups[1].0, JAN_1_2026 + EVENT_DAY_MILLIS);
        assert_eq!(groups[1].1.len(), 1);

        let invalid = vec![Row::from([(
            "occurred_at".to_string(),
            Value::from("2026-01-01"),
        )])];
        assert!(usage_day_row_groups(&invalid).is_err());
    }

    #[test]
    fn summary_manifest_keeps_all_writable_projection_columns() {
        let columns = crate::manifests::TRACE_SUMMARIES
            .columns
            .iter()
            .map(|column| column.name)
            .collect::<Vec<_>>();
        for name in ["tools", "tool_span_count", "guardrail_hits"] {
            assert!(columns.contains(&name));
        }
        let old_fields = iceberg_schema(&crate::manifests::TRACE_SUMMARIES)
            .unwrap()
            .as_struct()
            .fields()
            .iter()
            .filter(|field| {
                !["tools", "tool_span_count", "guardrail_hits"].contains(&field.name.as_str())
            })
            .cloned()
            .collect::<Vec<_>>();
        let current = Schema::builder().with_fields(old_fields).build().unwrap();
        let expected = iceberg_schema(&crate::manifests::TRACE_SUMMARIES).unwrap();
        assert!(extended_iceberg_schema(&current, &expected)
            .unwrap()
            .is_some());
    }

    #[test]
    fn raw_span_json_disables_dictionary_and_statistics() {
        static TEST_COLUMNS: [Column; 1] = [Column {
            name: "raw_span_json",
            kind: ColumnKind::Utf8,
            nullable: true,
        }];
        let manifest = TableManifest {
            name: "spans",
            columns: &TEST_COLUMNS,
        };
        let properties = parquet_writer_properties(&manifest);
        let path = ColumnPath::from("raw_span_json");

        assert!(!properties.dictionary_enabled(&path));
        assert_eq!(
            properties.statistics_enabled(&path),
            EnabledStatistics::None
        );
    }

    #[test]
    fn event_date_row_groups_sorts_groups_and_rejects_invalid_dates() {
        let rows = vec![
            Row::from([("event_date".to_string(), Value::from("2024-01-02"))]),
            Row::from([("event_date".to_string(), Value::from("2024-01-01"))]),
            Row::from([("event_date".to_string(), Value::from("2024-01-02"))]),
        ];

        let groups = event_date_row_groups(&rows).unwrap();

        assert_eq!(groups[0].0, "2024-01-01");
        assert_eq!(groups[0].1.len(), 1);
        assert_eq!(groups[1].0, "2024-01-02");
        assert_eq!(groups[1].1.len(), 2);

        let invalid_rows = vec![Row::from([(
            "event_date".to_string(),
            Value::from("2024-02-30"),
        )])];
        assert!(event_date_row_groups(&invalid_rows).is_err());
    }

    #[test]
    fn record_batch_converts_json_rows_to_arrow_arrays_with_field_ids() {
        static TEST_COLUMNS: [Column; 4] = [
            Column {
                name: "name",
                kind: ColumnKind::Utf8,
                nullable: false,
            },
            Column {
                name: "ok",
                kind: ColumnKind::Bool,
                nullable: true,
            },
            Column {
                name: "count",
                kind: ColumnKind::Int64,
                nullable: true,
            },
            Column {
                name: "cost",
                kind: ColumnKind::Float64,
                nullable: true,
            },
        ];
        let manifest = TableManifest {
            name: "test",
            columns: &TEST_COLUMNS,
        };
        let rows = [
            Row::from([
                ("name".to_string(), Value::from("first")),
                ("ok".to_string(), Value::from(true)),
                ("count".to_string(), json!(7_u64)),
                ("cost".to_string(), Value::from(1.5)),
            ]),
            Row::from([("name".to_string(), Value::from("second"))]),
        ];
        let row_refs = rows.iter().collect::<Vec<_>>();
        let persisted_ids: HashMap<String, i32> = [
            ("name".to_string(), 10),
            ("ok".to_string(), 20),
            ("count".to_string(), 30),
            ("cost".to_string(), 40),
        ]
        .into_iter()
        .collect();

        let batch = record_batch(&manifest, &row_refs, &persisted_ids).unwrap();

        assert_eq!(batch.num_rows(), 2);
        assert_eq!(
            batch
                .schema()
                .field(0)
                .metadata()
                .get(PARQUET_FIELD_ID_META_KEY),
            Some(&"10".to_string())
        );
        assert_eq!(
            batch
                .schema()
                .field(3)
                .metadata()
                .get(PARQUET_FIELD_ID_META_KEY),
            Some(&"40".to_string())
        );
        let names = batch
            .column(0)
            .as_any()
            .downcast_ref::<StringArray>()
            .unwrap();
        let oks = batch
            .column(1)
            .as_any()
            .downcast_ref::<BooleanArray>()
            .unwrap();
        let counts = batch
            .column(2)
            .as_any()
            .downcast_ref::<Int64Array>()
            .unwrap();
        let costs = batch
            .column(3)
            .as_any()
            .downcast_ref::<Float64Array>()
            .unwrap();

        assert_eq!(names.value(0), "first");
        assert_eq!(names.value(1), "second");
        assert!(oks.value(0));
        assert!(oks.is_null(1));
        assert_eq!(counts.value(0), 7);
        assert!(counts.is_null(1));
        assert_eq!(costs.value(0), 1.5);
        assert!(costs.is_null(1));
    }

    #[test]
    fn record_batch_rejects_manifest_columns_missing_from_persisted_schema() {
        static COLUMNS: [Column; 2] = [
            Column {
                name: "name",
                kind: ColumnKind::Utf8,
                nullable: false,
            },
            Column {
                name: "ok",
                kind: ColumnKind::Bool,
                nullable: true,
            },
        ];
        let manifest = TableManifest {
            name: "test",
            columns: &COLUMNS,
        };
        let rows = [Row::from([("name".to_string(), Value::from("x"))])];
        let row_refs = rows.iter().collect::<Vec<_>>();
        // Persisted schema only knows "name"; "ok" must not receive a positional id.
        let persisted_ids: HashMap<String, i32> = [("name".to_string(), 1)].into_iter().collect();
        let err = record_batch(&manifest, &row_refs, &persisted_ids).unwrap_err();
        assert!(
            err.to_string()
                .contains("no field id for manifest column ok"),
            "unexpected error: {err}"
        );
    }
}
