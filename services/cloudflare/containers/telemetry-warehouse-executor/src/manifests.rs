use anyhow::{Context, Result};

use crate::types::{AppendRows, Row};

#[derive(Clone, Copy)]
pub(crate) enum ColumnKind {
    Utf8,
    Bool,
    Int64,
    Float64,
}

#[derive(Clone, Copy)]
pub(crate) struct Column {
    pub(crate) name: &'static str,
    pub(crate) kind: ColumnKind,
    pub(crate) nullable: bool,
}

#[derive(Clone, Copy)]
pub(crate) struct TableManifest {
    pub(crate) name: &'static str,
    pub(crate) columns: &'static [Column],
}

macro_rules! col {
    ($name:literal, $kind:ident, required) => {
        Column {
            name: $name,
            kind: ColumnKind::$kind,
            nullable: false,
        }
    };
    ($name:literal, $kind:ident) => {
        Column {
            name: $name,
            kind: ColumnKind::$kind,
            nullable: true,
        }
    };
}

pub(crate) static SPANS: TableManifest = TableManifest {
    name: "spans",
    columns: &[
        col!("project_id", Utf8, required),
        col!("id", Utf8, required),
        col!("trace_id", Utf8, required),
        col!("span_id", Utf8, required),
        col!("parent_span_id", Utf8),
        col!("is_root_span", Bool, required),
        col!("name", Utf8, required),
        col!("kind", Utf8, required),
        col!("event_date", Utf8, required),
        col!("start_ms", Int64, required),
        col!("end_ms", Int64, required),
        col!("status", Utf8, required),
        col!("user_id", Utf8),
        col!("user_hash", Utf8),
        col!("conversation_id", Utf8),
        col!("environment", Utf8),
        col!("service_name", Utf8),
        col!("service_version", Utf8),
        col!("deployment_environment", Utf8),
        col!("scope_name", Utf8),
        col!("span_type", Utf8),
        col!("operation_name", Utf8),
        col!("provider_name", Utf8),
        col!("request_model", Utf8),
        col!("response_model", Utf8),
        col!("agent_id", Utf8),
        col!("agent_name", Utf8),
        col!("workflow_name", Utf8),
        col!("tool_name", Utf8),
        col!("tool_type", Utf8),
        col!("data_source_id", Utf8),
        col!("output_type", Utf8),
        col!("server_address", Utf8),
        col!("response_id", Utf8),
        col!("stream", Bool),
        col!("error_type", Utf8),
        col!("input_tokens", Int64),
        col!("output_tokens", Int64),
        col!("reasoning_output_tokens", Int64),
        col!("cache_creation_input_tokens", Int64),
        col!("cache_read_input_tokens", Int64),
        col!("input_cost_usd", Float64),
        col!("output_cost_usd", Float64),
        col!("reasoning_output_cost_usd", Float64),
        col!("cache_creation_input_cost_usd", Float64),
        col!("cache_read_input_cost_usd", Float64),
        col!("total_cost_usd", Float64),
        col!("matched_model_name", Utf8),
        col!("pricing_source", Utf8),
        col!("input_preview", Utf8),
        col!("output_preview", Utf8),
        col!("raw_span_json", Utf8),
        col!("cost_metadata_json", Utf8),
        col!("ingested_at", Int64, required),
        col!("events_json", Utf8),
    ],
};

pub(crate) static LOGS: TableManifest = TableManifest {
    name: "logs",
    columns: &[
        col!("project_id", Utf8, required),
        col!("id", Utf8, required),
        col!("trace_id", Utf8),
        col!("span_id", Utf8),
        col!("event_date", Utf8, required),
        col!("time_ms", Int64, required),
        col!("observed_time_ms", Int64),
        col!("severity_text", Utf8),
        col!("scope_name", Utf8),
        col!("event_name", Utf8),
        col!("body_preview", Utf8),
        col!("ingested_at", Int64, required),
    ],
};

pub(crate) static METRICS: TableManifest = TableManifest {
    name: "metrics",
    columns: &[
        col!("project_id", Utf8, required),
        col!("id", Utf8, required),
        col!("metric_name", Utf8, required),
        col!("description", Utf8),
        col!("unit", Utf8),
        col!("type", Utf8, required),
        col!("event_date", Utf8, required),
        col!("start_time_ms", Int64),
        col!("time_ms", Int64, required),
        col!("scope_name", Utf8),
        col!("value", Float64),
        col!("count", Int64),
        col!("sum", Float64),
        col!("min", Float64),
        col!("max", Float64),
        col!("ingested_at", Int64, required),
    ],
};

pub(crate) static TRACE_SUMMARIES: TableManifest = TableManifest {
    name: "trace_summaries",
    columns: &[
        col!("project_id", Utf8, required),
        col!("event_date", Utf8, required),
        col!("trace_id", Utf8, required),
        col!("root_span_id", Utf8),
        col!("root_span_name", Utf8, required),
        col!("root_span_started_at", Int64),
        col!("started_at", Int64, required),
        col!("finished_at", Int64),
        col!("duration_ms", Int64),
        col!("span_count", Int64, required),
        col!("error_span_count", Int64, required),
        col!("status", Utf8, required),
        col!("user_id", Utf8),
        col!("user_hash", Utf8),
        col!("conversation_id", Utf8),
        col!("environments", Utf8),
        col!("types", Utf8),
        col!("models", Utf8),
        col!("providers", Utf8),
        col!("agents", Utf8),
        col!("workflows", Utf8),
        col!("input_tokens", Int64, required),
        col!("output_tokens", Int64, required),
        col!("reasoning_output_tokens", Int64, required),
        col!("cache_creation_input_tokens", Int64, required),
        col!("cache_read_input_tokens", Int64, required),
        col!("total_cost_usd", Float64, required),
        col!("input_preview", Utf8),
        col!("output_preview", Utf8),
        col!("first_ingested_at", Int64, required),
        col!("last_ingested_at", Int64, required),
        col!("updated_at", Int64, required),
        col!("tools", Utf8),
        col!("guardrail_hits", Utf8),
        col!("tool_span_count", Int64),
    ],
};

