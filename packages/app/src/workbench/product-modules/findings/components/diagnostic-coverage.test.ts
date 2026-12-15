import { describe, expect, it } from 'vitest';
import { BUILTIN_DIAGNOSTIC_RULES } from '@provon/diagnostics/rules/definitions';
import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
import {
  activeFamilyCount,
  isRecommendedCoverage,
  noiseLevel,
  recommendedConfiguration,
  totalDetectionTypeCount,
  withCategoryChange,
  withConfidence,
} from './diagnostic-coverage';

function makeRule(
  key: DiagnosticRule['key'],
  overrides: Partial<DiagnosticRule> = {},
  configurationOverrides: Partial<DiagnosticRule['configuration']> = {},
): DiagnosticRule {
  const definition = BUILTIN_DIAGNOSTIC_RULES.find((entry) => entry.key === key)!;
  return {
    id: `${key}-id`,
    key,
    name: definition.name,
    description: definition.description,
    status: 'enabled',
    categoryKeys: [...definition.categoryKeys],
    configuration: {
      ...definition.defaultConfiguration,
      ...configurationOverrides,
    },
    ...overrides,
  };
}

function allRules(): DiagnosticRule[] {
  return BUILTIN_DIAGNOSTIC_RULES.map((definition) => makeRule(definition.key));
}

describe('coverage summary', () => {
  it('counts active families and bound detection types', () => {
    const rules = allRules();
    expect(activeFamilyCount(rules)).toBe(5);
    expect(totalDetectionTypeCount(rules)).toBe(13);
    rules[0]!.status = 'disabled';
    expect(activeFamilyCount(rules)).toBe(4);
  });
});

describe('noiseLevel', () => {
  it('maps the seeded balanced default', () => {
    expect(noiseLevel(allRules())).toBe('balanced');
  });

  it('maps uniform presets and reports custom on divergence', () => {
    const sensitive = allRules().map((rule) =>
      makeRule(rule.key, {}, { minDiagnosticConfidence: 0.25 }),
    );
    expect(noiseLevel(sensitive)).toBe('sensitive');

    const diverged = allRules().map((rule, index) =>
      makeRule(rule.key, {}, { minDiagnosticConfidence: index === 0 ? 0.25 : 0.7 }),
    );
    expect(noiseLevel(diverged)).toBe('custom');
  });
});

describe('isRecommendedCoverage', () => {
  it('accepts the seeded profile', () => {
    expect(isRecommendedCoverage(allRules())).toBe(true);
  });

  it('rejects a disabled family', () => {
    const rules = allRules().map((rule, index) =>
      index === 2 ? { ...rule, status: 'disabled' as const } : rule,
    );
    expect(isRecommendedCoverage(rules)).toBe(false);
  });

  it('rejects narrowed keywords, a concrete model and tuned overrides', () => {
    const keywords = allRules().map((rule) =>
      rule.key === 'safety'
        ? { ...rule, configuration: { ...rule.configuration, keywords: ['payment'] } }
        : rule,
    );
    expect(isRecommendedCoverage(keywords)).toBe(false);

    const model = allRules().map((rule) =>
      rule.key === 'safety'
        ? { ...rule, configuration: { ...rule.configuration, reviewModel: 'openai/gpt' } }
        : rule,
    );
    expect(isRecommendedCoverage(model)).toBe(false);

    const overridden = allRules().map((rule) =>
      rule.key === 'safety'
        ? {
            ...rule,
            configuration: {
              ...rule.configuration,
              signalOverrides: { 'constraint-violated': { severity: 'low' } },
            },
          }
        : rule,
    );
    expect(isRecommendedCoverage(overridden)).toBe(false);
  });
});

describe('configuration helpers', () => {
  it('withConfidence keeps the rest of the configuration', () => {
    const config = allRules()[0]!.configuration;
    expect(withConfidence(config, 0.7).minDiagnosticConfidence).toBe(0.7);
    expect(withConfidence(config, 0.7).keywords).toEqual([]);
  });

  it('toggles a category and drops the override when restored', () => {
    const rule = makeRule('safety');
    let config = withCategoryChange(rule.configuration, 'constraint-violated', {
      enabled: false,
    });
    expect(config.signalOverrides['constraint-violated']).toEqual({ enabled: false });
    config = withCategoryChange(config, 'constraint-violated', { enabled: true });
    expect(config.signalOverrides['constraint-violated']).toBeUndefined();
  });
});

describe('recommendedConfiguration', () => {
  it('resets coverage-owned fields and clears all family overrides', () => {
    const rule = makeRule(
      'tool-correctness',
      {},
      {
        minDiagnosticConfidence: 0.9,
        keywords: ['loop'],
        reviewModel: 'custom/model',
        minSignalScore: 0.18,
        reviewerDiscoveryPolicy: 'whole_trajectory',
        signalOverrides: {
          'repetition-no-progress': { enabled: false, severity: 'critical' },
          'tool-result-misread': { severity: 'high' },
        },
      },
    );
    const next = recommendedConfiguration(rule);
    expect(next.minDiagnosticConfidence).toBe(0.5);
    expect(next.keywords).toEqual([]);
    expect(next.reviewModel).toBeNull();
    expect(next.signalOverrides).toEqual({});
    // Internal fields not owned by the simple profile survive.
    expect(next.minSignalScore).toBe(0.18);
    expect(next.reviewerDiscoveryPolicy).toBe('whole_trajectory');
  });
});
