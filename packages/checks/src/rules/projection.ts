import type { Rule } from '@provon/rules';
import {
  checkRuleDefinition,
  isCheckRuleKey,
  normalizeCheckRuleConfiguration,
  type CheckRule,
  type CheckRuleConfiguration,
  type CheckRuleKey,
  type CheckRuleStatus,
} from './definitions.js';

/**
 * Lossless projection between a neutral check {@link Rule} and the
 * checks-native {@link CheckRuleConfiguration}.
 *
 * Check rules are delivered to the user's agent as session context or a skill,
 * so the canonical trigger is `agent_context` and the evaluator kind is
 * `agent`. The concrete check configuration rides the evaluator params.
 */

export const CHECKS_OWNER = 'checks';
export const CHECKS_BINDING_ID = 'agent-checks';
const TELEMETRY_TARGET = 'telemetry';

export interface CheckRuleProjection {
  id: string;
  key: CheckRuleKey;
  status: CheckRuleStatus;
  configuration: CheckRuleConfiguration;
}

export function checkRuleToCanonical(input: CheckRuleProjection): Rule {
  const configuration = input.configuration;
  return {
    id: input.id,
    key: input.key,
    enabled: input.status === 'enabled',
    trigger: 'agent_context',
    evaluators: [
      {
        kind: 'agent',
        params: { ruleKey: input.key, configuration },
      },
    ],
    adjudication: {
      failPolicy: 'closed',
      review: 'none',
    },
    actions: [{ verb: 'record', target: TELEMETRY_TARGET }],
  };
}

function configurationFromRule(rule: Rule, key: CheckRuleKey): CheckRuleConfiguration {
  const evaluator = rule.evaluators[0];
  const raw = evaluator?.params?.['configuration'];
  return normalizeCheckRuleConfiguration(key, raw);
}

export function canonicalToCheckConfiguration(
  rule: Rule,
  key: CheckRuleKey,
): CheckRuleConfiguration {
  return configurationFromRule(rule, key);
}

export function canonicalToCheckStatus(rule: Rule): CheckRuleStatus {
  return rule.enabled ? 'enabled' : 'disabled';
}

/**
 * Joins a canonical rule with its built-in definition metadata to reconstruct
 * the full checks-native rule the runtime and UI consume.
 */
export function canonicalToCheckRule(rule: Rule): CheckRule {
  const key = rule.key;
  if (!key || !isCheckRuleKey(key)) {
    throw new Error(`Canonical check rule has an unknown key: ${String(key)}`);
  }
  const definition = checkRuleDefinition(key);
  return {
    id: rule.id,
    key,
    name: definition.name,
    description: definition.description,
    status: canonicalToCheckStatus(rule),
    configuration: configurationFromRule(rule, key),
  };
}
