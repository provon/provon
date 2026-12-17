import { semanticGuardrailDecision } from './policy-check.js';
import type { GuardrailRule, GuardrailDecision } from '../../types.js';
const SEMANTIC_PLUGIN_ID = 'provon.guard.semantic';
/**
 * True when at least one block-action semantic policy is enforced. Endpoints
 * that bypass the HTTP plugin pipeline (e.g. Realtime WebSocket) use this to
 * refuse explicitly instead of silently serving unprotected traffic.
 *
 * Production posture is always enforce; whether a policy actually blocks is
 * determined by its own action, so no global mode is consulted.
 */
export function semanticGuardrailEnforced(input: { plugins: readonly GuardrailRule[] }): boolean {
  return input.plugins.some((plugin) => {
    if (plugin.id !== SEMANTIC_PLUGIN_ID || plugin.enabled === false) return false;
    const policies = plugin.config?.policies;
    return (
      Array.isArray(policies) &&
      policies.some((policy) => isRecord(policy) && policy.action === 'block')
    );
  });
}

export function semanticUnprotectableDecision(): GuardrailDecision {
  return semanticGuardrailDecision({
    record: {
      policyId: null,
      reasonCode: 'semantic_unprotectable_endpoint',
      bytes: 0,
      durationMs: 0,
    },
    configuredAction: 'block',
    mode: 'enforce',
    direction: 'output',
  });
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
