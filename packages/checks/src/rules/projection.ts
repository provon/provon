import type { Rule } from '@provon/rules';
import {
  checkRuleDefinition,
  normalizeCheckRuleConfiguration,
  type CheckRule,
  type CheckRuleConfiguration,
  type CheckRuleKey,
  type CheckRuleStatus,
} from './definitions.js';
import { REVIEWER_DISCOVERY_POLICIES, type ReviewerDiscoveryPolicy } from '../review/coverage.js';
import { pinnedReviewModel } from '../review/model-route.js';

/**
 * Lossless projection between a neutral check {@link Rule} and the
 * checks-native {@link CheckRuleConfiguration}.
 *
 * The mapping keeps the two thresholds on the neutral adjudication slots
 * (`threshold` = minimum signal score, `minConfidence` = publication
 * confidence), keywords on `match.keywords`, and the reviewer/model and the
 * domain-specific signal/lexicon/detector settings on evaluator parameters.
 * Name/description/category metadata stays owned by the built-in definitions.
 */

export const CHECKS_OWNER = 'checks';
export const CHECKS_BINDING_ID = 'check-findings';
const SIGNAL_DETECTOR = 'conversation-signals';
const TELEMETRY_TARGET = 'telemetry';
const FINDINGS_TARGET = 'findings';

export interface CheckRuleProjection {
  id: string;
  key: CheckRuleKey;
  status: CheckRuleStatus;
  configuration: CheckRuleConfiguration;
}

function ruleSignalOverrides(
  configuration: CheckRuleConfiguration,
  categoryKeys: readonly string[],
): NonNullable<CheckRuleConfiguration['signalOverrides']> {
  return Object.fromEntries(
    Object.entries(configuration.signalOverrides ?? {}).filter(([key]) =>
      categoryKeys.includes(key),
    ),
  );
}

export function checkRuleToCanonical(input: CheckRuleProjection): Rule {
  const configuration = input.configuration;
  const definition = checkRuleDefinition(input.key);
  const reviewModel = pinnedReviewModel(configuration.reviewModel) ?? undefined;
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
          signalOverrides: ruleSignalOverrides(configuration, definition.categoryKeys),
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
      minConfidence: configuration.minCheckConfidence,
      failPolicy: 'closed',
      review: 'model',
    },
    actions: [
      { verb: 'record', target: TELEMETRY_TARGET },
      { verb: 'emit', target: FINDINGS_TARGET, options: { ruleKey: input.key } },
    ],
  };
}

/** Reconstructs the native configuration from a canonical check rule. */
export function canonicalToCheckConfiguration(rule: Rule): CheckRuleConfiguration {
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

  return normalizeCheckRuleConfiguration({
    keywords: [...(rule.match?.keywords ?? [])],
    minSignalScore:
      typeof rule.adjudication.threshold === 'number' ? rule.adjudication.threshold : 0.25,
    minCheckConfidence:
      typeof rule.adjudication.minConfidence === 'number' ? rule.adjudication.minConfidence : 0.5,
    reviewerDiscoveryPolicy,
    reviewModel,
    signalOverrides:
      (signalParams['signalOverrides'] as CheckRuleConfiguration['signalOverrides']) ?? {},
    lexicon: (signalParams['lexicon'] as CheckRuleConfiguration['lexicon']) ?? {},
    detectorSettings:
      (signalParams['detectorSettings'] as CheckRuleConfiguration['detectorSettings']) ?? {},
  });
}

export function canonicalToCheckStatus(rule: Rule): CheckRuleStatus {
  return rule.enabled ? 'enabled' : 'disabled';
}

/**
 * Joins a canonical rule with its built-in definition metadata to reconstruct
 * the full checks-native rule the runtime and UI consume. Unknown keys are
 * rejected because only built-in families exist in this round.
 */
export function canonicalToCheckRule(rule: Rule): CheckRule {
  const key = rule.key;
  if (!key) throw new Error('Canonical check rule is missing its stable key');
  const definition = checkRuleDefinition(key as CheckRuleKey);
  const configuration = canonicalToCheckConfiguration(rule);
  return {
    id: rule.id,
    key: definition.key,
    name: definition.name,
    description: definition.description,
    status: canonicalToCheckStatus(rule),
    categoryKeys: [...definition.categoryKeys],
    configuration: {
      ...configuration,
      signalOverrides: ruleSignalOverrides(configuration, definition.categoryKeys),
    },
  };
}
