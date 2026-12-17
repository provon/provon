import { describe, expect, it } from 'vitest';
import { projectGatewayTraceCapture } from './trace-capture-projection.js';

const rule = (id: string, enabled: boolean, recordDestination?: 'trace' | 'finding') => ({
  id,
  enabled,
  ...(recordDestination ? { recordDestination } : {}),
});

describe('projectGatewayTraceCapture', () => {
  it('projects the supporting-evidence defaults when nothing is configured', () => {
    expect(projectGatewayTraceCapture({})).toEqual({
      mode: 'filtered',
      filters: [{ type: 'failed_response' }],
      includeModelReviews: true,
    });
  });

  it('builds a rule-scoped filter from enabled rules regardless of destination', () => {
    const projected = projectGatewayTraceCapture({
      guardrails: { evidenceCapture: { includeFailed: false, includeModelReviews: false } },
      rules: [
        rule('provon.guard.pii', true, 'finding'),
        rule('provon.guard.word-list', true),
        rule('provon.guard.secret-leak', false),
      ],
    });
    expect(projected).toEqual({
      mode: 'filtered',
      filters: [{ type: 'decision_rule', ruleIds: ['provon.guard.pii', 'provon.guard.word-list'] }],
      includeModelReviews: false,
    });
  });

  it('preserves diagnostic filters and appends the rule and failure filters', () => {
    const projected = projectGatewayTraceCapture({
      observability: {
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'duration_ms', op: 'gte', value: 1000 }],
        },
      },
      guardrails: { evidenceCapture: { includeFailed: true, includeModelReviews: true } },
      rules: [rule('provon.guard.pii', true)],
    });
    expect(projected.filters).toEqual([
      { type: 'duration_ms', op: 'gte', value: 1000 },
      { type: 'decision_rule', ruleIds: ['provon.guard.pii'] },
      { type: 'failed_response' },
    ]);
  });

  it('keeps the master mode authoritative', () => {
    for (const mode of ['off', 'all'] as const) {
      expect(
        projectGatewayTraceCapture({
          observability: { traceCapture: { mode } },
          rules: [rule('provon.guard.pii', true)],
        }).mode,
      ).toBe(mode);
    }
  });

  it('emits no retention filters when no rule is enabled and failures are excluded', () => {
    const projected = projectGatewayTraceCapture({
      guardrails: { evidenceCapture: { includeFailed: false, includeModelReviews: false } },
      rules: [rule('provon.guard.pii', false)],
    });
    expect(projected.filters).toEqual([]);
    expect(projected.includeModelReviews).toBe(false);
  });
});
