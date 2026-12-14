import type { GuardrailPreviewResult, GuardrailPreviewTarget } from '@provon/guardrails/preview';
import type { GuardrailDecision } from '@provon/guardrails/types';
import type { GuardrailRuleId } from './guardrail-rules';

/** User-declared expectation for a single probe. */
export type GuardrailTestExpectation = 'any' | 'allow' | 'block';

/**
 * Which policy mode a probe evaluates under.
 *
 * `enforce` answers "does the rule match and what would enforcement do", so it
 * tests the rule itself regardless of the project's live mode. `current`
 * answers "what does the live project mode do right now".
 */
export type GuardrailEvaluationMode = 'enforce' | 'current';

export interface GuardrailDraftSlice {
  mode: unknown;
  rules: unknown;
  // The full profile may carry evaluation policy (for example onEvaluationFailure);
  // the dry run must preserve those fields, so extra keys are retained.
  [key: string]: unknown;
}

/** Stable identity of the policy slice a dry run evaluates. */
export function fingerprintGuardrailDraft(draft: GuardrailDraftSlice): string {
  return JSON.stringify({ mode: draft.mode ?? null, rules: draft.rules ?? [] });
}

/** Build the guardrails payload sent to dry-run for the chosen evaluation mode. */
export function evaluationDraft(
  draft: GuardrailDraftSlice,
  mode: GuardrailEvaluationMode,
): GuardrailDraftSlice {
  return mode === 'enforce' ? { ...draft, mode: 'enforce' } : draft;
}

export type ExpectationVerdict = 'met' | 'unmet';

/**
 * Whether the pipeline determined a blocking result.
 *
 * A normal enforcement run reports `outcome: 'blocked'`. In Audit/Live mode the
 * request is allowed but the decision carries `wouldAction: 'block'`; that is
 * still the rule's blocking determination and must read as a block for a block
 * expectation, otherwise the expectation badge contradicts the "Would block"
 * headline.
 */
export function previewDeterminesBlock(preview: GuardrailPreviewResult): boolean {
  return (
    preview.outcome === 'blocked' ||
    preview.decisions.some((decision) => decision.wouldAction === 'block')
  );
}

/** Project the user's expectation onto the pipeline's blocking determination. */
export function expectationVerdict(
  preview: GuardrailPreviewResult,
  expected: GuardrailTestExpectation,
): ExpectationVerdict | null {
  if (expected === 'any' || preview.outcome === 'not_evaluated') return null;
  const blocked = previewDeterminesBlock(preview);
  return (expected === 'block') === blocked ? 'met' : 'unmet';
}

/**
 * Why a block expectation was met without the request being outright
 * `blocked`. This keeps the badge explanation honest about the enforcement
 * level instead of assuming every would-block came from Audit mode.
 *
 * - `blocked`: the pipeline enforced the block.
 * - `project-audit`: the evaluated policy itself runs in Audit mode.
 * - `rule-audit`: enforcement is on, but the matched check/rule is configured
 *   to Audit (including audit-style evaluation-failure handling).
 * - `not-enforced`: a blocking determination exists but its cause cannot be
 *   narrowed to an Audit level; copy stays generic.
 */
export type BlockExpectationReason = 'blocked' | 'project-audit' | 'rule-audit' | 'not-enforced';

export function blockExpectationReason(
  preview: GuardrailPreviewResult,
  effectiveMode: unknown,
): BlockExpectationReason {
  if (preview.outcome === 'blocked') return 'blocked';
  if (!previewDeterminesBlock(preview)) return 'not-enforced';
  if (effectiveMode === 'audit') return 'project-audit';
  const ruleInAudit = preview.decisions.some(
    (decision) => decision.wouldAction === 'block' && decision.action === 'audit',
  );
  return ruleInAudit ? 'rule-audit' : 'not-enforced';
}

export type TestHeadlineVariant =
  | { kind: 'blocked'; pluginId: string | null }
  | { kind: 'would_block'; pluginIds: string[] }
  | { kind: 'transformed'; pluginIds: string[] }
  | { kind: 'audited'; pluginIds: string[] }
  | { kind: 'allowed' }
  | { kind: 'not_evaluated' };

function uniquePluginIds(decisions: readonly GuardrailDecision[]): string[] {
  return [...new Set(decisions.map((decision) => decision.pluginId))];
}

/**
 * Classify the pipeline result into the headline state.
 *
 * The distinction the UI must not blur: an `allowed` outcome can still carry
 * decisions whose `wouldAction` is `block` (project Audit mode or a per-rule
 * audit action). Those must read as "Would block", never as a green pass.
 */
export function resolveTestHeadline(preview: GuardrailPreviewResult): TestHeadlineVariant {
  if (preview.outcome === 'blocked') {
    return { kind: 'blocked', pluginId: preview.blockingDecision?.pluginId ?? null };
  }
  if (preview.outcome === 'not_evaluated') return { kind: 'not_evaluated' };

  const wouldBlock = preview.decisions.filter((decision) => decision.wouldAction === 'block');
  if (wouldBlock.length > 0) {
    return { kind: 'would_block', pluginIds: uniquePluginIds(wouldBlock) };
  }

  const transforms = preview.decisions.filter((decision) => decision.action === 'transform');
  if (transforms.length > 0) {
    return { kind: 'transformed', pluginIds: uniquePluginIds(transforms) };
  }

  const audits = preview.decisions.filter((decision) => decision.action === 'audit');
  if (audits.length > 0) {
    return { kind: 'audited', pluginIds: uniquePluginIds(audits) };
  }

  return { kind: 'allowed' };
}

/** Rules whose dedicated probe target is unambiguous; others keep the default. */
const RULE_PREFERRED_TARGET: Partial<Record<GuardrailRuleId, GuardrailPreviewTarget>> = {
  tool_call_denylist: 'tool_call',
};

export function preferredTargetForRule(
  ruleId: GuardrailRuleId | null | undefined,
): GuardrailPreviewTarget | null {
  return ruleId ? (RULE_PREFERRED_TARGET[ruleId] ?? null) : null;
}

/** Coarse, user-facing grouping of a single check row. */
export type GuardrailCheckGroup = 'attention' | 'match' | 'pass' | 'unavailable';

export interface CheckGroupSummary {
  total: number;
  attention: number;
  match: number;
  pass: number;
  unavailable: number;
}

/** Count check rows per group for the filter chips. */
export function summarizeCheckGroups(groups: readonly GuardrailCheckGroup[]): CheckGroupSummary {
  const summary: CheckGroupSummary = {
    total: groups.length,
    attention: 0,
    match: 0,
    pass: 0,
    unavailable: 0,
  };
  for (const group of groups) summary[group] += 1;
  return summary;
}
