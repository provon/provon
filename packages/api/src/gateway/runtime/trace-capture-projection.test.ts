import { describe, expect, it } from 'vitest';
import { projectGatewayTraceCapture } from './trace-capture-projection.js';

describe('projectGatewayTraceCapture', () => {
  it('projects the default guardrail evidence policy when nothing is configured', () => {
    expect(projectGatewayTraceCapture({})).toEqual({
      mode: 'filtered',
      filters: [
        { type: 'guardrail_action', actions: ['block', 'audit'] },
        { type: 'failed_response' },
      ],
      includeModelReviews: true,
    });
  });

  it('translates selected actions, failure and review switches', () => {
    const projected = projectGatewayTraceCapture({
      observability: { traceCapture: { mode: 'filtered', filters: [] } },
      guardrails: {
        mode: 'enforce',
        evidenceCapture: {
          actions: ['ask', 'transform', 'block'],
          includeFailed: false,
          includeModelReviews: false,
        },
      },
    });
    expect(projected).toEqual({
      mode: 'filtered',
      filters: [{ type: 'guardrail_action', actions: ['block', 'ask', 'transform'] }],
      includeModelReviews: false,
    });
  });

  it('preserves diagnostic filters and merges the evidence filters', () => {
    const projected = projectGatewayTraceCapture({
      observability: {
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'duration_ms', op: 'gte', value: 1000 }],
        },
      },
      guardrails: {
        mode: 'audit',
        evidenceCapture: { actions: ['audit'], includeFailed: true, includeModelReviews: true },
      },
    });
    expect(projected.filters).toEqual([
      { type: 'duration_ms', op: 'gte', value: 1000 },
      { type: 'guardrail_action', actions: ['audit'] },
      { type: 'failed_response' },
    ]);
  });

  it('keeps the master mode authoritative', () => {
    for (const mode of ['off', 'all'] as const) {
      expect(
        projectGatewayTraceCapture({
          observability: { traceCapture: { mode } },
          guardrails: { mode: 'enforce' },
        }).mode,
      ).toBe(mode);
    }
  });

  it('emits no evidence filters when the policy selects nothing', () => {
    const projected = projectGatewayTraceCapture({
      guardrails: {
        mode: 'enforce',
        evidenceCapture: { actions: [], includeFailed: false, includeModelReviews: false },
      },
    });
    expect(projected.filters).toEqual([]);
    expect(projected.includeModelReviews).toBe(false);
  });
});
