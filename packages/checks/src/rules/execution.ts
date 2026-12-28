import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { stableStringify } from '@provon/observability/telemetry-identity';
import type { ConversationCheckInput, ConversationCheckResult } from '../check/index.js';
import {
  effectiveCategoryKeys,
  type CheckRuleConfiguration,
  type CheckRuleKey,
} from './definitions.js';
import type { ReviewerDiscoveryPolicy } from '../review/coverage.js';
import { pinnedReviewModel } from '../review/model-route.js';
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

export interface ExecutableCheckRule {
  id: string;
  key: CheckRuleKey;
  categoryKeys: readonly string[];
  configuration: CheckRuleConfiguration;
}

export interface CheckRuleReference {
  ruleId: string;
  ruleKey: CheckRuleKey;
}

export type CheckRuleSetExecutionResult =
  | {
      status: 'completed';
      skipReason: null;
      matchedRules: CheckRuleReference[];
      reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
      check: ConversationCheckResult;
      findings: FindingCandidate[];
    }
  | {
      status: 'skipped';
      skipReason: 'keyword_mismatch' | 'no_categories_enabled';
      matchedRules: CheckRuleReference[];
      check: null;
      findings: [];
    };

export interface CheckRuleExecutionRuntime {
  toolBehavior?: DetectorEnvironmentOptions['toolBehavior'];
}

interface EffectiveCategoryPolicy {
  minScore: number;
  minCheckConfidence: number;
  severity?: FindingSeverity;
}

interface EffectiveRuleSetPolicy {
  categoryKeys: string[];
  categoryPolicies: Record<string, EffectiveCategoryPolicy>;
  reviewerDiscoveryPolicy: ReviewerDiscoveryPolicy;
  reviewModel: string | null;
  environment: ReturnType<typeof createDetectorEnvironment>;
  rulesByCategory: Map<string, CheckRuleReference[]>;
}

/**
 * Execute every matching Rule profile as one conversation-scoped check.
 *
 * Rules select categories and contribute policy; they are not pipeline boundaries.
 * A category detector therefore runs at most once, global discovery/review runs once,
 * causal adjudication runs once, and the resulting candidate set is persisted once.
 */
export async function executeCheckRules(input: {
  rules: readonly ExecutableCheckRule[];
  trajectory: ConversationTrajectoryEvidence;
  keywordIndex?: TrajectoryKeywordIndex;
  runtime?: CheckRuleExecutionRuntime;
  check: (input: ConversationCheckInput) => Promise<ConversationCheckResult>;
}): Promise<CheckRuleSetExecutionResult> {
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
      check: null,
      findings: [],
    };
  }

  const policy = resolveRuleSetPolicy(matched, input.runtime);
  if (policy.categoryKeys.length === 0) {
    return {
      status: 'skipped',
      skipReason: 'no_categories_enabled',
      matchedRules,
      check: null,
      findings: [],
    };
  }

  const check = await input.check({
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

  const findings = check.findings.map((finding) => ({
    ...finding,
    metadata: {
      ...finding.metadata,
      checkRules: policy.rulesByCategory.get(finding.categoryKey) ?? matchedRules,
    },
  }));

  return {
    status: 'completed',
    skipReason: null,
    matchedRules,
    reviewerDiscoveryPolicy: policy.reviewerDiscoveryPolicy,
    check,
    findings,
  };
}

function resolveRuleSetPolicy(
  rules: readonly ExecutableCheckRule[],
  runtime: CheckRuleExecutionRuntime | undefined,
): EffectiveRuleSetPolicy {
  const categoryPolicies: Record<string, EffectiveCategoryPolicy> = {};
  const rulesByCategory = new Map<string, CheckRuleReference[]>();

  for (const rule of rules) {
    for (const categoryKey of effectiveCategoryKeys(rule)) {
      const severity = rule.configuration.signalOverrides?.[categoryKey]?.severity;
      const proposed: EffectiveCategoryPolicy = {
        minScore: rule.configuration.minSignalScore,
        minCheckConfidence: rule.configuration.minCheckConfidence,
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
    throw new CheckRuleConfigurationConflictError(
      `Matched check Rules disagree on reviewerDiscoveryPolicy: ${discoveryPolicies.join(', ')}.`,
    );
  }
  // A null reviewModel pins no model: only explicit pins can conflict, and when
  // none is pinned the merged review routes through Auto Router.
  const reviewModels = unique(
    rules
      .map((rule) => pinnedReviewModel(rule.configuration.reviewModel))
      .filter((model): model is string => model !== null),
  );
  if (reviewModels.length > 1) {
    throw new CheckRuleConfigurationConflictError(
      `Matched check Rules select different review models: ${reviewModels.join(', ')}.`,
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
    current.minCheckConfidence !== proposed.minCheckConfidence ||
    current.severity !== proposed.severity
  ) {
    throw new CheckRuleConfigurationConflictError(
      `Matched check Rules define conflicting policy for category "${categoryKey}".`,
    );
  }
}

function mergeLexiconOverrides(rules: readonly ExecutableCheckRule[]): LexiconOverrides {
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
          throw new CheckRuleConfigurationConflictError(
            `Matched check Rules define conflicting lexicon cue "${pattern.id}" in table "${table}".`,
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
  rules: readonly ExecutableCheckRule[],
): NonNullable<CheckRuleConfiguration['detectorSettings']> {
  let merged: Record<string, unknown> = {};
  for (const rule of rules) {
    merged = mergeConfigRecords(
      merged,
      (rule.configuration.detectorSettings ?? {}) as Record<string, unknown>,
      'detectorSettings',
    );
  }
  return merged as NonNullable<CheckRuleConfiguration['detectorSettings']>;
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
      throw new CheckRuleConfigurationConflictError(
        `Matched check Rules define conflicting ${nextPath}.`,
      );
    }
  }
  return merged;
}

function ruleReference(rule: ExecutableCheckRule): CheckRuleReference {
  return { ruleId: rule.id, ruleKey: rule.key };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export class CheckRuleConfigurationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckRuleConfigurationConflictError';
  }
}

/**
 * Split candidates into publishable Findings and suppressed ones.
 *
 * The guardrail-owned dimension is enforced here: traces that contain a
 * structured decision from an enabled guardrail Rule already produce a
 * deterministic Finding via the guardrail recorder, so the generic
 * `safety-policy-block` detector must not emit a second Finding for them.
 */
export function partitionFindingsByGuardrailOwnership(
  findings: readonly FindingCandidate[],
  guardrailOwnedTraces: ReadonlySet<string> = new Set(),
): { published: FindingCandidate[]; suppressed: FindingCandidate[] } {
  const published: FindingCandidate[] = [];
  const suppressed: FindingCandidate[] = [];
  for (const finding of findings) {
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
