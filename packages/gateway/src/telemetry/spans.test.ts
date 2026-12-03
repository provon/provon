import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
  TELEMETRY_ENVELOPE_SCHEMA_VERSION,
} from '@provon/observability/telemetry-envelope';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { buildTraceSemanticProjection } from '@provon/observability/trace/semantic-projection';
import { buildTraceSummary } from '@provon/observability/trace-summary/projection';
import type {
  GatewayRequestSummary,
  GatewayResponseSummary,
  GatewayTelemetryInput,
} from './types.js';
import { gatewayNormalizedTraceTelemetry, gatewayTraceSpanInputs } from './spans.js';
import { GATEWAY_CALLER_CONTEXT_ATTRIBUTES } from '../request/context.js';

const PROJECT_ID = 'project_1';

describe('gateway telemetry envelopes', () => {
  it('wraps normalized Gateway span inputs as normalized trace envelopes', () => {
    const telemetry = telemetryInput();
    const spans = gatewayTraceSpanInputs(telemetry, [attemptSpan()]).map(normalizeTelemetrySpan);

    const normalized = gatewayNormalizedTraceTelemetry({
      projectId: PROJECT_ID,
      requestId: telemetry.request.id,
      spans,
    });

    expect(normalized.spans).toBe(spans);
    expect(normalized.eventIds).toEqual(normalized.envelopes.map((envelope) => envelope.eventId));
    expect(normalized.envelopes).toHaveLength(2);
    expect(normalized.envelopes[0]).toMatchObject({
      schemaVersion: TELEMETRY_ENVELOPE_SCHEMA_VERSION,
      layer: 'normalized',
      projectId: PROJECT_ID,
      signal: 'traces',
      observedTimeMs: telemetry.startedAtMs,
      payload: {
        ref: { type: 'inline' },
        schemaVersion: NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
        source: {
          type: 'gateway',
          requestId: telemetry.request.id,
        },
      },
      record: spans[0],
    });
    expect(normalized.envelopes[0]?.eventId).toMatch(/^telemetry:/);
    expect(normalized.envelopes[1]?.record).toBe(spans[1]);

    const [serverSpan, inferenceSpan] = normalized.spans;
    expect(serverSpan).toMatchObject({
      name: 'POST /v1/chat/completions',
      kind: 'SERVER',
      end_ms: 250,
    });
    expect(serverSpan?.gen_ai?.usage.input_tokens ?? null).toBeNull();
    expect(serverSpan?.attributes).toMatchObject({
      'gateway.operation.name': 'chat',
      'gateway.provider.name': 'openai',
      'gateway.request.model': 'gpt-4o',
      'gateway.response.model': 'gpt-4o',
    });
    // The SERVER span withholds GenAI attributes the gateway measures itself —
    // model, usage, cost, response. Attribute naming is not the test for that:
    // caller context is also spelled `gen_ai.*` and does belong here, so the
    // boundary is by role. See GATEWAY_CALLER_CONTEXT_ATTRIBUTES.
    const serverGenAIKeys = Object.keys(serverSpan?.attributes ?? {}).filter((key) =>
      key.startsWith('gen_ai.'),
    );
    expect(serverGenAIKeys.filter((key) => !GATEWAY_CALLER_CONTEXT_ATTRIBUTES.has(key))).toEqual(
      [],
    );

    expect(inferenceSpan).toMatchObject({
      name: 'chat gpt-4o',
      kind: 'CLIENT',
      start_ms: 110,
      end_ms: 250,
    });
    expect(inferenceSpan?.attributes).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.model': 'gpt-4o',
      'gen_ai.request.stream': true,
      'gen_ai.input.messages': [{ role: 'user', parts: [{ type: 'text', content: 'Hello' }] }],
      'gen_ai.output.messages': [{ role: 'assistant', parts: [{ type: 'text', content: 'Hi' }] }],
      'gen_ai.response.id': 'chatcmpl_1',
      'gen_ai.response.model': 'gpt-4o',
      'gen_ai.response.finish_reasons': ['stop'],
      'gen_ai.response.time_to_first_chunk': 0.02,
      'gen_ai.usage.input_tokens': 3,
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.cost.total.usd': 0.00003,
    });

    const semantic = buildTraceSemanticProjection({ spans: normalized.spans });
    expect(semantic.model_call_count).toBe(1);
    expect(semantic.steps.map((step) => step.span_id)).toEqual(['attempt_1']);

    expect(buildTraceSummary({ spans: normalized.spans })).toMatchObject({
      input_tokens: 3,
      output_tokens: 5,
      total_tokens: 8,
    });
  });

  it('surfaces slow-gate parallel check outcome and barrier reason on the SERVER span', () => {
    const raced = telemetryInput();
    raced.request.guardrailParallelChecks = {
      raced: true,
      barrierReason: null,
      failOpen: false,
    };
    const racedSpans = gatewayTraceSpanInputs(raced).map(normalizeTelemetrySpan);
    expect(racedSpans[0]?.attributes).toMatchObject({
      'provon.guard.parallel.raced': true,
      'provon.guard.parallel.fail_open': false,
    });
    // Null reasons are compacted out of OTel attributes (no null attribute
    // values); `raced: true` already implies no barrier was used.
    expect(racedSpans[0]?.attributes?.['provon.guard.parallel.barrier_reason']).toBeUndefined();

    const barrier = telemetryInput();
    barrier.request.guardrailParallelChecks = {
      raced: false,
      barrierReason: 'transform_rule',
      failOpen: true,
    };
    const barrierSpans = gatewayTraceSpanInputs(barrier).map(normalizeTelemetrySpan);
    expect(barrierSpans[0]?.attributes).toMatchObject({
      'provon.guard.parallel.raced': false,
      'provon.guard.parallel.barrier_reason': 'transform_rule',
      'provon.guard.parallel.fail_open': true,
    });

    // Without a registered slow gate the exchange carries no parallel-check attributes.
    const plainSpans = gatewayTraceSpanInputs(telemetryInput()).map(normalizeTelemetrySpan);
    expect(plainSpans[0]?.attributes?.['provon.guard.parallel.raced']).toBeUndefined();
  });

  it('keeps gateway envelope ids deterministic and distinguishes duplicate spans by ordinal', () => {
    const span = spanRecord({ trace_id: 'req_1', span_id: 'attempt_1' });
    const first = gatewayNormalizedTraceTelemetry({
      projectId: PROJECT_ID,
      requestId: 'req_1',
      spans: [span, span],
    });
    const second = gatewayNormalizedTraceTelemetry({
      projectId: PROJECT_ID,
      requestId: 'req_1',
      spans: [span, span],
    });

    expect(second.eventIds).toEqual(first.eventIds);
    expect(first.eventIds[0]).not.toBe(first.eventIds[1]);
  });
});

