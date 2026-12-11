import type { GuardrailCheckRecord } from './types.js';
import type { GuardrailCheck, GuardrailCheckResult, GuardrailSample } from './check-types.js';

/** Projects an already executed check. No execution, scheduling or inspected values. */
export function guardrailCheckRecord(
  check: GuardrailCheck,
  sample: GuardrailSample,
  result: GuardrailCheckResult | null,
  startedAtMs: number,
  endedAtMs: number,
): GuardrailCheckRecord {
  const decisions = result?.status === 'checked' ? result.decisions : [];
  const representative = decisions.find((item) => item.action === 'block') ?? decisions[0];
  const reasonKeys = [
    'provon.guard.semantic.reason',
    'provon.guard.injection.reason',
    'provon.guard.content_safety.reason',
    'provon.guard.action_authorization.reason',
    'provon.guard.buffer',
    'provon.guard.schema.reason',
  ];
  const reason =
    result?.status === 'not_evaluated'
      ? result.reason
      : reasonKeys
          .map((key) => representative?.evidence?.[key])
          .find((value): value is string => typeof value === 'string');
  const errorReasons = new Set([
    'semantic_checker_unavailable',
    'semantic_checker_parse_failed',
    'semantic_misconfigured',
    'checker_unavailable',
    'checker_parse_failed',
    'content_safety_checker_unavailable',
    'content_safety_checker_parse_failed',
    'action_authorization_checker_unavailable',
    'action_authorization_checker_parse_failed',
    'schema_unavailable',
  ]);
  const error = !result || (reason !== undefined && errorReasons.has(reason));
  return {
    pluginId: check.pluginId,
    policyId: check.policyId,
    direction: sample.direction,
    execution: check.execution,
    status: result?.status ?? 'error',
    outcome:
      result?.status === 'not_evaluated'
        ? null
        : error
          ? 'error'
          : decisions.length
            ? 'match'
            : 'pass',
    reason: !result ? 'check_failed' : reason,
    startedAtMs,
    durationMs: Math.max(0, endedAtMs - startedAtMs),
    cached:
      result?.status === 'checked'
        ? (result.cached ?? representative?.evidence?.['provon.guard.cached'] === true)
        : undefined,
    action: representative?.action,
    wouldAction: representative?.wouldAction,
    location: representative?.location,
  };
}
