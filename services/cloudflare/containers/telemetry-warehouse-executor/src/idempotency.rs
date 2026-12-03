use std::collections::HashMap;
use std::ops::Range;

use anyhow::{Context, Result};
use iceberg::table::Table;
use serde::{Deserialize, Serialize};

use crate::types::AppendSource;

const SOURCE_RANGES_SNAPSHOT_PROPERTY: &str = "provon.append-source-ranges.v1";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceRange {
    pub(crate) idempotency_key: String,
    pub(crate) first_record_index: usize,
    pub(crate) record_count: usize,
}

#[derive(Clone, Default)]
pub(crate) struct SourceCoverage {
    ranges_by_key: HashMap<String, Vec<Range<usize>>>,
}

impl SourceRange {
    pub(crate) fn from_source(source: &AppendSource) -> Option<Self> {
        Self::new(
            source.idempotency_key.clone(),
            source.first_record_index,
            source.record_count,
        )
    }

    pub(crate) fn new(
        idempotency_key: String,
        first_record_index: usize,
        record_count: usize,
    ) -> Option<Self> {
        let idempotency_key = idempotency_key.trim().to_string();
        let _ = first_record_index.checked_add(record_count)?;
        if idempotency_key.is_empty() || record_count == 0 {
            return None;
        }
        Some(Self {
            idempotency_key,
            first_record_index,
            record_count,
        })
    }

    fn range(&self) -> Range<usize> {
        self.first_record_index..self.first_record_index + self.record_count
    }
}

impl SourceCoverage {
    pub(crate) fn from_table(table: &Table) -> Result<Self> {
        let metadata = table.metadata();
        let mut coverage = Self::default();
        let mut snapshot = metadata.current_snapshot().map(AsRef::as_ref);

        while let Some(current) = snapshot {
            coverage.extend_snapshot_property(
                current
                    .summary()
                    .additional_properties
                    .get(SOURCE_RANGES_SNAPSHOT_PROPERTY),
            )?;
            snapshot = current
                .parent_snapshot_id()
                .and_then(|snapshot_id| metadata.snapshot_by_id(snapshot_id))
                .map(AsRef::as_ref);
        }

        Ok(coverage)
    }

    fn extend_snapshot_property(&mut self, value: Option<&String>) -> Result<()> {
        for source_range in source_ranges_from_snapshot_property(value)? {
            self.insert(source_range);
        }
        Ok(())
    }

    pub(crate) fn uncovered(&self, source_range: &SourceRange) -> Vec<SourceRange> {
        let requested = source_range.range();
        let mut cursor = requested.start;
        let mut uncovered = Vec::new();

        if let Some(committed) = self.ranges_by_key.get(&source_range.idempotency_key) {
            for range in committed {
                if range.end <= cursor {
                    continue;
                }
                if range.start >= requested.end {
                    break;
                }
                if range.start > cursor {
                    uncovered.push(
                        SourceRange::new(
                            source_range.idempotency_key.clone(),
                            cursor,
                            range.start.min(requested.end) - cursor,
                        )
                        .expect("uncovered source range is non-empty"),
                    );
                }
                cursor = cursor.max(range.end);
                if cursor >= requested.end {
                    break;
                }
            }
        }

        if cursor < requested.end {
            uncovered.push(
                SourceRange::new(
                    source_range.idempotency_key.clone(),
                    cursor,
                    requested.end - cursor,
                )
                .expect("uncovered source range is non-empty"),
            );
        }
        uncovered
    }

    pub(crate) fn insert(&mut self, source_range: SourceRange) {
        let range = source_range.range();
        let ranges = self
            .ranges_by_key
            .entry(source_range.idempotency_key)
            .or_default();
        ranges.push(range);
        ranges.sort_unstable_by_key(|range| range.start);

        let mut merged = Vec::<Range<usize>>::with_capacity(ranges.len());
        for range in ranges.drain(..) {
            if let Some(last) = merged.last_mut() {
                if range.start <= last.end {
                    last.end = last.end.max(range.end);
                    continue;
                }
            }
            merged.push(range);
        }
        *ranges = merged;
    }
}

pub(crate) fn source_range_snapshot_properties(
    source_ranges: &[SourceRange],
) -> HashMap<String, String> {
    let normalized = normalized_source_ranges(source_ranges);
    if normalized.is_empty() {
        return HashMap::new();
    }
    HashMap::from([(
        SOURCE_RANGES_SNAPSHOT_PROPERTY.to_string(),
        serde_json::to_string(&normalized).expect("source range list is JSON serializable"),
    )])
}

