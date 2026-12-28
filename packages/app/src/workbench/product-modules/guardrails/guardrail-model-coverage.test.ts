import { describe, expect, it } from 'vitest';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import type { GuardrailRuleId } from './guardrail-rules';
import type { RuleState } from './guardrail-rule-state';
import { createSemanticPolicyDraft } from './semantic-guardrail-params';
import {
  computeGuardrailModelCoverage,
  MODEL_BACKED_RULE_IDS,
  selectGuardrailModelStack,
} from './guardrail-model-coverage';

function modelOption(overrides: Partial<GatewayModelOption> = {}): GatewayModelOption {
  const value = overrides.value ?? 'openai/gpt-5.1-mini';
  return {
    value,
    provider: overrides.provider ?? 'openai',
    providerLabel: overrides.providerLabel ?? 'OpenAI',
    model: overrides.model ?? value.split('/').pop() ?? value,
    modelLabel: overrides.modelLabel ?? 'GPT-5.1 mini',
    iconHref: '/icons/openai.svg',
    available: true,
    status: 'ready',
    ...overrides,
  };
}

function autoOption(overrides: Partial<GatewayModelOption> = {}): GatewayModelOption {
  return modelOption({
    value: 'auto',
    provider: '',
    providerLabel: 'Auto Router',
    model: 'auto',
    modelLabel: 'Auto',
    iconHref: '/icons/provon.svg',
    source: 'auto-router',
    ...overrides,
  });
}

function ruleStates(
  overrides: Partial<Record<GuardrailRuleId, Partial<RuleState>>> = {},
): Record<GuardrailRuleId, RuleState> {
  const states = {} as Record<GuardrailRuleId, RuleState>;
  for (const rule of [
    'structured_output',
    'action_authorization',
    'tool_arguments',
    'pii',
    'secret_leak',
    'word_list',
    'system_prompt_leakage',
    'injection',
    'semantic',
    'content_safety',
    'estimated_input_tokens',
    'same_tool_call',
    'tool_call_denylist',
    'repeated_tool_result',
    'tool_error_loop',
    'message_history_size',
    'max_completion_tokens',
  ] as GuardrailRuleId[]) {
    states[rule] = {
      enabled: false,
      action: 'audit',
      params: {},
    };
  }
  for (const [rule, patch] of Object.entries(overrides) as [
    GuardrailRuleId,
    Partial<RuleState>,
  ][]) {
    states[rule] = { ...states[rule], ...patch };
  }
  return states;
}

function coverage(overrides: Parameters<typeof computeGuardrailModelCoverage>[0] = {}) {
  return computeGuardrailModelCoverage({
    options: [],
    manifestsLoaded: true,
    ruleStates: ruleStates(),
    semanticPolicies: [],
    ...overrides,
  });
}

describe('MODEL_BACKED_RULE_IDS', () => {
  it('lists exactly the four model-calling rules', () => {
    expect([...MODEL_BACKED_RULE_IDS].sort()).toEqual(
      ['action_authorization', 'content_safety', 'injection', 'semantic'].sort(),
    );
  });
});

describe('computeGuardrailModelCoverage · supply count', () => {
  it('counts ready concrete models and excludes the Auto Router entry', () => {
    const result = coverage({
      options: [
        modelOption(),
        modelOption({
          value: 'bytedance/seed-1.6',
          provider: 'bytedance',
          modelLabel: 'Doubao Seed 1.6',
        }),
        autoOption(),
        modelOption({ value: 'anthropic/haiku', available: false, status: 'needs-setup' }),
      ],
    });
    expect(result.readyModelCount).toBe(2);
    expect(result.autoRouterReady).toBe(true);
  });

  it('reports auto router not ready when its option is unavailable', () => {
    const result = coverage({
      options: [autoOption({ available: false, status: 'needs-setup' })],
    });
    expect(result.readyModelCount).toBe(0);
    expect(result.autoRouterReady).toBe(false);
  });
});

