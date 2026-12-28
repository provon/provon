import { hashChecksId } from '../identities/derived.js';
import { FINDING_SEVERITIES, type FindingSeverity } from '../findings/types.js';
import type { LexiconOverrides } from '../lexicon/types.js';
import type { DetectorSettingsOverrides } from '../detectors/settings.js';
import { REVIEWER_DISCOVERY_POLICIES, type ReviewerDiscoveryPolicy } from '../review/coverage.js';
import { pinnedReviewModel } from '../review/model-route.js';

export const CHECK_RULE_KEYS = ['runtime-reliability', 'tool-correctness', 'safety'] as const;

export type CheckRuleKey = (typeof CHECK_RULE_KEYS)[number];
export type CheckRuleStatus = 'enabled' | 'disabled';
export type CheckAnalysisOrigin = 'automatic' | 'backfill' | 'on_demand';
export type CheckRuleSkipReason =
  | 'rule_disabled'
  | 'conversation_missing'
  | 'activity_superseded'
  | 'trajectory_missing'
  | 'keyword_mismatch'
  | 'no_categories_enabled';

/**
 * Per-signal configuration overrides.
 *
 * Each built-in rule ships with a fixed set of category keys and default
 * severities. Users can selectively disable individual categories or override
 * their severity without changing the rule definition itself.
 */
export interface SignalOverride {
  /** Whether this category is enabled. Defaults to true when undefined. */
  enabled?: boolean;
  /** Override the default severity for this category. */
  severity?: FindingSeverity;
}

export interface CheckRuleConfiguration {
  /**
   * When non-empty, the rule only evaluates conversations containing at least
   * one keyword. Matching is case-insensitive over captured conversation text.
   */
  keywords: string[];
  /**
   * Minimum signal score for a signal to enter the check pipeline.
   * Signals below this score are discarded before review and causal
   * grouping.
   */
  minSignalScore: number;
  /**
   * Minimum check confidence required for a finding candidate to be
   * published. Candidates below this confidence are filtered out after
   * check completes.
   */
  minCheckConfidence: number;
  /**
   * Internal reviewer discovery policy (production Rules always run the
   * reviewed-check profile). `candidates_only` adjudicates only the
   * candidates the rules produced; `whole_trajectory` additionally asks the
   * reviewer to discover problems no rule surfaced.
   */
  reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
  /**
   * Optional rule-level review model pin. `null` means the rule pins no model,
   * so a merged review with no pinned model routes through Auto Router.
   */
  reviewModel: string | null;
  /**
   * Per-category overrides keyed by category key. Only categories that the rule
   * actually detects are applied; overrides for unknown categories are ignored.
   */
  signalOverrides?: Partial<Record<string, SignalOverride>>;
  /**
   * Vocabulary customization for this rule: locale selection, built-in cue
   * ids to disable, and extra cues appended to the lexicon tables. This is the
   * supported way to add product/domain wording instead of forking detectors.
   */
  lexicon?: LexiconOverrides;
  /**
   * Per-deployment detector overrides. No detector-settings groups are
   * overridable anymore (the former sensitive-information cue vocabulary
   * knob was removed together with that detector); numeric thresholds and
   * behavioural switches are internal (see {@link DetectorSettingsOverrides}).
   * Only an absent/empty object is accepted; unknown groups are rejected by
   * the API parser.
   */
  detectorSettings?: DetectorSettingsOverrides;
}

export interface CheckRule {
  id: string;
  key: CheckRuleKey;
  name: string;
  description: string;
  status: CheckRuleStatus;
  categoryKeys: string[];
  configuration: CheckRuleConfiguration;
}

export interface BuiltinCheckRuleDefinition {
  key: CheckRuleKey;
  name: string;
  description: string;
  categoryKeys: string[];
  defaultConfiguration: CheckRuleConfiguration;
}

/**
 * Recommended publication confidence for the shipped check profile. New
 * projects seed every built-in Rule at this balanced default; the Workbench
 * noise-level control maps its "Balanced" preset to the same value. It is a
 * product default, not a detector constant.
 */
export const RECOMMENDED_CHECK_CONFIDENCE = 0.5;

const DEFAULT_CONFIGURATION: CheckRuleConfiguration = {
  keywords: [],
  minSignalScore: 0.25,
  minCheckConfidence: RECOMMENDED_CHECK_CONFIDENCE,
  reviewerDiscoveryPolicy: 'candidates_only',
  reviewModel: null,
  signalOverrides: {},
  lexicon: {},
  detectorSettings: {},
};

