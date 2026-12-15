/**
 * User-facing diagnostic coverage model for the Findings Rules drawer.
 *
 * Findings are problems aggregated from recorded traces. A built-in Rule is a
 * failure family the scanner can detect; the simple controls here tune the
 * whole coverage profile (which families run and how strict publication is)
 * without coupling to any particular trace source or runtime enforcement
 * domain. Per-family keywords, signal overrides and exact thresholds remain in
 * the expanded family card.
 */
import type {
  DiagnosticRule,
  DiagnosticRuleConfiguration,
  SignalOverride,
} from '@provon/diagnostics/rules/definitions';
import { RECOMMENDED_DIAGNOSTIC_CONFIDENCE } from '@provon/diagnostics/rules/definitions';
import type { FindingSeverity } from '@provon/diagnostics/types';

export type NoiseLevelId = 'sensitive' | 'balanced' | 'strict';

export interface NoiseLevel {
  id: NoiseLevelId;
  confidence: number;
  label: string;
  hint: string;
}

export const NOISE_LEVELS: readonly NoiseLevel[] = [
  {
    id: 'sensitive',
    confidence: 0.25,
    label: 'Sensitive',
    hint: 'More candidates, more noise.',
  },
  {
    id: 'balanced',
    confidence: RECOMMENDED_DIAGNOSTIC_CONFIDENCE,
    label: 'Balanced',
    hint: 'Recommended balance.',
  },
  {
    id: 'strict',
    confidence: 0.7,
    label: 'Strict',
    hint: 'Fewer, higher-confidence findings.',
  },
];

export const RECOMMENDED_NOISE_LEVEL: NoiseLevelId = 'balanced';

export function activeFamilyCount(rules: readonly DiagnosticRule[]): number {
  return rules.filter((rule) => rule.status === 'enabled').length;
}

/** Number of built-in detection types bound to the listed rules. */
export function totalDetectionTypeCount(rules: readonly DiagnosticRule[]): number {
  return rules.reduce((total, rule) => total + rule.categoryKeys.length, 0);
}

/**
 * The global noise control writes one confidence value to every family. It
 * reports `custom` when families diverge or use a value outside the presets.
 */
export function noiseLevel(rules: readonly DiagnosticRule[]): NoiseLevelId | 'custom' {
  const confidences = rules.map((rule) => rule.configuration.minDiagnosticConfidence);
  if (confidences.length === 0) return 'custom';
  const first = confidences[0];
  if (!confidences.every((value) => value === first)) return 'custom';
  return NOISE_LEVELS.find((level) => level.confidence === first)?.id ?? 'custom';
}

/**
 * Whether the persisted rules match the recommended coverage profile: every
 * family enabled at the balanced threshold, scanning all conversations with
 * the deployment review model and no disabled/severity-tuned detection types.
 * Hidden/internal fields (signal floor, discovery policy, lexicon) are not
 * considered because the simple profile does not own them.
 */
export function isRecommendedCoverage(rules: readonly DiagnosticRule[]): boolean {
  if (rules.length === 0) return false;
  if (!rules.every((rule) => rule.status === 'enabled')) return false;
  if (noiseLevel(rules) !== RECOMMENDED_NOISE_LEVEL) return false;
  return rules.every((rule) => {
    if (rule.configuration.keywords.length !== 0) return false;
    if ((rule.configuration.reviewModel ?? null) !== null) return false;
    return rule.categoryKeys.every((categoryKey) => {
      const override = rule.configuration.signalOverrides?.[categoryKey];
      return override?.enabled !== false && override?.severity === undefined;
    });
  });
}

export function withConfidence(
  configuration: DiagnosticRuleConfiguration,
  confidence: number,
): DiagnosticRuleConfiguration {
  return { ...configuration, minDiagnosticConfidence: confidence };
}

/**
 * Immutably update one category override. Enabling with default severity drops
 * the override entry so persisted configuration stays clean.
 */
export function withCategoryChange(
  configuration: DiagnosticRuleConfiguration,
  categoryKey: string,
  change: { enabled?: boolean; severity?: FindingSeverity | null },
): DiagnosticRuleConfiguration {
  const current = configuration.signalOverrides?.[categoryKey] ?? {};
  const next: SignalOverride = { ...current };
  if (change.enabled !== undefined) {
    if (change.enabled) delete next.enabled;
    else next.enabled = false;
  }
  if (change.severity !== undefined) {
    if (change.severity === null) delete next.severity;
    else next.severity = change.severity;
  }
  const signalOverrides = { ...(configuration.signalOverrides ?? {}) };
  if (next.enabled === undefined && next.severity === undefined) {
    delete signalOverrides[categoryKey];
  } else {
    signalOverrides[categoryKey] = next;
  }
  return { ...configuration, signalOverrides };
}

/**
 * Build the recommended configuration for one family. The profile owns
 * coverage, noise, keyword scope and review model; hidden fields such as the
 * signal floor, discovery policy and lexicon are carried through untouched.
 */
export function recommendedConfiguration(rule: DiagnosticRule): DiagnosticRuleConfiguration {
  let configuration: DiagnosticRuleConfiguration = {
    ...rule.configuration,
    keywords: [],
    minDiagnosticConfidence: RECOMMENDED_DIAGNOSTIC_CONFIDENCE,
    reviewModel: null,
  };
  for (const categoryKey of rule.categoryKeys) {
    configuration = withCategoryChange(configuration, categoryKey, {
      enabled: true,
      severity: null,
    });
  }
  return configuration;
}
