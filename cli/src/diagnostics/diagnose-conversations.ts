import { diagnoseConversation } from '@provon/diagnostics/conversation-diagnosis';
import { createReviewCache } from '@provon/diagnostics/conversation-diagnosis/cache';
import {
  sumDiagnosisFunnels,
  summarizeDiagnosisFunnel,
  type DiagnosisStageCounters,
} from '@provon/diagnostics/conversation-diagnosis/telemetry';
import {
  executeDiagnosticRules,
  type DiagnosticRuleSetExecutionResult,
  type ExecutableDiagnosticRule,
} from '@provon/diagnostics/rules/execution';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  type DiagnosticRuleKey,
  type DiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import type { SignalReviewer } from '@provon/diagnostics/review/schema';
import { builtinDiagnosticCatalog } from '@provon/diagnostics/detectors/catalog';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { EvaluatedSignal, FindingCandidate } from '@provon/diagnostics/types';
import type { ReviewBundle } from '@provon/diagnostics/review/schema';
import type { DiagnosisProfile } from '@provon/diagnostics/conversation-diagnosis';
import { diagnoseCapabilities, type DiagnosticsCapabilities } from './diagnose-capability.js';

export type { DiagnosticRuleSetExecutionResult, ExecutableDiagnosticRule };

export interface DiagnoseConversationsOptions {
  /** Which diagnosis profile this run performs. */
  profile: DiagnosisProfile;
  /** Selected rule keys; empty means all built-in rules. */
  ruleKeys?: readonly DiagnosticRuleKey[];
  /** Minimum signal score (0-1). */
  minScore?: number;
  /** Minimum diagnostic confidence for a promoted Finding (0-1). */
  minConfidence?: number;
  /**
   * Per-rule configuration, supplying user customizations (lexicon pattern
   * overrides and numeric detector settings). Rules without an entry use their
   * built-in default configuration.
   */
  configurations?: Partial<Record<DiagnosticRuleKey, DiagnosticRuleConfiguration>>;
}

export interface DiagnoseConversationsResult {
  /** The capability descriptor for the requested mode, surfaced verbatim. */
  capability: DiagnosticsCapabilities;
  executions: DiagnosticRuleSetExecutionResult[];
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
  funnel: DiagnosisStageCounters;
}

/**
 * Runs each conversation exactly once. Matching Rules contribute a single
 * effective category policy and detector environment for that execution.
 */
export async function diagnoseConversations(input: {
  trajectories: readonly ConversationTrajectoryEvidence[];
  options: DiagnoseConversationsOptions;
  reviewer?: SignalReviewer | null;
}): Promise<DiagnoseConversationsResult> {
  const deps = {
    catalog: builtinDiagnosticCatalog,
    reviewer: input.reviewer ?? null,
    reviewCache: createReviewCache(),
  };
  const rules = buildExecutableDiagnosticRules(input.options);

  const executions: DiagnosticRuleSetExecutionResult[] = [];
  const funnelInputs: DiagnosisStageCounters[] = [];
  for (const trajectory of input.trajectories) {
    const execution = await executeDiagnosticRules({
      rules,
      trajectory,
      diagnose: (diagnoseInput) =>
        diagnoseConversation(
          {
            ...diagnoseInput,
            options: { ...diagnoseInput.options, profile: input.options.profile },
          },
          deps,
        ),
    });
    executions.push(execution);
    if (execution.status === 'completed') {
      funnelInputs.push(summarizeDiagnosisFunnel(execution.diagnosis));
    }
  }

  const reviewErrors = collectReviewErrors(executions);
  const reviewRequests = executions.flatMap((execution) =>
    execution.status === 'completed' ? execution.diagnosis.reviewRequests : [],
  );
  const signalAssessments = executions.flatMap((execution) =>
    execution.status === 'completed' ? execution.diagnosis.signalAssessments : [],
  );
  const findings = dedupeFindings(
    executions.flatMap((execution) => (execution.status === 'completed' ? execution.findings : [])),
  );

  const reviewCueCount = executions.reduce(
    (count, execution) =>
      count + (execution.status === 'completed' ? execution.diagnosis.reviewCueCount : 0),
    0,
  );

  return {
    capability: diagnoseCapabilities(input.options.profile),
    executions,
    signalAssessments,
    findings,
    reviewErrors,
    reviewRequests,
    reviewCueCount,
    funnel: sumDiagnosisFunnels(funnelInputs),
  };
}

export function buildExecutableDiagnosticRules(
  options: DiagnoseConversationsOptions,
): ExecutableDiagnosticRule[] {
  const selected = new Set(
    options.ruleKeys && options.ruleKeys.length > 0
      ? options.ruleKeys
      : BUILTIN_DIAGNOSTIC_RULES.map((rule) => rule.key),
  );
  return BUILTIN_DIAGNOSTIC_RULES.filter((definition) => selected.has(definition.key)).map(
    (definition) => {
      const userConfig = options.configurations?.[definition.key];
      const configuration: DiagnosticRuleConfiguration = {
        ...definition.defaultConfiguration,
        ...userConfig,
        ...(options.minScore !== undefined ? { minSignalScore: options.minScore } : {}),
        ...(options.minConfidence !== undefined
          ? { minDiagnosticConfidence: options.minConfidence }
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

function collectReviewErrors(executions: DiagnosticRuleSetExecutionResult[]): string[] {
  return executions
    .filter(
      (
        execution,
      ): execution is Extract<DiagnosticRuleSetExecutionResult, { status: 'completed' }> =>
        execution.status === 'completed',
    )
    .map((execution) => execution.diagnosis.reviewError)
    .filter((error): error is string => Boolean(error));
}