describe('computeGuardrailModelCoverage · demand states', () => {
  it('is no-demand when no model-backed rule is enabled, even with models', () => {
    const result = coverage({ options: [modelOption(), autoOption()] });
    expect(result.status).toBe('no-demand');
    expect(result.demandRuleCount).toBe(0);
    expect(result.gapRuleIds).toEqual([]);
  });

  it('is covered when injection routes through a ready Auto Router', () => {
    const result = coverage({
      options: [autoOption()],
      ruleStates: ruleStates({ injection: { enabled: true, action: 'block', params: {} } }),
    });
    expect(result.status).toBe('covered');
    expect(result.demandRuleCount).toBe(1);
    expect(result.byRule.injection.chipLabel).toBe('Auto');
    expect(result.byRule.injection.chipTone).toBe('neutral');
    expect(result.byRule.injection.refs[0]?.value).toBe('auto');
    expect(result.byRule.injection.refs[0]?.usesAuto).toBe(true);
  });

  it('is covered with an explicit ready model and shows its label', () => {
    const result = coverage({
      options: [
        modelOption(),
        modelOption({
          value: 'anthropic/haiku',
          provider: 'anthropic',
          modelLabel: 'Claude Haiku',
        }),
      ],
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block', params: { model: 'anthropic/haiku' } },
      }),
    });
    expect(result.status).toBe('covered');
    expect(result.byRule.injection.chipLabel).toBe('Claude Haiku');
    expect(result.byRule.injection.chipTone).toBe('ok');
    expect(result.byRule.injection.refs[0]?.usesAuto).toBe(false);
  });

  it('resolves action_authorization through Auto Router', () => {
    const result = coverage({
      options: [autoOption()],
      ruleStates: ruleStates({ action_authorization: { enabled: true, action: 'block' } }),
    });
    expect(result.status).toBe('covered');
    expect(result.byRule.action_authorization.chipLabel).toBe('Auto');
    expect(result.byRule.action_authorization.refs[0]?.value).toBe('auto');
    expect(result.byRule.action_authorization.detail).toBe('Uses Auto Router.');
  });

  it('flags an unavailable Auto Router as a gap for an enabled rule', () => {
    const result = coverage({
      options: [autoOption({ available: false, status: 'needs-setup' })],
      ruleStates: ruleStates({ content_safety: { enabled: true, action: 'block' } }),
    });
    expect(result.status).toBe('gap');
    expect(result.gapRuleIds).toEqual(['content_safety']);
    expect(result.byRule.content_safety.chipTone).toBe('warn');
    expect(result.byRule.content_safety.chipLabel).toBe('Needs model');
    expect(result.byRule.content_safety.gaps[0]?.problem).toBe('unavailable');
    expect(result.byRule.content_safety.detail).toContain('Auto Router');
  });

  it('treats an Auto reference as unknown rather than a gap while manifests failed to load', () => {
    const result = coverage({
      manifestsLoaded: false,
      options: [],
      ruleStates: ruleStates({ injection: { enabled: true, action: 'block' } }),
    });
    expect(result.status).toBe('unknown');
    expect(result.gapRuleIds).toEqual([]);
    expect(result.byRule.injection.gaps).toEqual([]);
    expect(result.byRule.injection.refs[0]?.problem).toBe('unknown');
    expect(result.byRule.injection.chipTone).toBe('neutral');
  });

  it('flags an enabled rule referencing an unavailable model', () => {
    const result = coverage({
      options: [modelOption({ value: 'openai/gpt-4o', available: false, status: 'needs-setup' })],
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block', params: { model: 'openai/gpt-4o' } },
      }),
    });
    expect(result.status).toBe('gap');
    expect(result.byRule.injection.gaps[0]?.problem).toBe('unavailable');
  });

  it('treats a value absent from a fully loaded manifest as unresolved gap', () => {
    const result = coverage({
      manifestsLoaded: true,
      options: [modelOption()],
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block', params: { model: 'acme/custom-9' } },
      }),
    });
    expect(result.status).toBe('gap');
    expect(result.byRule.injection.gaps[0]?.problem).toBe('unresolved');
  });

  it('does not hard-warn on an unresolved value while manifests are partial', () => {
    const result = coverage({
      manifestsLoaded: false,
      options: [modelOption()],
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block', params: { model: 'acme/custom-9' } },
      }),
    });
    expect(result.status).toBe('unknown');
    expect(result.gapRuleIds).toEqual([]);
    expect(result.byRule.injection.chipTone).toBe('neutral');
  });

  it('does not treat a disabled rule gap as an active gap', () => {
    const result = coverage({
      options: [autoOption({ available: false, status: 'needs-setup' })],
      ruleStates: ruleStates({ content_safety: { enabled: false, action: 'block' } }),
    });
    expect(result.status).toBe('no-demand');
    expect(result.gapRuleIds).toEqual([]);
    expect(result.byRule.content_safety.active).toBe(false);
    expect(result.byRule.content_safety.chipTone).toBe('neutral');
  });
});

