import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { stableStringify } from '@provon/observability/telemetry-identity';
import type {
  ConversationDiagnosisInput,
  ConversationDiagnosisResult,
} from '../diagnosis/index.js';
import {
  effectiveCategoryKeys,
  type DiagnosticRuleConfiguration,
  type DiagnosticRuleKey,
} from './definitions.js';
import type { ReviewerDiscoveryPolicy } from '../review/coverage.js';
import {
  createDetectorEnvironment,
  type DetectorEnvironmentOptions,
} from '../detectors/detector-environment.js';
import type { LexiconOverrides, LexiconPattern, LexiconTableKey } from '../lexicon/types.js';
import type { FindingCandidate, FindingSeverity } from '../findings/types.js';
import {
  buildTrajectoryKeywordIndex,
  type TrajectoryKeywordIndex,
} from './trajectory-keyword-index.js';

export interface ExecutableDiagnosticRule {
  id: string;
  key: DiagnosticRuleKey;
  categoryKeys: readonly string[];
  configuration: DiagnosticRuleConfiguration;
}

export interface DiagnosticRuleReference {
  ruleId: string;
  ruleKey: DiagnosticRuleKey;
}

export type DiagnosticRuleSetExecutionResult =
  | {
      status: 'completed';
      skipReason: null;
      matchedRules: DiagnosticRuleReference[];
      reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
      diagnosis: ConversationDiagnosisResult;
      findings: FindingCandidate[];
    }
  | {
      status: 'skipped';
      skipReason: 'keyword_mismatch' | 'no_categories_enabled';
      matchedRules: DiagnosticRuleReference[];
      diagnosis: null;
      findings: [];
    };

export interface DiagnosticRuleExecutionRuntime {
  toolBehavior?: DetectorEnvironmentOptions['toolBehavior'];
}

interface EffectiveCategoryPolicy {
  minScore: number;
  minDiagnosticConfidence: number;
  severity?: FindingSeverity;
}

interface EffectiveRuleSetPolicy {
  categoryKeys: string[];
  categoryPolicies: Record<string, EffectiveCategoryPolicy>;
  reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
  reviewModel: string | null;
  environment: ReturnType<typeof createDetectorEnvironment>;
  rulesByCategory: Map<string, DiagnosticRuleReference[]>;
}

/**
 * Execute every matching Rule profile as one conversation-scoped diagnosis.
 *
 * Rules select categories and contribute policy; they are not pipeline boundaries.
 * A category detector therefore runs at most once, global discovery/review runs once,
 * causal adjudication runs once, and the resulting candidate set is persisted once.
 */
export async function executeDiagnosticRules(input: {
  rules: readonly ExecutableDiagnosticRule[];
  trajectory: ConversationTrajectoryEvidence;
  keywordIndex?: TrajectoryKeywordIndex;
  runtime?: DiagnosticRuleExecutionRuntime;
  diagnose: (input: ConversationDiagnosisInput) => Promise<ConversationDiagnosisResult>;
}): Promise<DiagnosticRuleSetExecutionResult> {
  const keywordIndex = input.keywordIndex ?? buildTrajectoryKeywordIndex(input.trajectory);
  const matched = [...input.rules]
    .filter((rule) => keywordIndex.matches(rule.configuration.keywords))
    .sort((left, right) => left.id.localeCompare(right.id));
  const matchedRules = matched.map(ruleReference);
  if (matched.length === 0) {
    return {
      status: 'skipped',
      skipReason: 'keyword_mismatch',
      matchedRules,
      diagnosis: null,
      findings: [],
    };
  }

  const policy = resolveRuleSetPolicy(matched, input.runtime);
  if (policy.categoryKeys.length === 0) {
    return {
      status: 'skipped',
      skipReason: 'no_categories_enabled',
      matchedRules,
      diagnosis: null,
      findings: [],
    };
  }

  const diagnosis = await input.diagnose({
    trajectory: input.trajectory,
    window: {
      startMs: input.trajectory.startedAt,
      endMs: Math.max(
        input.trajectory.finishedAt ?? input.trajectory.startedAt + 1,
        input.trajectory.startedAt + 1,
      ),
      conversationIds: [input.trajectory.conversationId],
    },
    options: {
      categoryKeys: policy.categoryKeys,
      categoryPolicies: policy.categoryPolicies,
      reviewerDiscoveryPolicy: policy.reviewerDiscoveryPolicy,
      reviewModel: policy.reviewModel,
      env: policy.environment,
    },
  });

  const findings = diagnosis.findings.map((finding) => ({
    ...finding,
    metadata: {
      ...finding.metadata,
      diagnosticRules: policy.rulesByCategory.get(finding.categoryKey) ?? matchedRules,
    },
  }));

  return {
    status: 'completed',
    skipReason: null,
    matchedRules,
    reviewerDiscoveryPolicy: policy.reviewerDiscoveryPolicy,
    diagnosis,
    findings,
  };
}

