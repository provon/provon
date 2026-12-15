import { normalizeGuardrailConfig, normalizeGuardrailRules } from '@provon/guardrails/config';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { GatewayToolCheckSettingsStore } from '@provon/meta-store/gateway/tool-check-settings';

/** Guardrail policy MCP tool checks and the agent-hook evaluation route consume. */
export interface GatewayToolCheckPolicy {
  config: GuardrailConfig;
  rules: readonly GuardrailRule[];
}

/** Request-scoped project policy source; payload budgets stay with MCP. */
export interface ToolCheckPolicySource {
  get(input: { projectId: string }): Promise<GatewayToolCheckPolicy>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Projects the raw persisted gateway document into the lightweight policy
 * MCP tool checks need. This is the read-only counterpart of the composite
 * settings normalization in `gateway/settings/document`: it intentionally
 * loads only guardrail config/rule normalization, not the provider catalog.
 *
 * A project without a settings row has no guardrail policy and resolves to
 * protection `off`; an existing row uses the guardrails safe defaults (mode
 * `enforce`), matching the composite document normalization.
 */
export function normalizeGatewayToolCheckPolicy(config: unknown): GatewayToolCheckPolicy {
  if (!config) return { config: { mode: 'off' }, rules: [] };
  const record = isRecord(config) ? config : {};
  return {
    config: normalizeGuardrailConfig(record.guardrails),
    rules: normalizeGuardrailRules(record.plugins),
  };
}

/** Adapts the raw meta-store read port into the normalized policy source. */
export function createGuardrailToolCheckPolicySource(
  rawStore: GatewayToolCheckSettingsStore,
): ToolCheckPolicySource {
  return {
    async get(input) {
      return normalizeGatewayToolCheckPolicy(await rawStore.get(input));
    },
  };
}
