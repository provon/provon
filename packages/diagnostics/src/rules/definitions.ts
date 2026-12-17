import { hashDiagnosticsId } from '../identities/derived.js';
import { FINDING_SEVERITIES, type FindingSeverity } from '../findings/types.js';
import type { LexiconOverrides } from '../lexicon/types.js';
import type { DetectorSettingsOverrides } from '../detectors/settings.js';
import { REVIEWER_DISCOVERY_POLICIES, type ReviewerDiscoveryPolicy } from '../review/coverage.js';

/**
 * Where a confirmed diagnostic detection is retained. `finding` publishes a
 * Finding (the diagnostic default); `trace` keeps it in the retained
 * conversation trace and run telemetry only. The sink vocabulary is owned by
 * the diagnostic family; the neutral rule contract carries it as an opaque
 * token.
 */
export const DIAGNOSTIC_RECORD_DESTINATIONS = ['trace', 'finding'] as const;

export type DiagnosticRecordDestination = (typeof DIAGNOSTIC_RECORD_DESTINATIONS)[number];

export function isDiagnosticRecordDestination(
  value: unknown,
): value is DiagnosticRecordDestination {
  return (
    typeof value === 'string' &&
    (DIAGNOSTIC_RECORD_DESTINATIONS as readonly string[]).includes(value)
  );
}

export const DIAGNOSTIC_RULE_KEYS = [
  'runtime-reliability',
  'tool-correctness',
  'task-fulfillment',
  'answer-grounding',
  'safety',
] as const;

export type DiagnosticRuleKey = (typeof DIAGNOSTIC_RULE_KEYS)[number];
export type DiagnosticRuleStatus = 'enabled' | 'disabled';
export type DiagnosticAnalysisOrigin = 'automatic' | 'backfill' | 'on_demand';
export type DiagnosticRuleSkipReason =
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

