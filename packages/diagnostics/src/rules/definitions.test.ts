import { describe, expect, it } from 'vitest';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
  normalizeDiagnosticRuleConfiguration,
} from './definitions.js';

describe('diagnostic rules', () => {
  it('defines stable builtin rules with unique keys and unique categories per rule', () => {
    const keys = BUILTIN_DIAGNOSTIC_RULES.map((rule) => rule.key);
    expect(new Set(keys).size).toBe(keys.length);

    for (const rule of BUILTIN_DIAGNOSTIC_RULES) {
      expect(new Set(rule.categoryKeys).size).toBe(rule.categoryKeys.length);
    }
  });

  it('keeps omitted-plan-step detection reachable from the default task rule', () => {
    const taskRule = BUILTIN_DIAGNOSTIC_RULES.find((rule) => rule.key === 'task-fulfillment');
    expect(taskRule?.categoryKeys).toContain('plan-step-omitted');
  });

  it('derives builtin identity from project and builtin key', () => {
    expect(hashBuiltinDiagnosticRuleId('project-1', 'runtime-reliability')).toBe(
      hashBuiltinDiagnosticRuleId('project-1', 'runtime-reliability'),
    );
    expect(hashBuiltinDiagnosticRuleId('project-1', 'runtime-reliability')).not.toBe(
      hashBuiltinDiagnosticRuleId('project-2', 'runtime-reliability'),
    );
  });

  it('normalizes controlled project configuration', () => {
    expect(
      normalizeDiagnosticRuleConfiguration({
        keywords: [' Timeout ', 'timeout', 'café résumé'],
        minSignalScore: 0.4,
        minDiagnosticConfidence: 0.6,
        reviewerDiscoveryPolicy: 'whole_trajectory',
        reviewModel: ' frontier-judge ',
        signalOverrides: {},
      }),
    ).toEqual({
      keywords: ['Timeout', 'café résumé'],
      minSignalScore: 0.4,
      minDiagnosticConfidence: 0.6,
      recordDestination: 'finding',
      reviewerDiscoveryPolicy: 'whole_trajectory',
      reviewModel: 'frontier-judge',
      signalOverrides: {},
      lexicon: {},
      detectorSettings: {},
    });
  });

  it('defaults an absent or invalid record destination to finding and accepts trace', () => {
    const base = {
      keywords: [],
      minSignalScore: 0.25,
      minDiagnosticConfidence: 0.5,
      reviewerDiscoveryPolicy: 'candidates_only' as const,
      reviewModel: null,
      signalOverrides: {},
    };
    expect(normalizeDiagnosticRuleConfiguration({ ...base } as never).recordDestination).toBe(
      'finding',
    );
    expect(
      normalizeDiagnosticRuleConfiguration({ ...base, recordDestination: 'trace' })
        .recordDestination,
    ).toBe('trace');
    expect(
      normalizeDiagnosticRuleConfiguration({ ...base, recordDestination: 'bogus' } as never)
        .recordDestination,
    ).toBe('finding');
  });

  it('normalizes signal overrides', () => {
    const signalOverrides = {
      runtime_error: { enabled: false, severity: 'critical' },
      context_growth: { severity: 'low' },
      unknown_signal: { enabled: true },
      empty_override: {},
    } as const;
    const result = normalizeDiagnosticRuleConfiguration({
      keywords: [],
      minSignalScore: 0.25,
      minDiagnosticConfidence: 0.25,
      reviewerDiscoveryPolicy: 'candidates_only',
      reviewModel: null,
      signalOverrides,
    });
    expect(result.reviewerDiscoveryPolicy).toBe('candidates_only');
    expect(result.signalOverrides.runtime_error).toEqual({ enabled: false, severity: 'critical' });
    expect(result.signalOverrides.context_growth).toEqual({ severity: 'low' });
    // Unknown signal kinds are preserved (validation happens at the API layer)
    expect(result.signalOverrides.unknown_signal).toEqual({ enabled: true });
    // Empty overrides are removed
    expect(result.signalOverrides.empty_override).toBeUndefined();
  });
});
