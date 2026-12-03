import { describe, expect, it } from 'vitest';

import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';

import { spanFromOutlineRow, type SpanOutlineRow } from './trace-read-model.js';

function baseOutlineRow(overrides: Partial<SpanOutlineRow> = {}): SpanOutlineRow {
  const row: SpanOutlineRow = {
    project_id: 'protest',
    trace_id: 'trace_1',
    span_id: 'span_1',
    parent_span_id: null,
    name: 'chat',
    kind: 'SERVER',
    start_ms: 10,
    end_ms: 20,
    status: 'OK',
    user_id: null,
    user_hash: null,
    conversation_id: null,
    scope_name: null,
    span_type: null,
    operation_name: null,
    provider_name: null,
    request_model: null,
    response_model: null,
    agent_id: null,
    agent_name: null,
    workflow_name: null,
    tool_name: null,
    tool_type: null,
    data_source_id: null,
    output_type: null,
    server_address: null,
    response_id: null,
    stream: null,
    error_type: null,
    input_tokens: null,
    output_tokens: null,
    reasoning_output_tokens: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    input_cost_usd: null,
    output_cost_usd: null,
    reasoning_output_cost_usd: null,
    cache_creation_input_cost_usd: null,
    cache_read_input_cost_usd: null,
    total_cost_usd: null,
    matched_model_name: null,
    events_json: '[]',
    pricing_source: null,
    cost_metadata_json: null,
    raw_span_json: null,
    ...overrides,
  };
  return row;
}

describe('spanFromOutlineRow', () => {
  it('hydrates full attributes and GenAI payload when the raw JSON survived outline selection', () => {
    const normalized = normalizeTelemetrySpan({
      trace_id: 'trace_1',
      span_id: 'span_1',
      name: 'chat',
      kind: 'SERVER',
      start_ms: 1,
      end_ms: 2,
      attributes: {
        'custom.tenant': 'acme',
        'custom.region': 'eu',
        'gen_ai.request.model': 'gpt-4o-mini',
      },
    });
    const span = spanFromOutlineRow(baseOutlineRow({ raw_span_json: JSON.stringify(normalized) }));

    expect(span.attributes).toMatchObject({ 'custom.tenant': 'acme', 'custom.region': 'eu' });
    expect(span.gen_ai).not.toBeNull();
  });

  it('reconstructs non-semantic spans from hot columns without fabricating payload attributes', () => {
    const span = spanFromOutlineRow(
      baseOutlineRow({
        span_type: 'inference',
        operation_name: 'chat',
        request_model: 'gpt-4o-mini',
        input_tokens: 12,
        output_tokens: 7,
      }),
    );

    expect(span.attributes).toEqual({});
    expect(span.resource_attributes).toEqual({});
    expect(span.gen_ai?.request.model).toBe('gpt-4o-mini');
    expect(span.gen_ai?.usage.input_tokens).toBe(12);
    expect(span.gen_ai?.usage.output_tokens).toBe(7);
  });

  it('emits a null GenAI payload when no semantic hot columns are present', () => {
    const span = spanFromOutlineRow(baseOutlineRow());

    expect(span.gen_ai).toBeNull();
    expect(span.attributes).toEqual({});
    expect(span.resource_attributes).toEqual({});
  });
});