fn source_ranges_from_snapshot_property(value: Option<&String>) -> Result<Vec<SourceRange>> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let ranges = serde_json::from_str::<Vec<SourceRange>>(value)
        .context("invalid telemetry append source range snapshot marker")?;
    Ok(normalized_source_ranges(&ranges))
}

fn normalized_source_ranges(source_ranges: &[SourceRange]) -> Vec<SourceRange> {
    let mut coverage = SourceCoverage::default();
    for source_range in source_ranges {
        if let Some(valid) = SourceRange::new(
            source_range.idempotency_key.clone(),
            source_range.first_record_index,
            source_range.record_count,
        ) {
            coverage.insert(valid);
        }
    }

    let mut keys = coverage.ranges_by_key.keys().cloned().collect::<Vec<_>>();
    keys.sort_unstable();
    keys.into_iter()
        .flat_map(|idempotency_key| {
            coverage.ranges_by_key[&idempotency_key]
                .iter()
                .map(move |range| SourceRange {
                    idempotency_key: idempotency_key.clone(),
                    first_record_index: range.start,
                    record_count: range.end - range.start,
                })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_range_ignores_job_id_and_chunk_identity_is_parseable() {
        let first = append_source("job_1", "payload_sha", 0, 10);
        let replay = append_source("job_2", "payload_sha", 0, 10);

        assert_eq!(
            SourceRange::from_source(&first),
            SourceRange::from_source(&replay)
        );
        assert_eq!(
            SourceRange::from_source(&first),
            Some(SourceRange {
                idempotency_key: "payload_sha".to_string(),
                first_record_index: 0,
                record_count: 10,
            })
        );
    }

    #[test]
    fn coverage_handles_retry_with_finer_or_coarser_chunks() {
        let mut coverage = SourceCoverage::default();
        coverage.insert(source_range("payload_sha", 0, 2_000));

        assert!(coverage
            .uncovered(&source_range("payload_sha", 0, 1_000))
            .is_empty());
        assert!(coverage
            .uncovered(&source_range("payload_sha", 1_000, 1_000))
            .is_empty());

        let mut partial = SourceCoverage::default();
        partial.insert(source_range("payload_sha", 0, 1_000));
        assert_eq!(
            partial.uncovered(&source_range("payload_sha", 0, 2_000)),
            vec![source_range("payload_sha", 1_000, 1_000)]
        );
    }

    #[test]
    fn snapshot_property_round_trips_merged_source_ranges() {
        let properties = source_range_snapshot_properties(&[
            source_range("payload_b", 5, 5),
            source_range("payload_a", 10, 10),
            source_range("payload_a", 0, 10),
        ]);

        assert_eq!(
            source_ranges_from_snapshot_property(properties.get(SOURCE_RANGES_SNAPSHOT_PROPERTY))
                .unwrap(),
            vec![
                source_range("payload_a", 0, 20),
                source_range("payload_b", 5, 5),
            ]
        );
    }

    #[test]
    fn malformed_snapshot_property_fails_closed() {
        assert!(source_ranges_from_snapshot_property(Some(&"{invalid".to_string())).is_err());
    }

    #[test]
    fn restart_recovery_merges_ranges_from_snapshot_ancestry() {
        let older = source_range_snapshot_properties(&[source_range("payload_sha", 0, 1_000)]);
        let newer = source_range_snapshot_properties(&[source_range("payload_sha", 1_000, 1_000)]);
        let mut restored = SourceCoverage::default();

        restored
            .extend_snapshot_property(older.get(SOURCE_RANGES_SNAPSHOT_PROPERTY))
            .unwrap();
        restored
            .extend_snapshot_property(newer.get(SOURCE_RANGES_SNAPSHOT_PROPERTY))
            .unwrap();

        assert!(restored
            .uncovered(&source_range("payload_sha", 0, 2_000))
            .is_empty());
    }

    fn source_range(idempotency_key: &str, first: usize, count: usize) -> SourceRange {
        SourceRange::new(idempotency_key.to_string(), first, count).unwrap()
    }

    fn append_source(
        job_id: &str,
        idempotency_key: &str,
        first_record_index: usize,
        record_count: usize,
    ) -> AppendSource {
        AppendSource {
            job_id: job_id.to_string(),
            idempotency_key: idempotency_key.to_string(),
            first_record_index,
            record_count,
        }
    }
}
