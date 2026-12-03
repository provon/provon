/**
 * Shared, dependency-free identity algorithm for post-save telemetry facts.
 *
 * Both the neutral OSS recorder (`TelemetryMeteringRecorder`) and a commercial
 * SaaS recorder MUST build the same `meteredObjectId` from the same business
 * identity. A span accepted first through the external OTLP ingest queue and
 * later re-emitted through a Gateway capture is therefore ONE fact:
 * redelivery, retries and cross-entry replay never create a second charge.
 *
 * The key is deliberately NOT a payload hash and does NOT embed the producer,
 * the quantity, or any clock. It is a stable, collision-free structural id so
 * the same business fact maps to one row on replay; it is NOT a trust boundary
 * and carries no authorization semantics. The business period (the wallet's
 * first debit / rejection period) is owned by the wallet adapter and is never
 * derived from these ids, from queue time, or from span start time.
 */

/** External OTel ingest signal that carries per-record facts (traces use spans). */
export type TelemetryFactSignal = 'logs' | 'metrics';

/** Stable metering meter for every post-save telemetry fact. */
export const TELEMETRY_RECORDS_METER = 'telemetry_records' as const;

/**
 * Metered object id for one accepted span:
 * `["span", projectId, JSON([trace_id, span_id])]`.
 * The nested span identity is JSON-encoded so part boundaries line up exactly
 * and the same span always reproduces the same id.
 */
export function telemetrySpanMeteredObjectId(
  projectId: string,
  traceId: string,
  spanId: string,
): string {
  return JSON.stringify(['span', projectId, JSON.stringify([traceId, spanId])]);
}

/**
 * Metered object id for one accepted log/metric record:
 * `[signal, projectId, idempotencyKey, firstRecordIndex + offset]`.
 * Flush segments are a scheduling detail; one stable accepted-record position
 * owns one fact, so overlap and re-chunking on retry never add more usage.
 */
export function telemetryRecordMeteredObjectId(
  signal: TelemetryFactSignal,
  projectId: string,
  idempotencyKey: string,
  recordIndex: number,
): string {
  return JSON.stringify([signal, projectId, idempotencyKey, recordIndex]);
}

/**
 * Validate a flush segment range BEFORE any fact is built. A malformed range
 * throws rather than emitting a wrong id. Mirrors the historical range guard.
 */
export function assertTelemetrySegmentRange(firstRecordIndex: number, recordCount: number): void {
  if (
    !Number.isSafeInteger(firstRecordIndex) ||
    firstRecordIndex < 0 ||
    !Number.isSafeInteger(recordCount) ||
    recordCount < 0 ||
    !Number.isSafeInteger(firstRecordIndex + recordCount)
  ) {
    throw new Error('Telemetry source range must contain non-negative safe integers');
  }
}
