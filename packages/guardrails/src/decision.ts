import type {
  GuardrailConfig,
  GuardrailAction,
  GuardrailDecisionAction,
  GuardrailDirection,
  GuardrailDecision,
  GuardrailMatch,
} from './types.js';
/**
 * Assembles the decision vocabulary around one match. Shared by the one-shot
 * evaluator and the chunk-wise stream scanner so audit/enforce semantics
 * cannot drift between the two paths.
 */
export function guardrailDecisionFromMatch(input: {
  config: GuardrailConfig;
  pluginId: string;
  direction: GuardrailDirection;
  effectiveAction: GuardrailAction;
  match: GuardrailMatch;
}): GuardrailDecision {
  return {
    ...guardrailDecision({
      pluginId: input.pluginId,
      mode: input.config.mode === 'enforce' ? 'enforce' : 'audit',
      action: input.effectiveAction,
      direction: input.direction,
    }),
    ...input.match,
  };
}

export function blockingGuardrailDecision(
  decisions: readonly GuardrailDecision[],
): GuardrailDecision | null {
  for (const decision of decisions) {
    if (decision.action === 'block') return decision;
  }
  return null;
}

/**
 * Bounded, client-facing projection of one guardrail decision. It carries only
 * enums and numeric measurements — never matched text, replacement bodies, or
 * free-form model output. Reason codes are read from a fixed allow-list of
 * evidence keys so the response cannot leak arbitrary evidence content.
 */
export interface GuardrailDecisionDetail {
  pluginId: string;
  action: GuardrailDecisionAction;
  direction: GuardrailDirection;
  wouldAction?: GuardrailDecisionAction;
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  reason?: string;
  location?: GuardrailDecision['location'];
}

const REASON_EVIDENCE_KEYS = [
  'provon.guard.semantic.reason',
  'provon.guard.injection.reason',
  'provon.guard.content_safety.reason',
  'provon.guard.action_authorization.reason',
  'provon.guard.schema.reason',
  'provon.guard.buffer',
  // Administrator-configured denylist reason; last so rule-specific codes win.
  'provon.guard.reason',
] as const;

export function guardrailDecisionDetail(decision: GuardrailDecision): GuardrailDecisionDetail {
  const reason = REASON_EVIDENCE_KEYS.map((key) => decision.evidence?.[key]).filter(
    (entry): entry is string => typeof entry === 'string' && entry.length > 0,
  )[0];
  return {
    pluginId: decision.pluginId,
    action: decision.action,
    direction: decision.direction,
    ...(decision.wouldAction ? { wouldAction: decision.wouldAction } : {}),
    ...(decision.category ? { category: decision.category } : {}),
    ...(decision.metric ? { metric: decision.metric } : {}),
    ...(decision.value !== undefined ? { value: decision.value } : {}),
    ...(decision.limit !== undefined ? { limit: decision.limit } : {}),
    ...(reason ? { reason } : {}),
    ...(decision.location
      ? { location: { ...decision.location, path: decision.location.path.slice(0, 512) } }
      : {}),
  };
}

export function guardrailDecision(input: {
  pluginId: string;
  mode: 'audit' | 'enforce';
  action: GuardrailAction;
  direction: GuardrailDirection;
  category?: string | null;
  evidence?: GuardrailDecision['evidence'];
}): GuardrailDecision {
  const audit = input.mode === 'audit' || input.action === 'audit';
  return {
    pluginId: input.pluginId,
    action: audit ? 'audit' : input.action,
    ...(audit && input.action !== 'audit' ? { wouldAction: input.action } : {}),
    direction: input.direction,
    ...(input.category ? { category: input.category } : {}),
    ...(input.evidence ? { evidence: input.evidence } : {}),
  };
}

export function guardrailBufferFailure(
  pluginId: string,
  status: 'too_large' | 'incomplete' | 'unsupported_endpoint',
  audit: boolean,
): GuardrailDecision {
  return {
    pluginId,
    action: audit ? 'audit' : 'block',
    direction: 'output',
    metric: 'guardrail_response_buffer',
    evidence: {
      'provon.guard.buffer':
        status === 'too_large'
          ? 'payload_too_large'
          : status === 'incomplete'
            ? 'buffer_incomplete'
            : 'unsupported_endpoint',
    },
  };
}
