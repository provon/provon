import { describe, expect, it } from 'vitest';
import { validateRule, type RuleCapability } from '@provon/rules';
import { GUARDRAIL_CATALOG } from './catalog.js';
import { normalizeGuardrailConfig } from './config.js';
import {
  canonicalRulesToGuardrailPlugins,
  canonicalToGuardrailRule,
  familySettingsToGuardrailConfig,
  guardrailConfigToFamilySettings,
  guardrailRuleToCanonical,
} from './rule-projection.js';
import type { GuardrailConfig, GuardrailRule } from './types.js';

/** Test-local enforcement binding mirroring the composition-root registry. */
const enforcementCapability: RuleCapability = {
  bindingId: 'guard-enforcement',
  owner: 'enforcement',
  synchronous: true,
  triggers: ['tool_call_pre', 'model_request_pre', 'model_response_post'],
  actions: [
    { verb: 'enforce' },
    { verb: 'record', targets: ['telemetry', 'check_record'] },
    { verb: 'emit', targets: ['findings'] },
  ],
};

/**
 * One representative native configuration per catalog plugin. Action is chosen
 * from the descriptor's supported set and each config carries a rule-specific
 * tunable so param preservation is exercised.
 */
function configFor(rule: string, supportedActions: readonly string[]): Record<string, unknown> {
  const action = supportedActions.includes('block') ? 'block' : (supportedActions[0] ?? 'audit');
  const samples: Record<string, Record<string, unknown>> = {
    pii: { action, categories: ['email', 'ssn'], redactionMode: 'placeholder', unmask: true },
    secret_leak: { action, categories: ['jwt'], redactionMode: 'masking' },
    estimated_input_tokens: { action, limit: 12000 },
    same_tool_call: { action, maxRepeats: 2, windowMessages: 8 },
    repeated_tool_result: { action, maxRepeats: 4 },
    tool_error_loop: { action, maxRepeats: 5 },
    tool_call_denylist: { action, rulesJson: [{ tool: 'rm' }] },
    action_authorization: { action },
    message_history_size: { action, maxMessages: 50 },
    max_completion_tokens: { action: 'transform', limit: 2048 },
    word_list: { action: 'transform', words: ['acme'], maxEditDistance: 2 },
    system_prompt_leakage: { action, similarityThreshold: 80 },
    injection: { action, model: 'judge', onCheckerError: 'open', caching: false },
    semantic: { action: 'audit' },
    content_safety: { action, model: 'safety', onCheckerError: 'closed' },
    structured_output: { action },
    tool_arguments: { action },
  };
  return samples[rule] ?? { action };
}

describe('guardrail rule projection', () => {
  it('round-trips every catalog plugin configuration without loss', () => {
    const nativeRules: GuardrailRule[] = GUARDRAIL_CATALOG.map((descriptor, index) => ({
      id: descriptor.id,
      enabled: index % 3 !== 0,
      ...(index % 2 === 0 ? { priority: index * 10 } : {}),
      config: configFor(descriptor.rule, descriptor.actions),
    }));

    const canonical = nativeRules.map(guardrailRuleToCanonical);
    const restored = canonical.map(canonicalToGuardrailRule);

    expect(restored).toEqual(nativeRules);
    expect(canonical).toHaveLength(GUARDRAIL_CATALOG.length);
  });

  it('round-trips rules without an explicit config or priority', () => {
    const plugin: GuardrailRule = { id: 'provon.guard.semantic', enabled: true };
    const canonical = guardrailRuleToCanonical(plugin);
    expect(canonicalToGuardrailRule(canonical)).toEqual(plugin);
  });

  it('projects every canonical rule to a binding the enforcement capability accepts', () => {
    for (const descriptor of GUARDRAIL_CATALOG) {
      const rule = guardrailRuleToCanonical({
        id: descriptor.id,
        enabled: true,
        config: configFor(descriptor.rule, descriptor.actions),
      });
      const result = validateRule(rule, [enforcementCapability]);
      expect(result.valid, `${descriptor.rule}: ${result.errors.join('; ')}`).toBe(true);
    }
  });

  it('maps block/transform/audit to the neutral action vocabulary', () => {
    const block = guardrailRuleToCanonical({
      id: 'provon.guard.pii',
      enabled: true,
      config: { action: 'block' },
    });
    expect(block.actions.some((a) => a.verb === 'enforce' && a.decision === 'deny')).toBe(true);

    const transform = guardrailRuleToCanonical({
      id: 'provon.guard.word-list',
      enabled: true,
      config: { action: 'transform' },
    });
    expect(transform.actions.some((a) => a.verb === 'enforce' && a.decision === 'transform')).toBe(
      true,
    );

    const audit = guardrailRuleToCanonical({
      id: 'provon.guard.semantic',
      enabled: true,
      config: { action: 'audit' },
    });
    expect(audit.actions.some((a) => a.verb === 'enforce')).toBe(false);
    expect(audit.actions.some((a) => a.verb === 'record')).toBe(true);
  });

  it('round-trips the retained guardrail family settings without a global mode', () => {
    const config: GuardrailConfig = normalizeGuardrailConfig({
      parallelChecks: true,
      onEvaluationFailure: 'ask',
      evidenceCapture: {
        includeFailed: true,
        includeModelReviews: false,
      },
    });

    const settings = guardrailConfigToFamilySettings(config);
    expect(settings.globalMode).toBeUndefined();
    expect(settings.failurePolicy).toBe('ask');
    expect(settings.extensions?.['parallelChecks']).toBe(true);

    const restored = familySettingsToGuardrailConfig(settings);
    expect(restored).toEqual(config);
  });

  it('projects the finding destination onto the emit action and canonical field', () => {
    const finding = guardrailRuleToCanonical({
      id: 'provon.guard.pii',
      enabled: true,
      config: { action: 'block' },
      recordDestination: 'finding',
    });
    expect(finding.recordDestination).toBe('finding');
    expect(finding.actions.some((a) => a.verb === 'emit' && a.target === 'findings')).toBe(true);

    const trace = guardrailRuleToCanonical({
      id: 'provon.guard.pii',
      enabled: true,
      config: { action: 'block' },
    });
    expect(trace.recordDestination).toBe('trace');
    expect(trace.actions.some((a) => a.verb === 'emit')).toBe(false);

    // The native/plugin shape keeps the safe default implicit.
    expect(canonicalToGuardrailRule(finding).recordDestination).toBe('finding');
    expect(canonicalToGuardrailRule(trace).recordDestination).toBeUndefined();
  });

  it('ignores a legacy globalMode token when rebuilding guardrail config', () => {
    const restored = familySettingsToGuardrailConfig({ globalMode: 'audit' });
    expect(restored).toEqual({});
  });

  it('defaults an empty family document to an empty guardrail config', () => {
    expect(familySettingsToGuardrailConfig({})).toEqual(normalizeGuardrailConfig({}));
  });

  it('projects a canonical list back to the native plugin list', () => {
    const native: GuardrailRule[] = [
      { id: 'provon.guard.pii', enabled: true, config: { action: 'block' } },
      { id: 'provon.guard.injection', enabled: false, config: { action: 'audit' } },
    ];
    const canonical = native.map(guardrailRuleToCanonical);
    expect(canonicalRulesToGuardrailPlugins(canonical)).toEqual(native);
  });
});
