import type { GuardrailDecision, GuardrailDecisionAction } from './types.js';

/**
 * Guardrail-evidence capture policy.
 *
 * This is the guardrails domain's answer to "which requests are worth retaining
 * as evidence of guardrail decisions". The generic capture engine (mode,
 * latency/cost/token/status signals) lives in the trace capability; gateway
 * composes both and owns the runtime decision. Keeping the action vocabulary
 * here means `ask`/`block`/`audit`/`transform` semantics are defined once, next
 * to the decisions that produce them.
 *
 * A request is retained when ANY of its decisions carries an action in
 * `actions`; a request can hold several decisions (for example an audit hit
 * followed by a block), so selection is a set membership test, not a single
 * boolean per action.
 */
export const GUARDRAIL_EVIDENCE_ACTIONS = ['block', 'ask', 'audit', 'transform'] as const;

export type GuardrailEvidenceAction = (typeof GUARDRAIL_EVIDENCE_ACTIONS)[number];

export interface GuardrailEvidenceCaptureConfig {
  /** Decision actions whose requests are retained. Empty means no action-based retention. */
  actions: readonly GuardrailEvidenceAction[];
  /** Also retain failed exchanges (4xx/5xx or upstream error) as supporting evidence. */
  includeFailed: boolean;
  /** Attach model-review calls as child spans of a retained request trace. */
  includeModelReviews: boolean;
}

/**
 * Safe defaults for projects that have not configured evidence capture: keep
 * blocks and audit-mode matches plus failures and reviewer spans. `ask` and
 * `transform` are available but opt-in.
 */
export const DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE: GuardrailEvidenceCaptureConfig = {
  actions: ['block', 'audit'],
  includeFailed: true,
  includeModelReviews: true,
};

const ACTION_SET: ReadonlySet<string> = new Set(GUARDRAIL_EVIDENCE_ACTIONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeActions(value: unknown): GuardrailEvidenceAction[] {
  if (!Array.isArray(value)) return [...DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE.actions];
  const seen = new Set<string>();
  const actions: GuardrailEvidenceAction[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !ACTION_SET.has(entry) || seen.has(entry)) continue;
    seen.add(entry);
    actions.push(entry as GuardrailEvidenceAction);
  }
  // Preserve the canonical action order regardless of the order the UI sent.
  return GUARDRAIL_EVIDENCE_ACTIONS.filter((action) => seen.has(action));
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Normalizes an untrusted evidence-capture document. An absent `actions` field
 * falls back to the safe defaults, while an explicit empty array is preserved
 * (the operator turned every action off).
 */
export function normalizeGuardrailEvidenceCapture(value: unknown): GuardrailEvidenceCaptureConfig {
  const record = isRecord(value) ? value : {};
  return {
    actions: normalizeActions(record.actions),
    includeFailed: booleanOrDefault(
      record.includeFailed,
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE.includeFailed,
    ),
    includeModelReviews: booleanOrDefault(
      record.includeModelReviews,
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE.includeModelReviews,
    ),
  };
}

/** The distinct decision actions present on a request. */
export function guardrailEvidenceActionsOf(
  decisions: readonly GuardrailDecision[] | null | undefined,
): Set<GuardrailDecisionAction> {
  return new Set((decisions ?? []).map((decision) => decision.action));
}

/**
 * True when at least one decision action is selected by the evidence policy.
 * Does not consider `wouldAction`: audit-mode decisions carry `action: 'audit'`,
 * and the hypothetical enforce action is reported separately.
 */
export function guardrailEvidenceCaptureMatches(
  decisions: readonly GuardrailDecision[] | null | undefined,
  config: GuardrailEvidenceCaptureConfig,
): boolean {
  if (config.actions.length === 0) return false;
  const selected = new Set<string>(config.actions);
  return (decisions ?? []).some((decision) => selected.has(decision.action));
}
