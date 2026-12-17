import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUARDRAIL_RECORD_DESTINATION,
  normalizeGuardrailRecordDestination,
  recordDestinationPublishesFinding,
} from './recording.js';

describe('normalizeGuardrailRecordDestination', () => {
  it('defaults to trace', () => {
    expect(DEFAULT_GUARDRAIL_RECORD_DESTINATION).toBe('trace');
    expect(normalizeGuardrailRecordDestination(undefined)).toBe('trace');
    expect(normalizeGuardrailRecordDestination(null)).toBe('trace');
    expect(normalizeGuardrailRecordDestination('nope')).toBe('trace');
  });

  it('accepts the two known destinations', () => {
    expect(normalizeGuardrailRecordDestination('trace')).toBe('trace');
    expect(normalizeGuardrailRecordDestination('finding')).toBe('finding');
  });
});

describe('recordDestinationPublishesFinding', () => {
  it('is true only for finding', () => {
    expect(recordDestinationPublishesFinding('finding')).toBe(true);
    expect(recordDestinationPublishesFinding('trace')).toBe(false);
    expect(recordDestinationPublishesFinding(undefined)).toBe(false);
  });
});
