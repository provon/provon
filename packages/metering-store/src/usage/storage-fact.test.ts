import { describe, expect, it } from 'vitest';
import {
  BYTE_DAYS_PER_GB_MONTH,
  STORAGE_BYTE_DAYS_METER,
  logicalStoredByteLength,
  storageByteDays,
} from './storage-fact.js';

describe('storage fact', () => {
  it('uses a dedicated ledger meter distinct from the count fact', () => {
    expect(STORAGE_BYTE_DAYS_METER).toBe('storage_byte_days');
    expect(STORAGE_BYTE_DAYS_METER).not.toBe('telemetry_records');
  });

  it('measures logical UTF-8 JSON bytes, reproducible before compression', () => {
    expect(logicalStoredByteLength({ a: 1 })).toBe(new TextEncoder().encode('{"a":1}').length);
    // Multi-byte content counts bytes, not UTF-16 code units.
    expect(logicalStoredByteLength({ v: '€' })).toBe(new TextEncoder().encode('{"v":"€"}').length);
    // JSON string form carries quotes: `"€"` = 2 ASCII quotes + 3 UTF-8 bytes.
    expect(logicalStoredByteLength('€')).toBe(5);
    // Values JSON cannot represent carry no storable bytes.
    expect(logicalStoredByteLength(undefined)).toBe(0);
    expect(logicalStoredByteLength(() => 1)).toBe(0);
  });

  it('grants logical bytes x whole retention days as one positive integer', () => {
    expect(storageByteDays({ logicalBytes: 2_000, retentionDays: 90 })).toBe(180_000);
  });

  it('a zero-day window grants nothing so no fact is emitted', () => {
    expect(storageByteDays({ logicalBytes: 2_000, retentionDays: 0 })).toBe(0);
  });

  it.each([
    { logicalBytes: 0, retentionDays: 30 },
    { logicalBytes: -1, retentionDays: 30 },
    { logicalBytes: 1.5, retentionDays: 30 },
    { logicalBytes: 100, retentionDays: -1 },
    { logicalBytes: 100, retentionDays: 1.5 },
  ])('rejects malformed storage grants %s', (input) => {
    expect(() => storageByteDays(input)).toThrow();
  });

  it('rejects byte-day grants that overflow the safe integer range', () => {
    expect(() =>
      storageByteDays({ logicalBytes: Number.MAX_SAFE_INTEGER, retentionDays: 2 }),
    ).toThrow(/safe integer/);
  });

  it('defines the decimal GB-month conversion used by monthly billing', () => {
    expect(BYTE_DAYS_PER_GB_MONTH).toBe(30_000_000_000);
  });
});