function resolveRuleSetPolicy(
  rules: readonly ExecutableDiagnosticRule[],
  runtime: DiagnosticRuleExecutionRuntime | undefined,
): EffectiveRuleSetPolicy {
  const categoryPolicies: Record<string, EffectiveCategoryPolicy> = {};
  const rulesByCategory = new Map<string, DiagnosticRuleReference[]>();

  for (const rule of rules) {
    for (const categoryKey of effectiveCategoryKeys(rule)) {
      const severity = rule.configuration.signalOverrides?.[categoryKey]?.severity;
      const proposed: EffectiveCategoryPolicy = {
        minScore: rule.configuration.minSignalScore,
        minDiagnosticConfidence: rule.configuration.minDiagnosticConfidence,
        ...(severity ? { severity } : {}),
      };
      const current = categoryPolicies[categoryKey];
      if (current) {
        assertCompatibleCategoryPolicy(categoryKey, current, proposed);
      } else {
        categoryPolicies[categoryKey] = proposed;
      }
      const owners = rulesByCategory.get(categoryKey) ?? [];
      owners.push(ruleReference(rule));
      rulesByCategory.set(categoryKey, owners);
    }
  }

  const discoveryPolicies = unique(rules.map((rule) => rule.configuration.reviewerDiscoveryPolicy));
  if (discoveryPolicies.length !== 1) {
    throw new DiagnosticRuleConfigurationConflictError(
      `Matched diagnostic Rules disagree on reviewerDiscoveryPolicy: ${discoveryPolicies.join(', ')}.`,
    );
  }
  // A null reviewModel means "inherit the run's reviewer"; only explicit
  // selections can conflict. Treating null as a distinct value made one
  // customized Rule incompatible with every default Rule.
  const reviewModels = unique(
    rules
      .map((rule) => rule.configuration.reviewModel?.trim())
      .filter((model): model is string => Boolean(model)),
  );
  if (reviewModels.length > 1) {
    throw new DiagnosticRuleConfigurationConflictError(
      `Matched diagnostic Rules select different review models: ${reviewModels.join(', ')}.`,
    );
  }

  const environment = createDetectorEnvironment({
    lexiconOverrides: mergeLexiconOverrides(rules),
    settings: mergeDetectorSettings(rules),
    toolBehavior: runtime?.toolBehavior,
  });

  return {
    categoryKeys: Object.keys(categoryPolicies).sort(),
    categoryPolicies,
    reviewerDiscoveryPolicy: discoveryPolicies[0]!,
    reviewModel: reviewModels[0] ?? null,
    environment,
    rulesByCategory,
  };
}

function assertCompatibleCategoryPolicy(
  categoryKey: string,
  current: EffectiveCategoryPolicy,
  proposed: EffectiveCategoryPolicy,
): void {
  if (
    current.minScore !== proposed.minScore ||
    current.minDiagnosticConfidence !== proposed.minDiagnosticConfidence ||
    current.severity !== proposed.severity
  ) {
    throw new DiagnosticRuleConfigurationConflictError(
      `Matched diagnostic Rules define conflicting policy for category "${categoryKey}".`,
    );
  }
}

function mergeLexiconOverrides(rules: readonly ExecutableDiagnosticRule[]): LexiconOverrides {
  const values = rules.map((rule) => rule.configuration.lexicon ?? {});
  const locales = values.some((value) => value.locales === undefined)
    ? undefined
    : unique(values.flatMap((value) => value.locales ?? [])).sort();
  const disabledCounts = new Map<string, number>();
  for (const value of values) {
    for (const id of new Set(value.disableBuiltinIds ?? [])) {
      disabledCounts.set(id, (disabledCounts.get(id) ?? 0) + 1);
    }
  }
  const disableBuiltinIds = [...disabledCounts]
    .filter(([, count]) => count === values.length)
    .map(([id]) => id)
    .sort();
  const extraTables: Partial<Record<LexiconTableKey, LexiconPattern[]>> = {};
  const seen = new Map<string, string>();
  for (const value of values) {
    for (const [tableKey, patterns] of Object.entries(value.extraTables ?? {})) {
      const table = tableKey as LexiconTableKey;
      const target = extraTables[table] ?? [];
      for (const pattern of patterns ?? []) {
        const identity = `${table}:${pattern.id}`;
        const shape = stableStringify(pattern);
        const previous = seen.get(identity);
        if (previous && previous !== shape) {
          throw new DiagnosticRuleConfigurationConflictError(
            `Matched diagnostic Rules define conflicting lexicon cue "${pattern.id}" in table "${table}".`,
          );
        }
        if (!previous) {
          seen.set(identity, shape);
          target.push(pattern);
        }
      }
      extraTables[table] = target.sort((left, right) => left.id.localeCompare(right.id));
    }
  }
  return {
    ...(locales && locales.length > 0 ? { locales } : {}),
    ...(disableBuiltinIds.length > 0 ? { disableBuiltinIds } : {}),
    ...(Object.keys(extraTables).length > 0 ? { extraTables } : {}),
  };
}