pub(crate) static USAGE_FACTS: TableManifest = TableManifest {
    name: "usage_facts",
    columns: &[
        col!("id", Utf8, required),
        col!("organization_id", Utf8, required),
        col!("project_id", Utf8, required),
        col!("meter", Utf8, required),
        col!("metered_object_id", Utf8, required),
        col!("units", Int64, required),
        col!("requested_model", Utf8),
        col!("resolved_model", Utf8),
        col!("input_tokens", Int64),
        col!("cache_read_input_tokens", Int64),
        col!("cache_creation_input_tokens", Int64),
        col!("output_tokens", Int64),
        col!("reasoning_output_tokens", Int64),
        col!("occurred_at", Int64, required),
        col!("recorded_at", Int64, required),
    ],
};

pub(crate) fn append_groups(rows: &AppendRows) -> Vec<(&'static TableManifest, &[Row])> {
    vec![
        (&SPANS, rows.spans.as_deref().unwrap_or(&[])),
        (&LOGS, rows.logs.as_deref().unwrap_or(&[])),
        (&METRICS, rows.metrics.as_deref().unwrap_or(&[])),
        (
            &TRACE_SUMMARIES,
            rows.trace_summaries.as_deref().unwrap_or(&[]),
        ),
        (&USAGE_FACTS, rows.usage_facts.as_deref().unwrap_or(&[])),
    ]
}

pub(crate) fn summary_key_columns(table_name: &str) -> Option<&'static [&'static str]> {
    match table_name {
        "trace_summaries" => Some(&["project_id", "trace_id"]),
        _ => None,
    }
}

pub(crate) fn table_manifest_by_name(table_name: &str) -> Option<&'static TableManifest> {
    match table_name {
        "spans" => Some(&SPANS),
        "logs" => Some(&LOGS),
        "metrics" => Some(&METRICS),
        "trace_summaries" => Some(&TRACE_SUMMARIES),
        "usage_facts" => Some(&USAGE_FACTS),
        _ => None,
    }
}

pub(crate) fn table_manifest_for_identifier(identifier: &str) -> Result<&'static TableManifest> {
    table_manifest_by_name(table_name_part(identifier))
        .with_context(|| format!("unknown telemetry table: {identifier}"))
}

fn table_name_part(identifier: &str) -> &str {
    identifier.rsplit('.').next().unwrap_or(identifier)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_manifest_for_identifier_accepts_namespace_qualified_names() {
        assert_eq!(
            table_manifest_for_identifier("org_1.spans").unwrap().name,
            "spans"
        );
        assert_eq!(
            table_manifest_for_identifier("org_1.trace_summaries")
                .unwrap()
                .name,
            "trace_summaries"
        );
        assert!(table_manifest_for_identifier("org_1.unknown").is_err());
    }

    #[test]
    fn spans_manifest_keeps_raw_and_projected_fields_in_one_table() {
        let columns = SPANS
            .columns
            .iter()
            .map(|column| column.name)
            .collect::<Vec<_>>();

        assert!(columns.contains(&"trace_id"));
        assert!(columns.contains(&"raw_span_json"));
        assert!(columns.contains(&"events_json"));
        assert!(!columns.contains(&"guardrail_hits"));
        assert!(columns.contains(&"cost_metadata_json"));
        assert!(table_manifest_for_identifier("org_1.span_payloads").is_err());
    }

    #[test]
    fn usage_facts_manifest_is_partitioned_and_recognized_for_append_and_retention() {
        let columns = USAGE_FACTS
            .columns
            .iter()
            .map(|column| column.name)
            .collect::<Vec<_>>();

        for required in [
            "id",
            "organization_id",
            "project_id",
            "meter",
            "metered_object_id",
            "units",
            "requested_model",
            "resolved_model",
            "input_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "output_tokens",
            "reasoning_output_tokens",
            "occurred_at",
            "recorded_at",
        ] {
            assert!(
                columns.contains(&required),
                "missing usage fact column {required}"
            );
        }
        assert!(!columns.contains(&"source_id"));
        assert!(!columns.contains(&"ingested_at"));
        assert!(!columns.contains(&"event_date"));
        assert!(table_manifest_for_identifier("org_1.usage_facts").is_ok());
        assert_eq!(
            append_groups(&AppendRows::default())
                .iter()
                .filter(|(manifest, _)| manifest.name == "usage_facts")
                .count(),
            1
        );
        assert!(summary_key_columns("usage_facts").is_none());
    }

    #[test]
    fn summary_keys_match_declared_table_shape() {
        assert_eq!(
            summary_key_columns("trace_summaries"),
            Some(&["project_id", "trace_id"][..])
        );
        assert_eq!(summary_key_columns("time_bucket_aggregates"), None);
    }
}
