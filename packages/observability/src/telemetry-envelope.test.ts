import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
  TELEMETRY_ENVELOPE_SCHEMA_VERSION,
  createNormalizedTelemetryEnvelope,
  type TelemetryPayloadDescriptor,
} from './telemetry-envelope.js';

const PROJECT_ID = 'project_test';
const PAYLOAD: TelemetryPayloadDescriptor = {
  ref: { type: 'inline' },
  schemaVersion: NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
  source: { type: 'gateway', requestId: 'request_1' },
};

describe('telemetry envelope contract', () => {
  it('creates normalized trace envelopes', () => {
    const record = spanRecord();

    expect(
      createNormalizedTelemetryEnvelope({
        projectId: PROJECT_ID,
        record,
        payload: PAYLOAD,
      }),
    ).toMatchObject({
      schemaVersion: TELEMETRY_ENVELOPE_SCHEMA_VERSION,
      layer: 'normalized',
      projectId: PROJECT_ID,
      signal: 'traces',
      observedTimeMs: record.start_ms,
      payload: PAYLOAD,
      record,
      eventId: expect.stringMatching(/^telemetry:/),
    });
  });

  it('keeps event ids deterministic while distinguishing source ordinals', () => {
    const record = spanRecord();
    const first = createNormalizedTelemetryEnvelope({
      projectId: PROJECT_ID,
      record,
      payload: PAYLOAD,
      sourceOrdinal: 0,
    });
    const second = createNormalizedTelemetryEnvelope({
      projectId: PROJECT_ID,
      record,
      payload: PAYLOAD,
      sourceOrdinal: 0,
    });
    const duplicate = createNormalizedTelemetryEnvelope({
      projectId: PROJECT_ID,
      record,
      payload: PAYLOAD,
      sourceOrdinal: 1,
    });

    expect(second.eventId).toBe(first.eventId);
    expect(duplicate.eventId).not.toBe(first.eventId);
  });
});

function spanRecord(): OTelSpan {
  return {
    user_id: null,
    conversation_id: null,
    trace_id: 'trace-1',
    span_id: 'span-1',
    parent_span_id: null,
    name: 'span',
    kind: 'INTERNAL',
    start_ms: 1,
    end_ms: 2,
    status: 'UNSET',
    attributes: {},
    resource_attributes: {},
    scope_name: null,
    events: [],
  };
}
