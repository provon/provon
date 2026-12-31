import type { RuleCapability } from '@provon/rules';
import { GUIDE_BINDING_ID, GUIDE_OWNER } from '@provon/checks/rules/projection';
import { ENFORCE_BINDING_ID, ENFORCE_OWNER } from '@provon/guardrails/rule-projection';
import { LEARN_BINDING_ID, LEARN_OWNER, MEMORY_TARGET } from '@provon/memory/projection';

/**
 * The composition-root capability registry. It tells the neutral validator
 * which triggers/actions each concrete executor supports and whether it is
 * synchronous on the request path. Ownership labels live here, never on Rule.
 *
 * The three rule families name the guarantee the platform provides:
 * Enforce runs synchronously on the request/tool path, Guide is delivered to
 * agents as context, and Learn extracts project memory after conversations
 * settle. Adding a future family only requires another binding; the Rule
 * contract itself does not change.
 */
export const RULE_CAPABILITIES: readonly RuleCapability[] = [
  {
    bindingId: ENFORCE_BINDING_ID,
    owner: ENFORCE_OWNER,
    synchronous: true,
    triggers: ['tool_call_pre', 'model_request_pre', 'model_response_post'],
    actions: [{ verb: 'enforce' }, { verb: 'record', targets: ['telemetry', 'check_record'] }],
  },
  {
    bindingId: GUIDE_BINDING_ID,
    owner: GUIDE_OWNER,
    synchronous: false,
    triggers: ['agent_context'],
    actions: [{ verb: 'record', targets: ['telemetry'] }],
  },
  {
    bindingId: LEARN_BINDING_ID,
    owner: LEARN_OWNER,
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