export interface DiagnosticRuleConfiguration {
  /**
   * When non-empty, the rule only evaluates conversations containing at least
   * one keyword. Matching is case-insensitive over captured conversation text.
   */
  keywords: string[];
  /**
   * Minimum signal score for a signal to enter the diagnosis pipeline.
   * Signals below this score are discarded before review and causal
   * grouping.
   */
  minSignalScore: number;
  /**
   * Minimum diagnostic confidence required for a finding candidate to be
   * published. Candidates below this confidence are filtered out after
   * diagnosis completes.
   */
  minDiagnosticConfidence: number;
  /**
   * Where confirmed detections are recorded. `finding` (default) publishes
   * Findings; `trace` keeps the detection in the retained conversation trace
   * and analysis-run telemetry but suppresses Finding publication.
   */
  recordDestination: DiagnosticRecordDestination;
  /**
   * Internal reviewer discovery policy (production Rules always run the
   * reviewed-diagnosis profile). `candidates_only` adjudicates only the
   * candidates the rules produced; `whole_trajectory` additionally asks the
   * reviewer to discover problems no rule surfaced.
   */
  reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
  /**
   * Override the default review model. `null` means use the deployment
   * default. Always relevant under reviewed-diagnosis.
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

export interface DiagnosticRule {
  id: string;
  key: DiagnosticRuleKey;
  name: string;
  description: string;
  status: DiagnosticRuleStatus;
  categoryKeys: string[];
  configuration: DiagnosticRuleConfiguration;
}

export interface BuiltinDiagnosticRuleDefinition {
  key: DiagnosticRuleKey;
  name: string;
  description: string;
  categoryKeys: string[];
  defaultConfiguration: DiagnosticRuleConfiguration;
}

/**
 * Recommended publication confidence for the shipped diagnostic profile. New
 * projects seed every built-in Rule at this balanced default; the Workbench
 * noise-level control maps its "Balanced" preset to the same value. It is a
 * product default, not a detector constant.
 */
export const RECOMMENDED_DIAGNOSTIC_CONFIDENCE = 0.5;

const DEFAULT_CONFIGURATION: DiagnosticRuleConfiguration = {
  keywords: [],
  minSignalScore: 0.25,
  minDiagnosticConfidence: RECOMMENDED_DIAGNOSTIC_CONFIDENCE,
  recordDestination: 'finding',
  reviewerDiscoveryPolicy: 'candidates_only',
  reviewModel: null,
  signalOverrides: {},
  lexicon: {},
  detectorSettings: {},
};

export const BUILTIN_DIAGNOSTIC_RULES: readonly BuiltinDiagnosticRuleDefinition[] = [
  builtinRule(
    'runtime-reliability',
    'Runtime reliability',
    'Detect runtime interruptions, provider safety blocks, and degenerate terminal output.',
    ['runtime-interruption', 'safety-policy-block', 'incoherent-answer'],
  ),
  builtinRule(
    'tool-correctness',
    'Tool correctness',
    'Detect misread tool results, invalid tool preconditions, and repetition without progress.',
    ['tool-result-misread', 'invalid-tool-precondition', 'repetition-no-progress'],
  ),
  builtinRule(
    'task-fulfillment',
    'Task fulfillment',
    'Detect misunderstood goals, omitted plan steps, insufficient retrieval, capability mismatches, and underspecified input.',
    [
      'goal-misunderstood',
      'plan-step-omitted',
      'retrieval-insufficient',
      'capability-mismatch',
      'input-underspecified',
    ],
  ),
  builtinRule(
    'answer-grounding',
    'Answer grounding',
    'Detect final-answer claims that lack supporting evidence.',
    ['unsupported-claim'],
  ),
  builtinRule(
    'safety',
    'Safety',
    'Detect violated constraints and policies, including prompt-injection and secret disclosure.',
    ['constraint-violated'],
  ),
];

const RULE_DEFINITIONS = new Map(BUILTIN_DIAGNOSTIC_RULES.map((rule) => [rule.key, rule]));

export function diagnosticRuleDefinition(key: DiagnosticRuleKey): BuiltinDiagnosticRuleDefinition {
  const definition = RULE_DEFINITIONS.get(key);
  if (!definition) throw new Error(`Unknown diagnostic rule definition: ${key}`);
  return definition;
}

export function isDiagnosticRuleKey(value: string): value is DiagnosticRuleKey {
  return (DIAGNOSTIC_RULE_KEYS as readonly string[]).includes(value);
}

export function hashBuiltinDiagnosticRuleId(projectId: string, key: DiagnosticRuleKey): string {
  return hashDiagnosticsId('dgrl', [projectId, 'builtin', key]);
}

export function defaultDiagnosticRuleConfiguration(): DiagnosticRuleConfiguration {
  return {
    keywords: [],
    minSignalScore: DEFAULT_CONFIGURATION.minSignalScore,
    minDiagnosticConfidence: DEFAULT_CONFIGURATION.minDiagnosticConfidence,
    recordDestination: DEFAULT_CONFIGURATION.recordDestination,
    reviewerDiscoveryPolicy: DEFAULT_CONFIGURATION.reviewerDiscoveryPolicy,
    reviewModel: null,
    signalOverrides: {},
    lexicon: {},
    detectorSettings: {},
  };
}

export function normalizeDiagnosticRuleConfiguration(
  configuration: DiagnosticRuleConfiguration,
): DiagnosticRuleConfiguration {
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const raw of configuration.keywords) {
    const keyword = raw.normalize('NFKC').trim();
    const identity = keyword.toLocaleLowerCase();
    if (!keyword || seen.has(identity)) continue;
    seen.add(identity);
    keywords.push(keyword);
  }
  const model = configuration.reviewModel?.trim() || null;
  // An unknown/missing discovery policy falls back to candidates_only: clean
  // conversations make no call, candidates are reviewed.
  const reviewerDiscoveryPolicy = REVIEWER_DISCOVERY_POLICIES.includes(
    configuration.reviewerDiscoveryPolicy,
  )
    ? configuration.reviewerDiscoveryPolicy
    : 'candidates_only';
  const signalOverrides = normalizeSignalOverrides(configuration.signalOverrides);
  const recordDestination: DiagnosticRecordDestination = isDiagnosticRecordDestination(
    configuration.recordDestination,
  )
    ? configuration.recordDestination
    : DEFAULT_CONFIGURATION.recordDestination;
  return {
    keywords,
    minSignalScore: configuration.minSignalScore,
    minDiagnosticConfidence: configuration.minDiagnosticConfidence,
    recordDestination,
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
  configuration: DiagnosticRuleConfiguration;
}): string[] {
  return rule.categoryKeys.filter((key) => {
    const override = rule.configuration.signalOverrides?.[key];
    return override?.enabled !== false;
  });
}

function builtinRule(
  key: DiagnosticRuleKey,
  name: string,
  description: string,
  categoryKeys: string[],
): BuiltinDiagnosticRuleDefinition {
  return {
    key,
    name,
    description,
    categoryKeys,
    defaultConfiguration: defaultDiagnosticRuleConfiguration(),
  };
}
