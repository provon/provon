import type { UsageMeter } from './meters.js';

/**
 * Taxonomy and write-time math for stored-data facts (billing approach A:
 * accrue at ingestion).
 *
 * A stored-data fact describes the SAME business record as its telemetry count
 * fact and deliberately reuses its structural metered object id (see
 * `telemetrySpanMeteredObjectId` / `telemetryRecordMeteredObjectId` in
 * telemetry-metered-object).
 * It is a distinct ledger meter, so the `(organization, meter, meteredObjectId)`
 * unique index keeps count facts and storage facts independently idempotent:
 * retries, re-chunking and cross-entry replay never grant storage twice.
 *
 * Facts are granted at write time in **byte-days**: the record's logical bytes
 * multiplied by the retention window in effect when the record was accepted.
 * Monthly billing aggregates byte-days and divides by 30 × 10^9 to convert to
 * GB-months (decimal GB). Shortening retention or deleting early does not
 * refund already-granted byte-days; the deployment injects the retention
 * window, and an indefinite/unknown window grants no storage fact here.
 */
export const STORAGE_BYTE_DAYS_METER = 'storage_byte_days' as const satisfies UsageMeter;

/** Byte-days per decimal GB-month: 30 billing days × 10^9 bytes/GB. */
export const BYTE_DAYS_PER_GB_MONTH = 30 * 1_000_000_000;

const utf8Encoder = new TextEncoder();

/**
 * Logical stored size of one accepted normalized record: the UTF-8 byte length
 * of its JSON form, measured before warehouse compression or index overhead.
 *
 * This is deliberately a customer-reproducible logical measure, not the
 * physical bytes the columnar engine occupies. Values the JSON grammar cannot
 * represent (undefined, functions, symbols) carry no storable bytes.
 */
export function logicalStoredByteLength(value: unknown): number {
  const json = JSON.stringify(value);
  return json === undefined ? 0 : utf8Encoder.encode(json).length;
}

export interface StorageByteDaysGrant {
  /** Logical stored bytes of the one record; a positive safe integer. */
  readonly logicalBytes: number;
  /** Whole-day retention window in effect at acceptance; zero grants nothing. */
  readonly retentionDays: number;
}

/**
 * Grant the byte-days one record occupies under its retention window. Throws
 * on malformed input rather than emitting a zero or partial fact; returns 0
 * only for a legitimate zero-day window (records pruned immediately).
 */
export function storageByteDays({ logicalBytes, retentionDays }: StorageByteDaysGrant): number {
  if (!Number.isSafeInteger(logicalBytes) || logicalBytes <= 0) {
    throw new Error('Stored bytes must be a positive safe integer');
  }
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 0) {
    throw new Error('Retention days must be a non-negative safe integer');
  }
  const byteDays = logicalBytes * retentionDays;
  if (!Number.isSafeInteger(byteDays)) {
    throw new Error('Storage byte-days exceed the safe integer range');
  }
  return byteDays;
}
