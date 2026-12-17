import { describe, expect, it } from 'vitest';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  defaultDiagnosticRuleConfiguration,
  hashBuiltinDiagnosticRuleId,
  normalizeDiagnosticRuleConfiguration,
} from './definitions.js';
import {
  canonicalToDiagnosticConfiguration,
  canonicalToDiagnosticRule,
  diagnosticRuleToCanonical,
} from './projection.js';

const projectId = 'proj-1';

describe('diagnostic rule projection round trip', () => {
  it.each(BUILTIN_DIAGNOSTIC_RULES)(
    'round-trips the default configuration of $key without loss',
    (definition) => {
      const id = hashBuiltinDiagnosticRuleId(projectId, definition.key);
      const configuration = normalizeDiagnosticRuleConfiguration(definition.defaultConfiguration);
      const canonical = diagnosticRuleToCanonical({
        id,
        key: definition.key,
        status: 'enabled',
        configuration,
      });

      expect(canonical.key).toBe(definition.key);
      expect(canonical.enabled).toBe(true);
      expect(canonical.trigger).toBe('conversation_settled');

      const restored = canonicalToDiagnosticConfiguration(canonical);
      expect(restored).toEqual(configuration);

      const native = canonicalToDiagnosticRule(canonical);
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
    const configuration = normalizeDiagnosticRuleConfiguration({
      ...defaultDiagnosticRuleConfiguration(),
      keywords: ['Timeout', 'timeout', 'payment failed'],
      minSignalScore: 0.42,
      minDiagnosticConfidence: 0.71,
      reviewerDiscoveryPolicy: 'whole_trajectory',
      reviewModel: 'frontier-judge',
      signalOverrides: {
        'unsupported-claim': { enabled: false, severity: 'high' },
      },
      lexicon: {
        locales: ['en', 'zh'],
        disableBuiltinIds: ['cue-x'],
        extraTables: { success: [{ id: 'custom-success', phrase: 'done deal' }] },
      },
      detectorSettings: {},
    });

    const canonical = diagnosticRuleToCanonical({
      id: 'dgrl-custom',
      key: 'answer-grounding',
      status: 'enabled',
      configuration,
    });

    expect(canonical.match?.keywords).toEqual(['Timeout', 'payment failed']);
    expect(canonical.adjudication.threshold).toBe(0.42);
    expect(canonical.adjudication.minConfidence).toBe(0.71);

    const restored = canonicalToDiagnosticConfiguration(canonical);
    expect(restored).toEqual(configuration);
    expect(restored.keywords).toEqual(['Timeout', 'payment failed']);
    expect(restored.reviewModel).toBe('frontier-judge');
    expect(restored.reviewerDiscoveryPolicy).toBe('whole_trajectory');
    expect(restored.signalOverrides).toEqual({
      'unsupported-claim': { enabled: false, severity: 'high' },
    });
    expect(restored.lexicon).toEqual(configuration.lexicon);
  });

  it('maps a disabled status and falls back to safe defaults for sparse rules', () => {
    const canonical = diagnosticRuleToCanonical({
      id: 'dgrl-off',
      key: 'safety',
      status: 'disabled',
      configuration: defaultDiagnosticRuleConfiguration(),
    });
    expect(canonical.enabled).toBe(false);
    expect(canonicalToDiagnosticRule(canonical).status).toBe('disabled');

    const sparse = { ...canonical, adjudication: { failPolicy: 'closed' as const } };
    const configuration = canonicalToDiagnosticConfiguration(sparse);
    expect(configuration.minSignalScore).toBe(0.25);
    expect(configuration.minDiagnosticConfidence).toBe(0.5);
    expect(configuration.reviewerDiscoveryPolicy).toBe('candidates_only');
    expect(configuration.reviewModel).toBeNull();
  });
});
