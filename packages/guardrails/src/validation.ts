import { normalizeSemanticGuardrailPolicies } from './rules/semantic/policy.js';
import {
  GUARDRAIL_PLUGIN_IDS,
  guardrailDescriptor,
  assertGuardrailPluginAction,
  type GuardrailRuleId,
} from './catalog.js';
import {
  assertSensitiveCategories,
  assertSensitiveStreamMode,
  assertSensitiveUnmask,
} from './sensitive/config.js';
import { assertRedactionMode } from './sensitive/redaction-mode.js';
import { assertWordListParams } from './rules/word-list/config.js';
import { assertSystemPromptLeakParams } from './rules/system-prompt-leak/config.js';
import { assertContentSafetyParams } from './rules/content-safety/settings.js';
import { assertInjectionParams } from './rules/injection/settings.js';
import { parseToolCallDenylistRules } from './rules/tool-call-denylist/config.js';

export function assertGuardrailRule(
  rule: string,
  action: unknown,
  params: Record<string, unknown>,
): void {
  const pluginId = GUARDRAIL_PLUGIN_IDS[rule as GuardrailRuleId];
  if (pluginId) assertGuardrailPluginAction(pluginId, { action, ...params });
  if ((rule === 'structured_output' || rule === 'tool_arguments') && params.schema !== undefined)
    throw new Error(`${rule} uses request-declared schemas only`);
  if (rule === 'semantic') normalizeSemanticGuardrailPolicies({ mode: 'enforce', config: params });
  if (rule === 'tool_call_denylist') parseToolCallDenylistRules(params);
  if (rule === 'injection') assertInjectionParams(action, params);
  if (rule === 'word_list') {
    assertWordListParams(params);
  }
  if (rule === 'system_prompt_leakage') {
    if (action !== 'audit' && action !== 'block') {
      throw new Error(
        `system-prompt-leakage guardrail action must be 'audit' or 'block', got ${JSON.stringify(action)}`,
      );
    }
    assertSystemPromptLeakParams(params);
  }
  if (rule === 'content_safety') {
    if (action !== 'audit' && action !== 'block') {
      throw new Error(
        `content-safety guardrail action must be 'audit' or 'block', got ${JSON.stringify(action)}`,
      );
    }
    assertContentSafetyParams(params);
  }
  if ((rule === 'pii' || rule === 'secret_leak') && params.includeToolResults !== undefined) {
    if (typeof params.includeToolResults !== 'boolean') {
      throw new Error(`${rule} guardrail includeToolResults must be a boolean`);
    }
  }
}

/**
 * Maps the management rule name onto the detector kind and rejects unknown
 * category names at write time so a typo cannot silently disable a guardrail.
 */
export function assertRuleCategories(rule: string, params: Record<string, unknown>): void {
  if (rule === 'pii') {
    assertSensitiveCategories('pii', params);
  } else if (rule === 'secret_leak') {
    assertSensitiveCategories('secret', params);
  }
  assertSensitiveStreamMode(params);
  assertSensitiveUnmask(params);
  assertRedactionMode(params);
}

export function assertGuardrailConfig(
  pluginId: string,
  config: Record<string, unknown> | undefined,
): void {
  const descriptor = guardrailDescriptor(pluginId);
  if (!descriptor) return;
  const params = config ?? {};
  assertGuardrailRule(descriptor.rule, params.action ?? 'audit', params);
  assertRuleCategories(descriptor.rule, params);
}