function mergeDetectorSettings(
  rules: readonly ExecutableDiagnosticRule[],
): NonNullable<DiagnosticRuleConfiguration['detectorSettings']> {
  let merged: Record<string, unknown> = {};
  for (const rule of rules) {
    merged = mergeConfigRecords(
      merged,
      (rule.configuration.detectorSettings ?? {}) as Record<string, unknown>,
      'detectorSettings',
    );
  }
  return merged as NonNullable<DiagnosticRuleConfiguration['detectorSettings']>;
}

function mergeConfigRecords(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
  path: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const nextPath = `${path}.${key}`;
    const current = merged[key];
    if (current === undefined) {
      merged[key] = value;
    } else if (isPlainRecord(current) && isPlainRecord(value)) {
      merged[key] = mergeConfigRecords(current, value, nextPath);
    } else if (stableStringify(current) !== stableStringify(value)) {
      throw new DiagnosticRuleConfigurationConflictError(
        `Matched diagnostic Rules define conflicting ${nextPath}.`,
      );
    }
  }
  return merged;
}

function ruleReference(rule: ExecutableDiagnosticRule): DiagnosticRuleReference {
  return { ruleId: rule.id, ruleKey: rule.key };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export class DiagnosticRuleConfigurationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiagnosticRuleConfigurationConflictError';
  }
}

/**
 * Category keys owned by rules configured to keep detections trace-only.
 * Built-in rule category sets are disjoint, so a candidate category maps to at
 * most one rule; unknown/model-discovered categories are never suppressed here.
 */
export function traceOnlyCategoryKeys(
  rules: readonly Pick<ExecutableDiagnosticRule, 'categoryKeys' | 'configuration'>[],
): Set<string> {
  const keys = new Set<string>();
  for (const rule of rules) {
    if (rule.configuration.recordDestination === 'trace') {
      for (const categoryKey of rule.categoryKeys) keys.add(categoryKey);
    }
  }
  return keys;
}

/**
 * Split candidates into publishable Findings and suppressed ones.
 *
 * Two non-overlap dimensions are enforced:
 * - `traceOnlyCategories`: categories owned by a diagnostic Rule configured to
 *   record traces only (no Finding).
 * - `guardrailOwnedTraces`: traces that contain a structured decision from a
 *   guardrail Rule configured to publish a Finding. The guardrail recorder is
 *   the single authority for those decisions, so the generic
 *   `safety-policy-block` detector must not emit a second Finding for them.
 */
export function partitionFindingsByRecordingPolicy(
  findings: readonly FindingCandidate[],
  traceOnlyCategories: ReadonlySet<string>,
  options: { guardrailOwnedTraces?: ReadonlySet<string> } = {},
): { published: FindingCandidate[]; suppressed: FindingCandidate[] } {
  const guardrailOwnedTraces = options.guardrailOwnedTraces ?? new Set<string>();
  const published: FindingCandidate[] = [];
  const suppressed: FindingCandidate[] = [];
  for (const finding of findings) {
    if (traceOnlyCategories.has(finding.categoryKey)) {
      suppressed.push(finding);
      continue;
    }
    if (
      finding.categoryKey === 'safety-policy-block' &&
      referencesGuardrailOwnedTrace(finding, guardrailOwnedTraces)
    ) {
      suppressed.push(finding);
      continue;
    }
    published.push(finding);
  }
  return { published, suppressed };
}

function referencesGuardrailOwnedTrace(
  finding: FindingCandidate,
  ownedTraces: ReadonlySet<string>,
): boolean {
  if (ownedTraces.size === 0) return false;
  // Anchor on the primary/root evidence rather than every aggregated reference:
  // a conversation can mix a guardrail block on one trace and an independent
  // provider block on another, and the latter must still publish.
  const primaryTraceId =
    finding.rootCauseLocation?.traceId ?? finding.evidence[0]?.location?.traceId ?? null;
  return Boolean(primaryTraceId && ownedTraces.has(primaryTraceId));
}