describe('computeGuardrailModelCoverage · semantic policies', () => {
  const policies = (models: Array<{ id: string; model: string; policy?: string }>) =>
    models.map((entry) =>
      createSemanticPolicyDraft({
        id: entry.id,
        model: entry.model,
        policy: entry.policy ?? `policy ${entry.id} text`,
      }),
    );

  it('counts the semantic rule once when it has complete policies', () => {
    const result = coverage({
      options: [modelOption()],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: policies([{ id: 'p1', model: 'openai/gpt-5.1-mini' }]),
    });
    expect(result.demandRuleCount).toBe(1);
    expect(result.status).toBe('covered');
  });

  it('shows a single model label when all policies share one explicit model', () => {
    const result = coverage({
      options: [
        modelOption(),
        modelOption({ value: 'anthropic/haiku', modelLabel: 'Claude Haiku' }),
      ],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: policies([
        { id: 'p1', model: 'anthropic/haiku' },
        { id: 'p2', model: 'anthropic/haiku' },
      ]),
    });
    expect(result.byRule.semantic.chipLabel).toBe('Claude Haiku');
  });

  it('shows the distinct model count across policies', () => {
    const result = coverage({
      options: [
        modelOption(),
        modelOption({ value: 'anthropic/haiku', modelLabel: 'Claude Haiku' }),
        modelOption({ value: 'bytedance/seed', provider: 'bytedance', modelLabel: 'Doubao' }),
      ],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: policies([
        { id: 'p1', model: 'openai/gpt-5.1-mini' },
        { id: 'p2', model: 'anthropic/haiku' },
        { id: 'p3', model: 'bytedance/seed' },
      ]),
    });
    expect(result.byRule.semantic.chipLabel).toBe('3 models');
    expect(result.byRule.semantic.chipTone).toBe('ok');
  });

  it('routes a policy without its own model through Auto Router', () => {
    const ready = coverage({
      options: [autoOption()],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: policies([
        { id: 'p1', model: '' },
        { id: 'p2', model: 'auto' },
      ]),
    });
    expect(ready.status).toBe('covered');
    expect(ready.byRule.semantic.chipLabel).toBe('Auto');
    expect(ready.byRule.semantic.refs.every((ref) => ref.usesAuto)).toBe(true);

    const unavailable = coverage({
      options: [autoOption({ available: false, status: 'needs-setup' })],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: policies([{ id: 'p1', model: '' }]),
    });
    expect(unavailable.status).toBe('gap');
    expect(unavailable.byRule.semantic.chipLabel).toBe('Needs model');
  });

  it('ignores incomplete policies (no id/policy text)', () => {
    const result = coverage({
      options: [],
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: [createSemanticPolicyDraft({ id: '', policy: '', model: '' })],
    });
    expect(result.byRule.semantic.refs).toEqual([]);
    expect(result.byRule.semantic.chipLabel).toBeNull();
    // The row's separate "Needs setup" state covers an empty policy set.
    expect(result.demandRuleCount).toBe(0);
    expect(result.status).toBe('no-demand');
  });
});

describe('selectGuardrailModelStack', () => {
  const options = [
    autoOption(),
    modelOption(),
    modelOption({
      value: 'anthropic/haiku',
      provider: 'anthropic',
      modelLabel: 'Claude Haiku',
      iconHref: '/icons/anthropic.svg',
    }),
    modelOption({
      value: 'bytedance/seed',
      provider: 'bytedance',
      modelLabel: 'Doubao',
      iconHref: '/icons/doubao.svg',
    }),
  ];

  it('returns nothing when no model-backed rule is active', () => {
    const result = coverage({ options });
    expect(selectGuardrailModelStack(result, options)).toEqual([]);
  });

  it('de-duplicates the shared Auto Router route across active rules and resolves its icon', () => {
    const result = coverage({
      options,
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block' },
        action_authorization: { enabled: true, action: 'block' },
      }),
    });
    const stack = selectGuardrailModelStack(result, options);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual({
      value: 'auto',
      label: 'Auto',
      iconHref: '/icons/provon.svg',
      ready: true,
    });
  });

  it('includes distinct explicit models from semantic policies in order', () => {
    const result = coverage({
      options,
      ruleStates: ruleStates({ semantic: { enabled: true, action: 'audit' } }),
      semanticPolicies: [
        createSemanticPolicyDraft({
          id: 'p1',
          model: 'anthropic/haiku',
          policy: 'policy one text',
        }),
        createSemanticPolicyDraft({ id: 'p2', model: 'bytedance/seed', policy: 'policy two text' }),
        createSemanticPolicyDraft({
          id: 'p3',
          model: 'anthropic/haiku',
          policy: 'policy three text',
        }),
      ],
    });
    const stack = selectGuardrailModelStack(result, options);
    expect(stack.map((entry) => entry.value)).toEqual(['anthropic/haiku', 'bytedance/seed']);
    expect(stack[0]?.iconHref).toBe('/icons/anthropic.svg');
    expect(stack[1]?.iconHref).toBe('/icons/doubao.svg');
  });

  it('excludes refs from disabled rules', () => {
    const result = coverage({
      options,
      ruleStates: ruleStates({
        injection: { enabled: false, action: 'block', params: { model: 'anthropic/haiku' } },
      }),
    });
    expect(selectGuardrailModelStack(result, options)).toEqual([]);
  });

  it('retains unresolved refs with an empty icon so the UI can fall back', () => {
    const result = coverage({
      manifestsLoaded: false,
      options,
      ruleStates: ruleStates({
        injection: { enabled: true, action: 'block', params: { model: 'acme/custom-9' } },
      }),
    });
    const stack = selectGuardrailModelStack(result, options);
    expect(stack).toHaveLength(1);
    expect(stack[0]?.value).toBe('acme/custom-9');
    expect(stack[0]?.iconHref).toBe('');
    expect(stack[0]?.ready).toBe(false);
  });
});
