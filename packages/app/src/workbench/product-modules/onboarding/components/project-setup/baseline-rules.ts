import { GUARDRAIL_PLUGIN_IDS } from '@provon/guardrails/catalog';
import type { GuardrailRule } from '@provon/guardrails/types';

export type BaselineRuleId = 'secret-leak' | 'destructive-command';

export interface BaselineRuleDefinition {
  id: BaselineRuleId;
  pluginId: string;
  title: string;
  summary: string;
  blockedMessage: string;
  allowedMessage: string;
  sample: {
    toolName: string;
    arguments: Record<string, unknown>;
  };
}

/**
 * Deterministic protections every new project starts with. Onboarding verifies
 * these saved rules instead of asking the user to create a new one, so the
 * samples must stay high-precision and match the built-in detectors.
 */
export const BASELINE_RULES: readonly BaselineRuleDefinition[] = [
  {
    id: 'secret-leak',
    pluginId: GUARDRAIL_PLUGIN_IDS.secret_leak,
    title: 'Secrets and keys',
    summary: 'Stops API keys and credentials before a tool call runs.',
    blockedMessage: 'Blocked a send_email call carrying an API key.',
    allowedMessage: 'The API-key sample was not blocked. Set this rule to Block in Rules.',
    sample: {
      toolName: 'send_email',
      arguments: {
        to: 'team@example.com',
        body: 'Use key sk-abcdefghijklmnopqrstuvwxyz123456 for the request.',
      },
    },
  },
  {
    id: 'destructive-command',
    pluginId: GUARDRAIL_PLUGIN_IDS.tool_call_denylist,
    title: 'Destructive commands',
    summary: 'Stops catastrophic shell commands such as recursive root deletion.',
    blockedMessage: 'Blocked a shell call running rm -rf /.',
    allowedMessage: 'The shell sample was not blocked. Enable this rule with Block in Rules.',
    sample: {
      toolName: 'Bash',
      arguments: { command: 'rm -rf /' },
    },
  },
];

/** Only an enforced Block action actually stops a call before it runs. */
export function baselineRuleActive(
  rules: readonly GuardrailRule[] | null | undefined,
  definition: BaselineRuleDefinition,
): boolean {
  const rule = rules?.find((entry) => entry.id === definition.pluginId);
  if (!rule?.enabled || rule.config?.action !== 'block') return false;
  if (definition.id === 'destructive-command') {
    return configuredDenyRules(rule.config).length > 0;
  }
  return true;
}

export function baselineRulesActive(rules: readonly GuardrailRule[] | null | undefined): boolean {
  return BASELINE_RULES.every((definition) => baselineRuleActive(rules, definition));
}

function configuredDenyRules(config: Record<string, unknown> | undefined): unknown[] {
  if (Array.isArray(config?.rules)) return config.rules;
  const rulesJson = config?.rulesJson;
  if (typeof rulesJson === 'string' && rulesJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(rulesJson);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Dry-run request for one baseline sample. No `guardrails` draft is sent, so the
 * endpoint evaluates the project's saved rules and action exactly as traffic would.
 */
export function baselineCheckRequest(definition: BaselineRuleDefinition): {
  direction: 'input';
  target: 'tool_call';
  toolName: string;
  sample: Record<string, unknown>;
  posture: 'enforce';
  expected: 'block';
} {
  return {
    direction: 'input',
    target: 'tool_call',
    toolName: definition.sample.toolName,
    sample: definition.sample.arguments,
    posture: 'enforce',
    expected: 'block',
  };
}

export type BaselineCheckOutcome = 'blocked' | 'allowed' | 'not_evaluated';

/**
 * Reads the rule-specific dry-run verdict. A disabled rule never appears in the
 * results and counts as allowed, not as a pass.
 */
export function baselineCheckOutcome(
  results: ReadonlyArray<{ pluginId: string; verdict: string }>,
  pluginId: string,
): BaselineCheckOutcome {
  const result = results.find((entry) => entry.pluginId === pluginId);
  if (!result) return 'allowed';
  if (result.verdict === 'not_evaluated') return 'not_evaluated';
  return result.verdict === 'block' ? 'blocked' : 'allowed';
}
