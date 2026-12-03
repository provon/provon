import { describe, expect, it } from 'vitest';
import {
  assertTelemetrySegmentRange,
  TELEMETRY_RECORDS_METER,
  telemetryRecordMeteredObjectId,
  telemetrySpanMeteredObjectId,
} from './telemetry-metered-object.js';

describe('telemetry metered object identity helpers', () => {
  it('uses the fixed nested-JSON span shape', () => {
    expect(telemetrySpanMeteredObjectId('proj', 'trace-1', 'span-1')).toBe(
      JSON.stringify(['span', 'proj', JSON.stringify(['trace-1', 'span-1'])]),
    );
  });

  it('uses the fixed [signal, projectId, ik, recordIndex] record shape', () => {
    expect(telemetryRecordMeteredObjectId('logs', 'proj', 'ik', 7)).toBe(
      JSON.stringify(['logs', 'proj', 'ik', 7]),
    );
  });

  it('is stable across calls (deterministic, order-preserved)', () => {
    expect(telemetrySpanMeteredObjectId('p', 't', 's')).toBe(
      telemetrySpanMeteredObjectId('p', 't', 's'),
    );
    expect(telemetryRecordMeteredObjectId('metrics', 'p', 'ik', 3)).toBe(
      telemetryRecordMeteredObjectId('metrics', 'p', 'ik', 3),
    );
  });

  it('exposes the fixed telemetry meter', () => {
    expect(TELEMETRY_RECORDS_METER).toBe('telemetry_records');
  });

  it('accepts valid ranges and rejects malformed ones before building ids', () => {
    expect(() => assertTelemetrySegmentRange(0, 5)).not.toThrow();
    expect(() => assertTelemetrySegmentRange(3, 0)).not.toThrow();
    expect(() => assertTelemetrySegmentRange(-1, 1)).toThrow();
    expect(() => assertTelemetrySegmentRange(0.5, 1)).toThrow();
    expect(() => assertTelemetrySegmentRange(Number.MAX_SAFE_INTEGER, 1)).toThrow();
  });
});
