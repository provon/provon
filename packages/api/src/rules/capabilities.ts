import type { RuleCapability } from '@provon/rules';
import { DIAGNOSIS_BINDING_ID, DIAGNOSIS_OWNER } from '@provon/diagnostics/rules/projection';
import { GUARDRAILS_BINDING_ID, GUARDRAILS_OWNER } from '@provon/guardrails/rule-projection';
import { MEMORY_BINDING_ID, MEMORY_OWNER, MEMORY_TARGET } from '@provon/memory/projection';

/**
 * The composition-root capability registry. It tells the neutral validator
 * which triggers/actions each concrete executor supports and whether it is
 * synchronous on the request path. Ownership labels live here, never on Rule.
 *
 * Adding a future family only requires another binding; the Rule contract
 * itself does not change.
 */
export const RULE_CAPABILITIES: readonly RuleCapability[] = [
  {
    bindingId: GUARDRAILS_BINDING_ID,
    owner: GUARDRAILS_OWNER,
    synchronous: true,
    triggers: ['tool_call_pre', 'model_request_pre', 'model_response_post'],
    actions: [
      { verb: 'enforce' },
      { verb: 'record', targets: ['telemetry', 'check_record'] },
      { verb: 'emit', targets: ['findings'] },
    ],
  },
  {
    bindingId: DIAGNOSIS_BINDING_ID,
    owner: DIAGNOSIS_OWNER,
    synchronous: false,
    triggers: ['conversation_settled', 'backfill'],
    actions: [
      { verb: 'record', targets: ['telemetry'] },
      { verb: 'emit', targets: ['findings'] },
    ],
  },
  {
    bindingId: MEMORY_BINDING_ID,
    owner: MEMORY_OWNER,
    synchronous: false,
    triggers: ['conversation_settled', 'backfill'],
    actions: [
      { verb: 'write', targets: [MEMORY_TARGET] },
      { verb: 'record', targets: ['telemetry'] },
    ],
  },
];

export function ruleCapabilityForOwner(owner: string): RuleCapability | undefined {
  return RULE_CAPABILITIES.find((capability) => capability.owner === owner);
}
