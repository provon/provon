import type { Rule } from '@provon/rules';
import {
  diagnosticRuleDefinition,
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleConfiguration,
  type DiagnosticRuleKey,
  type DiagnosticRuleStatus,
} from './definitions.js';
import { REVIEWER_DISCOVERY_POLICIES, type ReviewerDiscoveryPolicy } from '../review/coverage.js';

/**
 * Lossless projection between a neutral diagnosis {@link Rule} and the
 * diagnostics-native {@link DiagnosticRuleConfiguration}.
 *
 * The mapping keeps the two thresholds on the neutral adjudication slots
 * (`threshold` = minimum signal score, `minConfidence` = publication
 * confidence), keywords on `match.keywords`, and the reviewer/model and the
 * domain-specific signal/lexicon/detector settings on evaluator parameters.
 * Name/description/category metadata stays owned by the built-in definitions.
 */

export const DIAGNOSIS_OWNER = 'diagnosis';
export const DIAGNOSIS_BINDING_ID = 'diagnostic-findings';
const SIGNAL_DETECTOR = 'conversation-signals';
const TELEMETRY_TARGET = 'telemetry';
const FINDINGS_TARGET = 'findings';

export interface DiagnosticRuleProjection {
  id: string;
  key: DiagnosticRuleKey;
  status: DiagnosticRuleStatus;
  configuration: DiagnosticRuleConfiguration;
}

export function diagnosticRuleToCanonical(input: DiagnosticRuleProjection): Rule {
  const configuration = input.configuration;
  const reviewModel = configuration.reviewModel?.trim() || undefined;
  const recordDestination = configuration.recordDestination ?? 'finding';
  return {
    id: input.id,
    key: input.key,
    enabled: input.status === 'enabled',
    trigger: 'conversation_settled',
    ...(configuration.keywords.length > 0
      ? { match: { keywords: [...configuration.keywords] } }
      : {}),
    evaluators: [
      {
        kind: 'deterministic',
        detector: SIGNAL_DETECTOR,
        params: {
          signalOverrides: configuration.signalOverrides ?? {},
          lexicon: configuration.lexicon ?? {},
          detectorSettings: configuration.detectorSettings ?? {},
        },
      },
      {
        kind: 'llm',
        task: 'review',
        ...(reviewModel ? { modelRef: reviewModel } : {}),
        params: { reviewerDiscoveryPolicy: configuration.reviewerDiscoveryPolicy },
      },
    ],
    adjudication: {
      threshold: configuration.minSignalScore,
      minConfidence: configuration.minDiagnosticConfidence,
      failPolicy: 'closed',
      review: 'model',
    },
    actions: [
      { verb: 'record', target: TELEMETRY_TARGET },
      // Trace-only rules still run and record analysis telemetry but do not
      // declare the findings sink.
      ...(recordDestination === 'finding'
        ? [{ verb: 'emit' as const, target: FINDINGS_TARGET, options: { ruleKey: input.key } }]
        : []),
    ],
    recordDestination,
  };
}

/** Reconstructs the native configuration from a canonical diagnosis rule. */
export function canonicalToDiagnosticConfiguration(rule: Rule): DiagnosticRuleConfiguration {
  const signalEvaluator = rule.evaluators.find((evaluator) => evaluator.kind === 'deterministic');
  const reviewEvaluator = rule.evaluators.find((evaluator) => evaluator.kind === 'llm');
  const signalParams = signalEvaluator?.params ?? {};
  const reviewParams = reviewEvaluator?.params ?? {};

  const discoveryPolicy = reviewParams['reviewerDiscoveryPolicy'];
  const reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy =
    typeof discoveryPolicy === 'string' &&
    (REVIEWER_DISCOVERY_POLICIES as readonly string[]).includes(discoveryPolicy)
      ? (discoveryPolicy as ReviewerDiscoveryPolicy)
      : 'candidates_only';

  const reviewModel =
    reviewEvaluator && 'modelRef' in reviewEvaluator && typeof reviewEvaluator.modelRef === 'string'
      ? reviewEvaluator.modelRef
      : null;

  return normalizeDiagnosticRuleConfiguration({
    keywords: [...(rule.match?.keywords ?? [])],
    minSignalScore:
      typeof rule.adjudication.threshold === 'number' ? rule.adjudication.threshold : 0.25,
    minDiagnosticConfidence:
      typeof rule.adjudication.minConfidence === 'number' ? rule.adjudication.minConfidence : 0.5,
    recordDestination: rule.recordDestination ?? 'finding',
    reviewerDiscoveryPolicy,
    reviewModel,
    signalOverrides:
      (signalParams['signalOverrides'] as DiagnosticRuleConfiguration['signalOverrides']) ?? {},
    lexicon: (signalParams['lexicon'] as DiagnosticRuleConfiguration['lexicon']) ?? {},
    detectorSettings:
      (signalParams['detectorSettings'] as DiagnosticRuleConfiguration['detectorSettings']) ?? {},
  });
}

export function canonicalToDiagnosticStatus(rule: Rule): DiagnosticRuleStatus {
  return rule.enabled ? 'enabled' : 'disabled';
}

/**
 * Joins a canonical rule with its built-in definition metadata to reconstruct
 * the full diagnostics-native rule the runtime and UI consume. Unknown keys are
 * rejected because only built-in families exist in this round.
 */
export function canonicalToDiagnosticRule(rule: Rule): DiagnosticRule {
  const key = rule.key;
  if (!key) throw new Error('Canonical diagnosis rule is missing its stable key');
  const definition = diagnosticRuleDefinition(key as DiagnosticRuleKey);
  return {
    id: rule.id,
    key: definition.key,
    name: definition.name,
    description: definition.description,
    status: canonicalToDiagnosticStatus(rule),
    categoryKeys: [...definition.categoryKeys],
    configuration: canonicalToDiagnosticConfiguration(rule),
  };
}
