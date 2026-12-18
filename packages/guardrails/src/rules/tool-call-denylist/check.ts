import { stableJson, hashText } from '../../json.js';
import { extractToolExchange, windowToolCalls } from '../../tool-exchange.js';
import { integerParam, configuredGuardrailAction } from '../../rule-params.js';
import type { GuardrailMatch, GuardrailLocation } from '../../types.js';
import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { guardrailDecisionFromMatch } from '../../decision.js';
import { segmentBufferLimits } from '../../output-buffering.js';
import {
  parseToolCallDenylistRules,
  type ToolCallDenylistOperator,
  type ToolCallDenylistRule,
} from './config.js';
import { toolCallDenylistRuleMatches, getPath } from './conditions.js';
import { wildcardMatch } from '../../wildcard-match.js';

const RAW_ARGUMENT_TEXT_OPERATORS: ReadonlySet<ToolCallDenylistOperator> = new Set([
  'contains',
  'starts_with',
  'ends_with',
  'eq',
  'neq',
  'shell_dangerous',
]);

/**
 * Arguments that never decoded to a JSON object cannot answer an argument path.
 * Text operators still match against the raw payload so an undecodable call
 * cannot slip past an argument condition; structural operators stay unresolved.
 */
function ruleArgumentValue(rule: ToolCallDenylistRule, args: unknown): unknown {
  if (rule.argumentPath === null) return args;
  if (args !== null && typeof args !== 'object' && RAW_ARGUMENT_TEXT_OPERATORS.has(rule.operator))
    return args;
  return getPath(args, rule.argumentPath);
}

export async function matchDeniedToolCall(
  name: string,
  args: unknown,
  rules: readonly ToolCallDenylistRule[],
  location?: GuardrailLocation,
): Promise<GuardrailMatch | null> {
  for (const rule of rules) {
    if (!wildcardMatch(rule.toolPattern, name)) continue;
    const actual = ruleArgumentValue(rule, args);
    if (
      !(rule.argumentPath === null && rule.operator === 'exists') &&
      !toolCallDenylistRuleMatches(rule, actual)
    )
      continue;
    return {
      metric: 'tool_call_denylist_match',
      value: 1,
      limit: 0,
      category: rule.category,
      location,
      evidence: {
        'gen_ai.tool.name': name,
        'provon.guard.tool_call_denylist.rule_id': rule.id,
        'provon.guard.tool_call_denylist.operator': rule.operator,
        ...(rule.argumentPath
          ? { 'provon.guard.tool_call_denylist.field': rule.argumentPath }
          : {}),
        ...(rule.reason ? { 'provon.guard.reason': rule.reason } : {}),
        'provon.guard.arg_hash': await hashText(stableJson(args)),
      },
    };
  }
  return null;
}

export async function matchToolCallDenylist(
  body: Record<string, unknown>,
  params: Record<string, unknown> | undefined,
): Promise<GuardrailMatch | null> {
  const rules = parseToolCallDenylistRules(params);
  for (const call of windowToolCalls(
    extractToolExchange(body),
    integerParam(params, 'windowMessages', 12),
  )) {
    const match = await matchDeniedToolCall(call.name, call.argumentsValue, rules);
    if (match) return match;
  }
  return null;
}

export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  const rules = parseToolCallDenylistRules(input.rule.config);
  const action = configuredGuardrailAction(input.rule.config);
  const audit = input.posture === 'audit' || action === 'audit';
  return [
    {
      rule: input.rule,
      pluginId: input.rule.id,
      execution: 'immediate',
      audit,
      transforms: false,
      ...segmentBufferLimits([input.rule]),
      requiresCompleteOutput: true,
      requiresBufferedOutput: input.direction === 'output' && !audit && rules.length > 0,
      async check(sample) {
        const decisions = [];
        if (sample.direction === 'input') {
          if (!sample.body) return { status: 'not_evaluated', reason: 'missing_body' };
          const found = await matchToolCallDenylist(sample.body, input.rule.config);
          if (found)
            decisions.push(
              guardrailDecisionFromMatch({
                posture: input.posture,
                pluginId: input.rule.id,
                direction: 'input',
                effectiveAction: action,
                match: found,
              }),
            );
        } else {
          if (!sample.content) return { status: 'not_evaluated', reason: 'missing_text' };
          for (const call of sample.content.filter((item) => item.kind === 'tool_arguments')) {
            let args: unknown;
            try {
              args = JSON.parse(call.text);
            } catch {
              args = call.text;
            }
            const found = await matchDeniedToolCall(
              call.toolName ?? '',
              args,
              rules,
              call.location,
            );
            if (found)
              decisions.push(
                guardrailDecisionFromMatch({
                  posture: input.posture,
                  pluginId: input.rule.id,
                  direction: 'output',
                  effectiveAction: action,
                  match: found,
                }),
              );
          }
        }
        return { status: 'checked', decisions };
      },
    },
  ];
}
