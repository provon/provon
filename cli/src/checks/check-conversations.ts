import { checkConversation } from '@provon/checks/conversation-check';
import { createReviewCache } from '@provon/checks/conversation-check/cache';
import {
  sumCheckFunnels,
  summarizeCheckFunnel,
  type CheckStageCounters,
} from '@provon/checks/conversation-check/telemetry';
import {
  executeCheckRules,
  type CheckRuleSetExecutionResult,
  type ExecutableCheckRule,
} from '@provon/checks/rules/execution';
import {
  BUILTIN_CHECK_RULES,
  type CheckRuleKey,
  type CheckRuleConfiguration,
} from '@provon/checks/rules/definitions';
import type { SignalReviewer } from '@provon/checks/review/schema';
import { builtinCheckCatalog } from '@provon/checks/detectors/catalog';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { EvaluatedSignal, FindingCandidate } from '@provon/checks/types';
import type { ReviewBundle } from '@provon/checks/review/schema';
import type { CheckProfile } from '@provon/checks/conversation-check';
import { checkCapabilities, type ChecksCapabilities } from './check-capability.js';

export type { CheckRuleSetExecutionResult, ExecutableCheckRule };

export interface CheckConversationsOptions {
  /** Which check profile this run performs. */
  profile: CheckProfile;
  /** Selected rule keys; empty means all built-in rules. */
  ruleKeys?: readonly CheckRuleKey[];
  /** Minimum signal score (0-1). */
  minScore?: number;
  /** Minimum check confidence for a promoted Finding (0-1). */
  minConfidence?: number;
  /**
   * Per-rule configuration, supplying user customizations (lexicon pattern
   * overrides and numeric detector settings). Rules without an entry use their
   * built-in default configuration.
   */
  configurations?: Partial<Record<CheckRuleKey, CheckRuleConfiguration>>;
}

export interface CheckConversationsResult {
  /** The capability descriptor for the requested mode, surfaced verbatim. */
  capability: ChecksCapabilities;
  executions: CheckRuleSetExecutionResult[];
  signalAssessments: EvaluatedSignal[];
  findings: FindingCandidate[];
  reviewErrors: string[];
  /**
   * Lead/review queue: bundles awaiting external review when no in-process
   * reviewer is wired. Credible-but-unclosed signals live here rather than being
   * dropped.
   */
  reviewRequests: ReviewBundle[];
  /** In-scope neutral review cues that deterministic rule-signals does not publish. */
  reviewCueCount: number;
  /**
   * Aggregated publication funnel across conversation-scoped executions.
   */
  funnel: CheckStageCounters;
}

/**
 * Runs each conversation exactly once. Matching Rules contribute a single
 * effective category policy and detector environment for that execution.
 */
export async function checkConversations(input: {
  trajectories: readonly ConversationTrajectoryEvidence[];
  options: CheckConversationsOptions;
  reviewer?: SignalReviewer | null;
}): Promise<CheckConversationsResult> {
  const deps = {
    catalog: builtinCheckCatalog,
    reviewer: input.reviewer ?? null,
    reviewCache: createReviewCache(),
  };
  const rules = buildExecutableCheckRules(input.options);

  const executions: CheckRuleSetExecutionResult[] = [];
  const funnelInputs: CheckStageCounters[] = [];
  for (const trajectory of input.trajectories) {
    const execution = await executeCheckRules({
      rules,
      trajectory,
      check: (checkInput) =>
        checkConversation(
          {
            ...checkInput,
            options: { ...checkInput.options, profile: input.options.profile },
          },
          deps,
        ),
    });
    executions.push(execution);
    if (execution.status === 'completed') {
      funnelInputs.push(summarizeCheckFunnel(execution.check));
    }
  }

  const reviewErrors = collectReviewErrors(executions);
  const reviewRequests = executions.flatMap((execution) =>
    execution.status === 'completed' ? execution.check.reviewRequests : [],
  );
  const signalAssessments = executions.flatMap((execution) =>
    execution.status === 'completed' ? execution.check.signalAssessments : [],
  );
  const findings = dedupeFindings(
    executions.flatMap((execution) => (execution.status === 'completed' ? execution.findings : [])),
  );

  const reviewCueCount = executions.reduce(
    (count, execution) =>
      count + (execution.status === 'completed' ? execution.check.reviewCueCount : 0),
    0,
  );

  return {
    capability: checkCapabilities(input.options.profile),
    executions,
    signalAssessments,
    findings,
    reviewErrors,
    reviewRequests,
    reviewCueCount,
    funnel: sumCheckFunnels(funnelInputs),
  };
}

export function buildExecutableCheckRules(
  options: CheckConversationsOptions,
): ExecutableCheckRule[] {
  const selected = new Set(
    options.ruleKeys && options.ruleKeys.length > 0
      ? options.ruleKeys
      : BUILTIN_CHECK_RULES.map((rule) => rule.key),
  );
  return BUILTIN_CHECK_RULES.filter((definition) => selected.has(definition.key)).map(
    (definition) => {
      const userConfig = options.configurations?.[definition.key];
      const configuration: CheckRuleConfiguration = {
        ...definition.defaultConfiguration,
        ...userConfig,
        ...(options.minScore !== undefined ? { minSignalScore: options.minScore } : {}),
        ...(options.minConfidence !== undefined
          ? { minCheckConfidence: options.minConfidence }
          : {}),
      };
      return {
        id: `builtin:${definition.key}`,
        key: definition.key,
        categoryKeys: definition.categoryKeys,
        configuration,
      };
    },
  );
}

export function dedupeFindings(findings: readonly FindingCandidate[]): FindingCandidate[] {
  const byIdentity = new Map<string, FindingCandidate>();
  for (const finding of findings) {
    const current = byIdentity.get(finding.observationFingerprint);
    if (!current || finding.score > current.score) {
      byIdentity.set(finding.observationFingerprint, finding);
    }
  }
  return [...byIdentity.values()].sort(
    (left, right) =>
      right.score - left.score ||
      right.confidence - left.confidence ||
      left.id.localeCompare(right.id),
  );
}

function collectReviewErrors(executions: CheckRuleSetExecutionResult[]): string[] {
  return executions
    .filter(
      (execution): execution is Extract<CheckRuleSetExecutionResult, { status: 'completed' }> =>
        execution.status === 'completed',
    )
    .map((execution) => execution.check.reviewError)
    .filter((error): error is string => Boolean(error));
}
