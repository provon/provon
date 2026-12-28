import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CHECK_RULES,
  defaultCheckRuleConfiguration,
  hashBuiltinCheckRuleId,
  normalizeCheckRuleConfiguration,
} from './definitions.js';
import {
  canonicalToCheckConfiguration,
  canonicalToCheckRule,
  checkRuleToCanonical,
} from './projection.js';

const projectId = 'proj-1';

describe('check rule projection round trip', () => {
  it.each(BUILTIN_CHECK_RULES)(
    'round-trips the default configuration of $key without loss',
    (definition) => {
      const id = hashBuiltinCheckRuleId(projectId, definition.key);
      const configuration = normalizeCheckRuleConfiguration(definition.defaultConfiguration);
      const canonical = checkRuleToCanonical({
        id,
        key: definition.key,
        status: 'enabled',
        configuration,
      });

      expect(canonical.key).toBe(definition.key);
      expect(canonical.enabled).toBe(true);
      expect(canonical.trigger).toBe('conversation_settled');

      const restored = canonicalToCheckConfiguration(canonical);
      expect(restored).toEqual(configuration);

      const native = canonicalToCheckRule(canonical);
      expect(native).toMatchObject({
        id,
        key: definition.key,
        name: definition.name,
        description: definition.description,
        status: 'enabled',
        categoryKeys: [...definition.categoryKeys],
      });
      expect(native.configuration).toEqual(configuration);
    },
  );

  it('preserves keywords, dual thresholds, review policy/model and extension bags', () => {
    const configuration = normalizeCheckRuleConfiguration({
      ...defaultCheckRuleConfiguration(),
      keywords: ['Timeout', 'timeout', 'payment failed'],
      minSignalScore: 0.42,
      minCheckConfidence: 0.71,
      reviewerDiscoveryPolicy: 'whole_trajectory',
      reviewModel: 'frontier-judge',
      signalOverrides: {
        'plan-step-omitted': { enabled: false, severity: 'high' },
      },
      lexicon: {
        locales: ['en', 'zh'],
        disableBuiltinIds: ['cue-x'],
        extraTables: { success: [{ id: 'custom-success', phrase: 'done deal' }] },
      },
      detectorSettings: {},
    });

    const canonical = checkRuleToCanonical({
      id: 'ckrl-custom',
      key: 'tool-correctness',
      status: 'enabled',
      configuration,
    });

    expect(canonical.match?.keywords).toEqual(['Timeout', 'payment failed']);
    expect(canonical.adjudication.threshold).toBe(0.42);
    expect(canonical.adjudication.minConfidence).toBe(0.71);

    const restored = canonicalToCheckConfiguration(canonical);
    expect(restored).toEqual(configuration);
    expect(restored.keywords).toEqual(['Timeout', 'payment failed']);
    expect(restored.reviewModel).toBe('frontier-judge');
    expect(restored.reviewerDiscoveryPolicy).toBe('whole_trajectory');
    expect(restored.signalOverrides).toEqual({
      'plan-step-omitted': { enabled: false, severity: 'high' },
    });
    expect(restored.lexicon).toEqual(configuration.lexicon);
  });

  it('maps a disabled status and falls back to safe defaults for sparse rules', () => {
    const canonical = checkRuleToCanonical({
      id: 'ckrl-off',
      key: 'safety',
      status: 'disabled',
      configuration: defaultCheckRuleConfiguration(),
    });
    expect(canonical.enabled).toBe(false);
    expect(canonicalToCheckRule(canonical).status).toBe('disabled');

    const sparse = { ...canonical, adjudication: { failPolicy: 'closed' as const } };
    const configuration = canonicalToCheckConfiguration(sparse);
    expect(configuration.minSignalScore).toBe(0.25);
    expect(configuration.minCheckConfidence).toBe(0.5);
    expect(configuration.reviewerDiscoveryPolicy).toBe('candidates_only');
    expect(configuration.reviewModel).toBeNull();
  });
});
