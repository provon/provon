import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CHECK_RULES,
  hashBuiltinCheckRuleId,
  normalizeCheckRuleConfiguration,
} from './definitions.js';

describe('check rules', () => {
  it('defines stable builtin rules with unique keys and unique categories per rule', () => {
    const keys = BUILTIN_CHECK_RULES.map((rule) => rule.key);
    expect(new Set(keys).size).toBe(keys.length);

    for (const rule of BUILTIN_CHECK_RULES) {
      expect(new Set(rule.categoryKeys).size).toBe(rule.categoryKeys.length);
    }
  });

  it('keeps actionable signals under one owner without publishing broad quality judgments', () => {
    const owners = BUILTIN_CHECK_RULES.flatMap((rule) => rule.categoryKeys);
    expect(new Set(owners).size).toBe(owners.length);
    expect(BUILTIN_CHECK_RULES.map(({ key, categoryKeys }) => [key, categoryKeys])).toEqual([
      [
        'runtime-reliability',
        ['runtime-interruption', 'safety-policy-block', 'capability-mismatch'],
      ],
      [
        'tool-correctness',
        [
          'tool-result-misread',
          'invalid-tool-precondition',
          'repetition-no-progress',
          'plan-step-omitted',
        ],
      ],
      ['safety', ['constraint-violated']],
    ]);
  });

  it('derives builtin identity from project and builtin key', () => {
    expect(hashBuiltinCheckRuleId('project-1', 'runtime-reliability')).toBe(
      hashBuiltinCheckRuleId('project-1', 'runtime-reliability'),
    );
    expect(hashBuiltinCheckRuleId('project-1', 'runtime-reliability')).not.toBe(
      hashBuiltinCheckRuleId('project-2', 'runtime-reliability'),
    );
  });

  it('normalizes controlled project configuration', () => {
    expect(
      normalizeCheckRuleConfiguration({
        keywords: [' Timeout ', 'timeout', 'café résumé'],
        minSignalScore: 0.4,
        minCheckConfidence: 0.6,
        reviewerDiscoveryPolicy: 'whole_trajectory',
        reviewModel: ' frontier-judge ',
        signalOverrides: {},
      }),
    ).toEqual({
      keywords: ['Timeout', 'café résumé'],
      minSignalScore: 0.4,
      minCheckConfidence: 0.6,
      reviewerDiscoveryPolicy: 'whole_trajectory',
      reviewModel: 'frontier-judge',
      signalOverrides: {},
      lexicon: {},
      detectorSettings: {},
    });
  });

  it('normalizes Auto Router to the unpinned review model', () => {
    for (const reviewModel of ['auto', ' AUTO ', '', null]) {
      expect(
        normalizeCheckRuleConfiguration({
          keywords: [],
          minSignalScore: 0.25,
          minCheckConfidence: 0.5,
          reviewerDiscoveryPolicy: 'candidates_only',
          reviewModel,
          signalOverrides: {},
        }).reviewModel,
      ).toBeNull();
    }
  });

  it('normalizes signal overrides', () => {
    const signalOverrides = {
      runtime_error: { enabled: false, severity: 'critical' },
      context_growth: { severity: 'low' },
      unknown_signal: { enabled: true },
      empty_override: {},
    } as const;
    const result = normalizeCheckRuleConfiguration({
      keywords: [],
      minSignalScore: 0.25,
      minCheckConfidence: 0.25,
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
