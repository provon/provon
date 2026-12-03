import { semanticGuardrailDecision } from './policy-check.js';
import type { GuardrailRule, GuardrailDecision, GuardrailMode } from '../../types.js';
const SEMANTIC_PLUGIN_ID = 'provon.guard.semantic';
/**
 * True when at least one block-action semantic policy is enforced. Endpoints
 * that bypass the HTTP plugin pipeline (e.g. Realtime WebSocket) use this to
 * refuse explicitly instead of silently serving unprotected traffic.
 */
export function semanticGuardrailEnforced(input: {
  plugins: readonly GuardrailRule[];
  guardrailsMode: GuardrailMode | null | undefined;
}): boolean {
  if (input.guardrailsMode !== 'enforce') return false;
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
