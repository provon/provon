import type { AttributeValue, SpanEvent } from '@provon/telemetry-schema';
import type { GuardrailConfig, GuardrailDecision, GuardrailCheckRecord } from './types.js';
import { blockingGuardrailDecision } from './decision.js';

export function guardrailAttributes(input: {
  mode: GuardrailConfig['mode'];
  decisions: readonly GuardrailDecision[];
}): Record<string, AttributeValue> {
  const matches = input.decisions.filter(isGuardrailPolicyMatch);
  const blocking = blockingGuardrailDecision(matches);
  const first = matches[0];
  const representative = blocking ?? first;
  return compactAttributes({
    'provon.guard.mode': input.mode,
    'provon.guard.triggered': matches.length > 0 ? true : null,
    'provon.guard.action': representative?.action ?? null,
    'provon.guard.plugin.id': representative?.pluginId ?? null,
    'provon.guard.would_action': representative?.wouldAction ?? null,
    'provon.guard.direction': representative?.direction ?? null,
    'provon.guard.category': representative?.category ?? null,
  });
}

export function guardrailEvents(
  decisions: readonly GuardrailDecision[],
  timeMs: number,
): SpanEvent[] {
  return decisions.filter(isGuardrailPolicyMatch).map((decision) => ({
    name: 'provon.guard.match',
    time_ms: timeMs,
    attributes: compactAttributes({
      'provon.guard.plugin.id': decision.pluginId,
      'provon.guard.action': decision.action,
      'provon.guard.would_action': decision.wouldAction ?? null,
      'provon.guard.direction': decision.direction,
      'provon.guard.category': decision.category ?? null,
      'provon.guard.metric': decision.metric ?? null,
      'provon.guard.value': decision.value ?? null,
      'provon.guard.limit': decision.limit ?? null,
      'provon.guard.location.path': decision.location?.path,
      'provon.guard.location.start': decision.location?.start,
      'provon.guard.location.end': decision.location?.end,
      ...(decision.evidence ?? {}),
    }),
  }));
}

/**
 * Buffer read failures are delivery status, not a policy match: counting them
 * as guardrail hits made an aborted stream look like a rule fired.
 */
function isGuardrailPolicyMatch(decision: GuardrailDecision): boolean {
  return decision.metric !== 'guardrail_response_buffer';
}

export function guardrailCheckEvents(records: readonly GuardrailCheckRecord[]): SpanEvent[] {
  return records.map((record) => ({
    name: 'provon.guard.check',
    time_ms: record.startedAtMs + record.durationMs,
    attributes: compactAttributes({
      'provon.guard.plugin.id': record.pluginId,
      'provon.guard.policy.id': record.policyId,
      'provon.guard.direction': record.direction,
      'provon.guard.execution': record.execution,
      'provon.guard.check.status': record.status,
      'provon.guard.check.outcome': record.outcome,
      'provon.guard.check.reason': record.reason,
      'provon.guard.duration_ms': record.durationMs,
      'provon.guard.cached': record.cached,
      'provon.guard.action': record.action,
      'provon.guard.would_action': record.wouldAction,
      'provon.guard.location.path': record.location?.path,
      'provon.guard.location.start': record.location?.start,
      'provon.guard.location.end': record.location?.end,
    }),
  }));
}

/**
 * Orchestration facts for deferred slow input checks. The barrier reason is a
 * guardrail-internal scheduling decision; the API plugin state satisfies this
 * structural shape.
 */
export interface GuardrailParallelChecksTelemetry {
  raced: boolean;
  barrierReason: 'transform_rule' | 'unprotected_endpoint' | null;
  failOpen: boolean;
}

export function guardrailParallelChecksAttributes(
  parallelChecks: GuardrailParallelChecksTelemetry | null | undefined,
): Record<string, AttributeValue> {
  if (!parallelChecks) return {};
  return compactAttributes({
    'provon.guard.parallel.raced': parallelChecks.raced,
    'provon.guard.parallel.barrier_reason': parallelChecks.barrierReason ?? null,
    'provon.guard.parallel.fail_open': parallelChecks.failOpen,
  });
}

function compactAttributes(
  attributes: Record<string, AttributeValue | null | undefined>,
): Record<string, AttributeValue> {
  return Object.fromEntries(
    Object.entries(attributes).filter(
      (entry): entry is [string, AttributeValue] => entry[1] !== null && entry[1] !== undefined,
    ),
  );
}
