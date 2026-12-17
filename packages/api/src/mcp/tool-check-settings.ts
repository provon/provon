import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { RuleStore } from '@provon/rules';
import { loadEnforcementSettings } from '../rules/enforcement-settings.js';

/** Guardrail policy MCP tool checks and the agent-hook evaluation route consume. */
export interface GatewayToolCheckPolicy {
  config: GuardrailConfig;
  rules: readonly GuardrailRule[];
  /**
   * Resolved project posture for the agent-hook wire contract. The project-wide
   * audit/enforce switch is gone: `off` means no usable rule exists, while
   * `enforce` means at least one enabled rule evaluates (each rule's own
   * `action` still decides audit vs block/transform).
   */
  posture: 'off' | 'enforce';
}

/** Request-scoped project policy source; payload budgets stay with MCP. */
export interface ToolCheckPolicySource {
  get(input: { projectId: string }): Promise<GatewayToolCheckPolicy>;
}

/**
 * Rule-table-backed policy source. The unified `rules` table is the single
 * runtime source for enforcement: the Rules workspace, `/v1/rules` and the
 * demo seed all write there, so agent-hook evaluation and MCP tool checks read
 * the same projected native policy as the gateway proxy.
 */
export function createRuleBackedToolCheckPolicySource(ruleStore: RuleStore): ToolCheckPolicySource {
  return {
    async get(input) {
      const enforcement = await loadEnforcementSettings(ruleStore, input.projectId);
      const posture: GatewayToolCheckPolicy['posture'] = enforcement.plugins.some(
        (rule) => rule.enabled !== false,
      )
        ? 'enforce'
        : 'off';
      return { config: enforcement.config, rules: enforcement.plugins, posture };
    },
  };
}