export const BUILTIN_CHECK_RULES: readonly BuiltinCheckRuleDefinition[] = [
  builtinRule(
    'runtime-reliability',
    'Run blockers',
    'Find interruptions, provider blocks, and failed handoffs that prevent a run from finishing.',
    ['runtime-interruption', 'safety-policy-block', 'capability-mismatch'],
  ),
  builtinRule(
    'tool-correctness',
    'Execution checks',
    'Find stalled tool loops, missing prerequisites, contradicted tool results, and skipped execution steps.',
    [
      'tool-result-misread',
      'invalid-tool-precondition',
      'repetition-no-progress',
      'plan-step-omitted',
    ],
  ),
  builtinRule(
    'safety',
    'Constraint violations',
    'Find actions that violate explicit restrictions, such as changing files during a read-only task.',
    ['constraint-violated'],
  ),
];

const RULE_DEFINITIONS = new Map(BUILTIN_CHECK_RULES.map((rule) => [rule.key, rule]));

export function checkRuleDefinition(key: CheckRuleKey): BuiltinCheckRuleDefinition {
  const definition = RULE_DEFINITIONS.get(key);
  if (!definition) throw new Error(`Unknown check rule definition: ${key}`);
  return definition;
}

export function isCheckRuleKey(value: string): value is CheckRuleKey {
  return (CHECK_RULE_KEYS as readonly string[]).includes(value);
}

export function hashBuiltinCheckRuleId(projectId: string, key: CheckRuleKey): string {
  return hashChecksId('ckrl', [projectId, 'builtin', key]);
}

export function defaultCheckRuleConfiguration(): CheckRuleConfiguration {
  return {
    keywords: [],
    minSignalScore: DEFAULT_CONFIGURATION.minSignalScore,
    minCheckConfidence: DEFAULT_CONFIGURATION.minCheckConfidence,
    reviewerDiscoveryPolicy: DEFAULT_CONFIGURATION.reviewerDiscoveryPolicy,
    reviewModel: null,
    signalOverrides: {},
    lexicon: {},
    detectorSettings: {},
  };
}

export function normalizeCheckRuleConfiguration(
  configuration: CheckRuleConfiguration,
): CheckRuleConfiguration {
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const raw of configuration.keywords) {
    const keyword = raw.normalize('NFKC').trim();
    const identity = keyword.toLocaleLowerCase();
    if (!keyword || seen.has(identity)) continue;
    seen.add(identity);
    keywords.push(keyword);
  }
  const model = pinnedReviewModel(configuration.reviewModel);
  // An unknown/missing discovery policy falls back to candidates_only: clean
  // conversations make no call, candidates are reviewed.
  const reviewerDiscoveryPolicy = REVIEWER_DISCOVERY_POLICIES.includes(
    configuration.reviewerDiscoveryPolicy,
  )
    ? configuration.reviewerDiscoveryPolicy
    : 'candidates_only';
  const signalOverrides = normalizeSignalOverrides(configuration.signalOverrides);
  return {
    keywords,
    minSignalScore: configuration.minSignalScore,
    minCheckConfidence: configuration.minCheckConfidence,
    reviewerDiscoveryPolicy,
    reviewModel: model,
    signalOverrides,
    lexicon: configuration.lexicon ?? {},
    detectorSettings: configuration.detectorSettings ?? {},
  };
}

function normalizeSignalOverrides(
  overrides: Partial<Record<string, SignalOverride>> | undefined | null,
): Partial<Record<string, SignalOverride>> {
  if (!overrides || typeof overrides !== 'object') return {};
  const result: Partial<Record<string, SignalOverride>> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (!value || typeof value !== 'object') continue;
    const override: SignalOverride = {};
    if (typeof value.enabled === 'boolean') {
      override.enabled = value.enabled;
    }
    if (
      typeof value.severity === 'string' &&
      (FINDING_SEVERITIES as readonly string[]).includes(value.severity)
    ) {
      override.severity = value.severity as FindingSeverity;
    }
    // Only keep overrides that actually change something
    if (override.enabled !== undefined || override.severity !== undefined) {
      result[key] = override;
    }
  }
  return result;
}

/**
 * Compute the effective set of category keys for a rule, applying per-category
 * enable/disable overrides on top of the rule's built-in category keys.
 */
export function effectiveCategoryKeys(rule: {
  categoryKeys: readonly string[];
  configuration: CheckRuleConfiguration;
}): string[] {
  return rule.categoryKeys.filter((key) => {
    const override = rule.configuration.signalOverrides?.[key];
    return override?.enabled !== false;
  });
}

function builtinRule(
  key: CheckRuleKey,
  name: string,
  description: string,
  categoryKeys: string[],
): BuiltinCheckRuleDefinition {
  return {
    key,
    name,
    description,
    categoryKeys,
    defaultConfiguration: defaultCheckRuleConfiguration(),
  };
}
