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
        traceCapture: { mode: 'filtered', filters: [{ type: 'failed_response' }] },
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

  it('captures when any decision carries a selected action (audit first, block second)', () => {
    const req = requestSummary();
    req.decisionActions = ['audit', 'block'];
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'decision_action', actions: ['block', 'audit'] }],
        },
        request: req,
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('capture');
  });

  it('does not match an audit-only decision against a block-only action set', () => {
    const req = requestSummary();
    req.decisionActions = ['audit'];
    expect(
      decideGatewayTraceCaptureBeforeResponseBody({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'decision_action', actions: ['block'] }],
        },
        request: req,
        response: responseSummary({ status: 200 }),
      }),
    ).toBe('skip');
  });

  it('captures audit-mode guardrail matches when audit is a selected action', () => {
    const req = requestSummary();
    req.decisionActions = ['audit'];
    const input = {
      traceCapture: {
        mode: 'filtered' as const,
        filters: [{ type: 'decision_action' as const, actions: ['audit'] }],
      },
      request: req,
      response: responseSummary({ status: 200 }),
    };
    expect(shouldCaptureGatewayTrace(input)).toBe(true);
    expect(decideGatewayTraceCaptureBeforeResponseBody(input)).toBe('capture');
  });

  it('matches ask and transform actions through the same action-set filter', () => {
    for (const action of ['ask', 'transform'] as const) {
      const req = requestSummary();
      req.decisionActions = [action];
      expect(
        shouldCaptureGatewayTrace({
          traceCapture: {
            mode: 'filtered',
            filters: [{ type: 'decision_action', actions: [action] }],
          },
          request: req,
          response: responseSummary({ status: 200 }),
        }),
      ).toBe(true);
    }
  });

  /** The API projection of a capability's default evidence policy. */
  const defaultEvidenceProjection = {
    mode: 'filtered' as const,
    filters: [
      { type: 'decision_action' as const, actions: ['block', 'audit'] },
      { type: 'failed_response' as const },
    ],
  };

  it('captures blocked and failed requests under the projected default evidence policy', () => {
    for (const status of [200, 500]) {
      const input = {
        traceCapture: defaultEvidenceProjection,
        request: requestSummary(),
        response: responseSummary({ status }),
      };
      const expected = status >= 400 ? 'capture' : 'skip';
      expect(decideGatewayTraceCaptureBeforeResponseBody(input)).toBe(expected);
      expect(shouldCaptureGatewayTrace(input)).toBe(status >= 400);
      expect(
        decideGatewayTraceCaptureBeforeResponseBody({ ...input, traceCapture: { mode: 'all' } }),
      ).toBe('capture');
      expect(shouldCaptureGatewayTrace({ ...input, traceCapture: { mode: 'all' } })).toBe(true);
    }
  });

  it('captures a blocked request when block is a selected action', () => {
    const req = requestSummary();
    req.decisionActions = ['block'];
    expect(
      shouldCaptureGatewayTrace({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'decision_action', actions: ['block'] }],
        },
        request: req,
        response: responseSummary({ status: 409 }),
      }),
    ).toBe(true);
  });

  it('captures when a decision comes from a selected rule id', () => {
    const req = requestSummary();
    req.decisionRuleIds = ['provon.guard.pii', 'provon.guard.word-list'];
    const base = {
      traceCapture: {
        mode: 'filtered' as const,
        filters: [{ type: 'decision_rule' as const, ruleIds: ['provon.guard.pii'] }],
      },
      request: req,
      response: responseSummary({ status: 200 }),
    };
    expect(shouldCaptureGatewayTrace(base)).toBe(true);
    expect(
      shouldCaptureGatewayTrace({
        ...base,
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'decision_rule', ruleIds: ['provon.guard.secret-leak'] }],
        },
      }),
    ).toBe(false);
  });

  it('keeps model reviews in the retained trace unless disabled', () => {
    expect(gatewayTraceCaptureIncludesModelReviews(defaultGatewayTraceCaptureConfig())).toBe(true);
    expect(gatewayTraceCaptureIncludesModelReviews(undefined)).toBe(true);
    expect(
      gatewayTraceCaptureIncludesModelReviews({ mode: 'all', includeModelReviews: false }),
    ).toBe(false);
  });

  it('retains nothing when a filtered config omits or empties its filters', () => {
    for (const filters of [undefined, []]) {
      expect(
        shouldCaptureGatewayTrace({
          traceCapture: { mode: 'filtered', filters },
          request: requestSummary(),
          response: responseSummary({ status: 500 }),
        }),
      ).toBe(false);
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
    decisionActions: [],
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