function telemetryInput(): GatewayTelemetryInput {
  return {
    request: requestSummary(),
    response: responseSummary(),
    startedAtMs: 100,
    endedAtMs: 250,
    cost: {
      input_cost_usd: 0.00001,
      output_cost_usd: 0.00002,
      reasoning_output_cost_usd: null,
      cache_creation_input_cost_usd: null,
      cache_read_input_cost_usd: null,
      total_cost_usd: 0.00003,
      cost_details: {},
      model_price_id: 'price_1',
      matched_model_name: 'openai/gpt-4o',
      pricing_tier_id: 'tier_default',
      pricing_tier_name: 'Provon',
      pricing_source: 'custom',
    },
  };
}

function requestSummary(): GatewayRequestSummary {
  return {
    id: 'req_1',
    traceId: 'req_1',
    project: PROJECT_ID,
    actorType: 'api_key',
    actorUserId: null,
    actorApiKeyId: 'key_1',
    provider: 'unified',
    upstreamProvider: 'openai',
    upstreamAuthType: 'byok',
    target: null,
    credential: null,
    method: 'POST',
    path: '/chat/completions',
    upstreamUrl: 'https://example.test/v1/chat/completions',
    requestModel: 'gpt-4o',
    stream: true,
    bodySizeBytes: 0,
    bodyPreview: null,
    bodyAttachment: null,
    contextAttributes: {},
    genAI: {
      inputMessages: [{ role: 'user', parts: [{ type: 'text', content: 'Hello' }] }],
    },
    guardrailDecisions: [],
    guardrailMode: 'off',
  };
}

function responseSummary(): GatewayResponseSummary {
  return {
    status: 200,
    responseModel: 'gpt-4o',
    responseId: 'chatcmpl_1',
    finishReasons: ['stop'],
    usage: { inputTokens: 3, outputTokens: 5 },
    bodySizeBytes: 0,
    bodyPreview: null,
    bodyAttachment: null,
    ttftMs: 30,
    durationMs: 150,
    errorType: null,
    errorClassification: null,
    genAI: {
      outputMessages: [{ role: 'assistant', parts: [{ type: 'text', content: 'Hi' }] }],
    },
  };
}

function attemptSpan(): OTelSpan {
  return spanRecord({
    trace_id: 'req_1',
    span_id: 'attempt_1',
    parent_span_id: 'req_1',
    name: 'chat gpt-4o',
    kind: 'CLIENT',
    start_ms: 110,
    end_ms: 220,
    status: 'OK',
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.model': 'gpt-4o',
    },
  });
}

function spanRecord(overrides: Partial<OTelSpan> = {}): OTelSpan {
  return {
    user_id: null,
    conversation_id: null,
    trace_id: 'req_1',
    span_id: 'span_1',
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
    ...overrides,
  };
}
