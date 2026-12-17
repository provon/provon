import { buildSemanticContext, semanticContextBudgetChars } from './context.js';
import type { SemanticGuardrailPolicy } from './policy.js';
import type { SemanticChecker, SemanticReasonCode, SemanticRecord } from './types.js';
import type { GuardrailEndpoint, GuardrailDecision, GuardrailDirection } from '../../types.js';
import { SemanticCheckerError } from './model-checker.js';
import { guardrailDecision } from '../../decision.js';
import type { AttributeValue } from '@provon/telemetry-schema';

export function semanticPolicyDecision(
  policy: SemanticGuardrailPolicy,
  direction: GuardrailDirection,
  reasonCode: SemanticReasonCode,
  bytes: number,
  durationMs: number,
  category?: string | null,
  contextAssembly?: {
    omittedItems: number;
    truncatedItems: number;
  },
): GuardrailDecision {
  const decision = semanticGuardrailDecision({
    record: { policyId: policy.policyId, reasonCode, bytes, durationMs },
    configuredAction: policy.configuredAction,
    mode: policy.mode,
    direction,
    policyId: policy.policyId,
    ...(contextAssembly ? { contextAssembly } : {}),
  });
  return {
    ...decision,
    ...(category ? { category } : {}),
    evidence: { ...decision.evidence, 'provon.guard.semantic.policy_id': policy.policyId },
  };
}

export async function evaluateSemanticPolicy(input: {
  policy: SemanticGuardrailPolicy;
  direction: GuardrailDirection;
  endpoint: GuardrailEndpoint | null;
  /**
   * Whether the reviewed boundary must map to a protected response endpoint.
   * A local tool-call review has no wire endpoint; its caller already chose the
   * rule for that boundary.
   */
  requiresEndpoint?: boolean;
  body: Record<string, unknown> | null;
  segment: string;
  checker: SemanticChecker | null;
  contextWindow: number | null;
  signal: AbortSignal;
  now: () => number;
  onVerdict?: (cached: boolean) => void;
}): Promise<GuardrailDecision | null> {
  const { policy } = input;
  const bytes = new TextEncoder().encode(input.segment).byteLength;
  const context = buildSemanticContext({
    body: input.body,
    maxChars: semanticContextBudgetChars(policy, input.contextWindow),
  });
  const decision = (reason: SemanticReasonCode, duration = 0, category?: string | null) =>
    semanticPolicyDecision(
      policy,
      input.direction,
      reason,
      bytes,
      duration,
      category,
      context.kind === 'ok' ? context : undefined,
    );
  if (
    input.requiresEndpoint !== false &&
    (!input.endpoint || !policy.protectedEndpoints.includes(input.endpoint))
  )
    return decision('semantic_unprotectable_endpoint');
  if (bytes > policy.maxSegmentBytes) return decision('semantic_payload_too_large');
  if (context.kind === 'too_large') return decision('semantic_context_too_large');
  const started = input.now();
  try {
    if (!input.checker) throw new SemanticCheckerError('semantic_checker_unavailable');
    const verdict = await input.checker.check({
      policy,
      context: context.text,
      segment: input.segment,
      signal: input.signal,
    });
    input.onVerdict?.(verdict.cached === true);
    if (verdict.verdict !== 'block') return null;
    const result = decision('semantic_flagged', input.now() - started, verdict.category);
    return 'cached' in verdict && verdict.cached
      ? { ...result, evidence: { ...result.evidence, 'provon.guard.cached': true } }
      : result;
  } catch (error) {
    const reason =
      error instanceof SemanticCheckerError ? error.code : 'semantic_checker_unavailable';
    const result = decision(reason, input.now() - started);
    return policy.onCheckerError === 'open'
      ? {
          ...result,
          action: 'audit',
          wouldAction: policy.configuredAction === 'block' ? 'block' : undefined,
        }
      : result;
  }
}

/* ---------- decision constructor ---------- */
/**
 * The single builder that turns a audit-side record into a traceable
 * GuardrailDecision, using the same audit/enforce action projection as match
 * checks:
 *  - configuredAction='audit'  → action='audit' (no wouldAction), always.
 *  - configuredAction='block' + mode='enforce' → action='block'.
 *  - configuredAction='block' + mode='audit' → action='audit', wouldAction='block'.
 *
 * Evidence carries only fixed, bounded keys — no raw model output, no body.
 */
export function semanticGuardrailDecision(input: {
  record: SemanticRecord;
  configuredAction: 'audit' | 'block';
  mode: 'audit' | 'enforce';
  direction: GuardrailDirection;
  policyId?: string | null;
  contextAssembly?: {
    omittedItems?: number;
    truncatedItems?: number;
  };
}): GuardrailDecision {
  const evidence: Record<string, AttributeValue> = {
    'provon.guard.semantic.reason': input.record.reasonCode ?? null,
    'provon.guard.semantic.bytes': input.record.bytes,
    'provon.guard.semantic.duration_ms': input.record.durationMs,
  };
  if (input.contextAssembly && (input.contextAssembly.omittedItems ?? 0) > 0) {
    evidence['provon.guard.semantic.context.omitted'] = input.contextAssembly.omittedItems!;
  }
  if (input.contextAssembly && (input.contextAssembly.truncatedItems ?? 0) > 0) {
    evidence['provon.guard.semantic.context.truncated'] = input.contextAssembly.truncatedItems!;
  }
  return guardrailDecision({
    pluginId: 'provon.guard.semantic',
    action: input.configuredAction,
    posture: input.mode,
    direction: input.direction,
    category: input.policyId,
    evidence,
  });
}
