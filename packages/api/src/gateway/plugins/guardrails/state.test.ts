import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  appendGuardrailDecision,
  appendModelReviewSpans,
  ensureModelReviewSpans,
  guardrailDecisionsOf,
  guardrailMode,
  modelReviewSpansOf,
  registerGuardrailObservation,
  GUARDRAIL_STATE,
} from './state.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makePluginContext(
  overrides: Partial<GatewayPipelineContext> = {},
): GatewayPipelineContext {
  return {
    request: new Request('https://gateway.test/chat/completions'),
    path: '/chat/completions',
    requestId: 'req-plugin',
    startedAtMs: 1000,
    requestBodyText: '',
    attempts: [],
    state: new Map<string, unknown>(),
    requestContext: {
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'key-plugin',
        apiKeyCapabilities: ['gateway:invoke'],
        apiKeyScope: { type: 'project', orgId: TEST_ORG_ID, projectId: TEST_PROJECT_ID },
        accessState: 'active',
      },
    },
    ...overrides,
  };
}

describe('guardrail request state', () => {
  it('preserves decision order and registered observation promises', () => {
    const ctx = makePluginContext();
    expect(guardrailMode(ctx)).toBe('off');
    const first = {
      pluginId: 'one',
      action: 'audit' as const,
      direction: 'input' as const,
      category: 'test',
    };
    const second = { ...first, pluginId: 'two' };
    appendGuardrailDecision(ctx, first);
    appendGuardrailDecision(ctx, second);
    expect(guardrailDecisionsOf(ctx)).toEqual([first, second]);
    const task = Promise.resolve();
    registerGuardrailObservation(ctx, task);
    expect(ctx.state.get(GUARDRAIL_STATE.observations)).toEqual([task]);
  });
});

describe('model review span list identity', () => {
  function span(id: string): OTelSpan {
    return { span_id: id } as OTelSpan;
  }

  it('keeps the settle snapshot live when a late review appends after settle', () => {
    const ctx = makePluginContext();
    // Telemetry settle takes the list reference before streaming/background
    // output reviews finish and append their spans.
    const settleSnapshot = ensureModelReviewSpans(ctx);

    appendModelReviewSpans(ctx, [span('review-late')]);

    expect(settleSnapshot).toHaveLength(1);
    expect(settleSnapshot[0]?.span_id).toBe('review-late');
    expect(modelReviewSpansOf(ctx)).toBe(settleSnapshot);
  });

  it('reuses the existing list when reviews appended before settle', () => {
    const ctx = makePluginContext();
    appendModelReviewSpans(ctx, [span('review-early')]);
    const settleSnapshot = ensureModelReviewSpans(ctx);

    appendModelReviewSpans(ctx, [span('review-late')]);

    expect(settleSnapshot.map((item) => item.span_id)).toEqual(['review-early', 'review-late']);
    expect(modelReviewSpansOf(ctx)).toBe(settleSnapshot);
  });

  it('does not store state for an empty append', () => {
    const ctx = makePluginContext();
    appendModelReviewSpans(ctx, []);
    expect(ctx.state.has(GUARDRAIL_STATE.modelReviewSpans)).toBe(false);
  });
});
