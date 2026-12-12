import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayRequestSummary, GatewayResponseSummary } from './types.js';
import {
  decideGatewayTraceCaptureBeforeResponseBody,
  defaultGatewayTraceCaptureConfig,
  gatewayTraceCaptureIncludesModelReviews,
  shouldCaptureGatewayTrace,
} from './trace-capture.js';

describe('gateway trace capture pre-body decision', () => {
  it('skips successful responses by default', () => {
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        request: requestSummary(),
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('skip');
  });

  it('captures failed responses without waiting for the body', () => {
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: { mode: 'filtered' },
        request: requestSummary(),
        response: responseSummary({ status: 500 }),
      }),
    ).toBe('capture');
  });

  it('captures recovered requests when the recovered rule is selected', () => {
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: { mode: 'filtered', filters: [{ type: 'recovered_request' }] },
        request: requestSummary(),
        response: responseSummary({ status: 200 }),
        attemptSpans: [attemptSpan({ status: 'ERROR' })],
      }),
    ).toBe('capture');
  });

  it('treats a later block decision among multiple as blocking (audit first, block second)', () => {
    const req = requestSummary();
    req.guardrailDecisions = [
      { pluginId: 'provon.guard.semantic', action: 'audit', direction: 'output' },
      { pluginId: 'provon.guard.pii', action: 'block', direction: 'output' },
    ];
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: { mode: 'filtered' },
        request: req,
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('capture');
  });

  it('does not treat a audit-only list as blocking', () => {
    const req = requestSummary();
    req.guardrailDecisions = [
      {
        pluginId: 'provon.guard.semantic',
        action: 'audit',
        direction: 'output',
        wouldAction: 'block',
      },
    ];
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: { mode: 'filtered' },
        request: req,
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('skip');
  });

  it('captures blocked and failed requests by default, and all requests only on request', () => {
    for (const status of [200, 500]) {
      const input = { request: requestSummary(), response: responseSummary({ status }) };
      const expected = status >= 400 ? 'capture' : 'skip';
      expect(decideGatewayTraceCaptureBeforeResponseBody(input)).toBe(expected);
      expect(shouldCaptureGatewayTrace(input)).toBe(status >= 400);
      expect(
        decideGatewayTraceCaptureBeforeResponseBody({ ...input, traceCapture: { mode: 'all' } }),
      ).toBe('capture');
      expect(shouldCaptureGatewayTrace({ ...input, traceCapture: { mode: 'all' } })).toBe(true);
    }
  });

  it('captures a blocked request by default', () => {
    const req = requestSummary();
    req.guardrailDecisions = [
      { pluginId: 'provon.guard.word-list', action: 'block', direction: 'input' },
    ];
    expect(
      shouldCaptureGatewayTrace({
        request: req,
        response: responseSummary({ status: 409 }),
      }),
    ).toBe(true);
  });

  it('keeps model reviews in the retained trace unless disabled', () => {
    expect(gatewayTraceCaptureIncludesModelReviews(defaultGatewayTraceCaptureConfig())).toBe(true);
    expect(gatewayTraceCaptureIncludesModelReviews(undefined)).toBe(true);
    expect(
      gatewayTraceCaptureIncludesModelReviews({ mode: 'all', includeModelReviews: false }),
    ).toBe(false);
  });

  it('uses outcome filters when filtered config omits or empties its filters', () => {
    for (const filters of [undefined, []]) {
      expect(
        shouldCaptureGatewayTrace({
          traceCapture: { mode: 'filtered', filters },
          request: requestSummary(),
          response: responseSummary({ status: 500 }),
        }),
      ).toBe(true);
      expect(
        shouldCaptureGatewayTrace({
          traceCapture: { mode: 'filtered', filters },
          request: requestSummary(),
          response: responseSummary({ status: 200 }),
        }),
      ).toBe(false);
    }
  });

  it('requires the body for usage-dependent filters', () => {
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'tokens', op: 'gte', value: 1000 }],
        },
        request: requestSummary(),
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('needs_response_body');
  });

  it('requires the body for duration filters that do not already match', () => {
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'duration_ms', op: 'gte', value: 100 }],
        },
        request: requestSummary(),
        response: responseSummary({ status: 200, durationMs: 0 }),
      }),
    ).toBe('needs_response_body');
  });
});

function requestSummary(): GatewayRequestSummary {
  return {
    id: 'req_1',
    traceId: 'req_1',
    project: 'project_1',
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
    stream: false,
    bodySizeBytes: 0,
    bodyPreview: null,
    bodyAttachment: null,
    contextAttributes: {},
    guardrailDecisions: [],
    guardrailMode: 'off',
  };
}

function responseSummary(input: { status: number; durationMs?: number }): GatewayResponseSummary {
  return {
    status: input.status,
    responseModel: null,
    responseId: null,
    finishReasons: null,
    usage: undefined,
    bodySizeBytes: 0,
    bodyPreview: null,
    bodyAttachment: null,
    ttftMs: null,
    durationMs: input.durationMs ?? 0,
    errorType: null,
    errorClassification: null,
    genAI: undefined,
  };
}

function attemptSpan(input: { status: OTelSpan['status'] }): OTelSpan {
  return {
    user_id: null,
    conversation_id: null,
    trace_id: 'req_1',
    span_id: 'attempt_1',
    parent_span_id: 'req_1',
    name: 'attempt',
    kind: 'CLIENT',
    start_ms: 0,
    end_ms: 1,
    status: input.status,
    attributes: {},
    resource_attributes: {},
    scope_name: null,
    events: [],
    user: null,
    gen_ai: null,
  };
}
