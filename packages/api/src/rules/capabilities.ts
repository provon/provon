import type { RuleCapability } from '@provon/rules';
import { DIAGNOSIS_BINDING_ID, DIAGNOSIS_OWNER } from '@provon/diagnostics/rules/projection';
import { ENFORCEMENT_BINDING_ID, ENFORCEMENT_OWNER } from '@provon/guardrails/rule-projection';

/**
 * The composition-root capability registry. It tells the neutral validator
 * which triggers/actions each concrete executor supports and whether it is
 * synchronous on the request path. Ownership labels live here, never on Rule.
 *
 * Memory/future families are added by registering another binding; the Rule
 * contract itself does not change.
 */
export const RULE_CAPABILITIES: readonly RuleCapability[] = [
  {
    bindingId: ENFORCEMENT_BINDING_ID,
    owner: ENFORCEMENT_OWNER,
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
];

export function ruleCapabilityForOwner(owner: string): RuleCapability | undefined {
  return RULE_CAPABILITIES.find((capability) => capability.owner === owner);
}
