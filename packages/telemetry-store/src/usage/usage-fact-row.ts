/**
 * Raw usage fact row persisted in the telemetry warehouse (Iceberg on
 * Cloudflare, DuckDB on Node). This is the per-record, append-only source of
 * truth; metering databases keep only daily/period aggregates of these rows.
 *
 * Column naming follows the warehouse convention (snake_case, `recorded_at`).
 * Token columns are NULL for every meter except `model_tokens`.
 */
export interface RawUsageFactRow {
  /** Stable fact id derived from organization, meter and metered object id. */
  id: string;
  organization_id: string;
  project_id: string;
  meter: string;
  /**
   * Identifier of the metered object inside its meter: a model-credit
   * reservation id for `model_tokens`, a request id for `gateway`, a job id for
   * `diagnosis`, and the telemetry record identity for `telemetry` /
   * `storage_byte_days`.
   */
  metered_object_id: string;
  units: number;
  /** Original caller model reference, present only on model_tokens facts. */
  requested_model: string | null;
  /** Actual provider/model reference, present only on model_tokens facts. */
  resolved_model: string | null;
  input_tokens: number | null;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_output_tokens: number | null;
  /** Business occurrence time in epoch milliseconds; the UTC day is derived. */
  occurred_at: number;
  /**
   * When the metering ledger accepted this fact (receipt creation time) in epoch
   * milliseconds. It is not the warehouse append time and does not change on
   * replay, so `recorded_at - occurred_at` is the fact's reporting delay.
   */
  recorded_at: number;
  [key: string]: unknown;
}
