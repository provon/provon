import { describe, expect, it } from 'vitest';
import {
  expandGatewayModelPolicyRule,
  matchGatewayModelPolicyRule,
  normalizeGatewayModelPolicyRules,
} from './model-policy.js';

describe('normalizeGatewayModelPolicyRules', () => {
  it('normalizes model policy rules', () => {
    expect(
      normalizeGatewayModelPolicyRules([
        {
          id: 'GPT 4O',
          modelPattern: ' GPT-4O ',
          primary: { provider: 'OPENAI', targetId: 'target_openai' },
          fallbacks: [{ provider: 'OpenRouter', targetId: 'target_openrouter' }],
          substitutions: [{ provider: 'Anthropic', gatewayModelId: ' claude-3-5-sonnet-latest ' }],
        },
      ]),
    ).toEqual([
      {
        id: 'gpt_4o',
        modelPattern: 'gpt-4o',
        primary: { provider: 'openai', targetId: 'target_openai' },
        fallbacks: [{ provider: 'openrouter', targetId: 'target_openrouter' }],
        substitutions: [{ provider: 'anthropic', gatewayModelId: 'claude-3-5-sonnet-latest' }],
      },
    ]);
  });

  it('treats an absent policy block as empty', () => {
    expect(normalizeGatewayModelPolicyRules(undefined)).toEqual([]);
    expect(normalizeGatewayModelPolicyRules(null)).toEqual([]);
  });

  it('rejects a policy block that is not an array of rules', () => {
    expect(() => normalizeGatewayModelPolicyRules({ rules: [] })).toThrow(
      /model policies must be an array of rules/,
    );
    expect(() => normalizeGatewayModelPolicyRules([[]])).toThrow(/rule 1: must be an object/);
  });

  it('rejects a rule without a model pattern or a usable primary', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([{ modelPattern: '   ', primary: { provider: 'openai' } }]),
    ).toThrow(/rule 1: "modelPattern" is required/);
    expect(() => normalizeGatewayModelPolicyRules([{ modelPattern: 'gpt-4o' }])).toThrow(
      /rule 1: "primary" must be a target/,
    );
    expect(() =>
      normalizeGatewayModelPolicyRules([{ modelPattern: 'gpt-4o', primary: { provider: '  ' } }]),
    ).toThrow(/rule 1: primary requires a "provider"/);
  });

  it('rejects a fallback that is not a usable target', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        { modelPattern: 'gpt-4o', primary: { provider: 'openai' }, fallbacks: ['azure'] },
      ]),
    ).toThrow(/rule 1: fallback 1 must be a target/);
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          fallbacks: [{ targetId: 'az' }],
        },
      ]),
    ).toThrow(/rule 1: fallback 1 requires a "provider"/);
  });

  it('rejects duplicate rules instead of renaming or shadowing them', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        { modelPattern: 'gpt-4o', primary: { provider: 'openai' } },
        { modelPattern: 'GPT-4O', primary: { provider: 'azure' } },
      ]),
    ).toThrow(/rule 2: duplicate modelPattern "gpt-4o"/);
    expect(() =>
      normalizeGatewayModelPolicyRules([
        { id: 'shared', modelPattern: 'gpt-4o', primary: { provider: 'openai' } },
        { id: 'shared', modelPattern: 'claude-*', primary: { provider: 'anthropic' } },
      ]),
    ).toThrow(/rule 2: duplicate id "shared"/);
  });

  it('derives a rule id from the model pattern when none is provided', () => {
    expect(
      normalizeGatewayModelPolicyRules([
        { modelPattern: 'Claude 3.5*', primary: { provider: 'anthropic' } },
      ]),
    ).toEqual([
      {
        id: 'claude_3_5',
        modelPattern: 'claude 3.5*',
        primary: { provider: 'anthropic' },
      },
    ]);
  });

  it('keeps a primary gateway model id', () => {
    expect(
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'support-model',
          primary: { provider: 'deepseek', gatewayModelId: 'gpt-5-mini' },
        },
      ]),
    ).toEqual([
      {
        id: 'support-model',
        modelPattern: 'support-model',
        primary: { provider: 'deepseek', gatewayModelId: 'gpt-5-mini' },
      },
    ]);
  });

  it('rejects retired policy fields instead of dropping them', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          sameModelRecovery: { enabled: true, targets: [{ provider: 'openrouter' }] },
        },
      ]),
    ).toThrow(/"sameModelRecovery" is not supported; use "fallbacks"/);

    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          modelSubstitution: { enabled: true, targets: [] },
        },
      ]),
    ).toThrow(/"modelSubstitution" is not supported; use "substitutions"/);
  });

  it('rejects the retired model field on rules, primaries and substitutions', () => {
    expect(() => normalizeGatewayModelPolicyRules([{ model: 'gpt-4o' }])).toThrow(
      /"model" is not supported; use "modelPattern"/,
    );
    expect(() =>
      normalizeGatewayModelPolicyRules([
        { modelPattern: 'gpt-4o', primary: { provider: 'openai', model: 'gpt-4o' } },
      ]),
    ).toThrow(/primary "model" is not supported; use "gatewayModelId"/);
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          substitutions: [{ provider: 'anthropic', model: 'claude-sonnet' }],
        },
      ]),
    ).toThrow(/substitution 1 "model" is not supported; use "gatewayModelId"/);
  });

  it('rejects a fallback that names a model', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          fallbacks: [{ provider: 'azure', targetId: 'az', gatewayModelId: 'gpt-4o' }],
        },
      ]),
    ).toThrow(/fallback 1 "gatewayModelId" is not supported; use "substitutions"/);

    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          fallbacks: [{ provider: 'azure', model: 'gpt-4o' }],
        },
      ]),
    ).toThrow(/fallback 1 "model" is not supported; use "substitutions"/);
  });

  it('rejects block shapes that are not target arrays', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          fallbacks: { enabled: true, targets: [{ provider: 'azure' }] },
        },
      ]),
    ).toThrow(/"fallbacks" must be an array/);

    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          substitutions: { enabled: true, targets: [] },
        },
      ]),
    ).toThrow(/"substitutions" must be an array/);
  });

  it('rejects a substitution without a gateway model id', () => {
    expect(() =>
      normalizeGatewayModelPolicyRules([
        {
          modelPattern: 'gpt-4o',
          primary: { provider: 'openai' },
          substitutions: [{ provider: 'anthropic' }],
        },
      ]),
    ).toThrow(/substitution 1 requires "gatewayModelId"/);
  });
});

describe('matchGatewayModelPolicyRule', () => {
  const rules = normalizeGatewayModelPolicyRules([
    { modelPattern: 'gpt-4o', primary: { provider: 'openai' } },
    { modelPattern: 'claude-*', primary: { provider: 'anthropic' } },
    { modelPattern: '*', primary: { provider: 'openrouter' } },
  ]);

  it('matches plain model names case-insensitively', () => {
    expect(matchGatewayModelPolicyRule(rules, 'GPT-4O')?.id).toBe('gpt-4o');
  });

  it('matches wildcard patterns', () => {
    expect(matchGatewayModelPolicyRule(rules, 'claude-3-5-sonnet-latest')?.modelPattern).toBe(
      'claude-*',
    );
    expect(matchGatewayModelPolicyRule(rules, 'some-other-model')?.modelPattern).toBe('*');
  });

  it('returns null for an empty model or a missing rule set', () => {
    expect(matchGatewayModelPolicyRule(rules, '   ')).toBeNull();
    expect(matchGatewayModelPolicyRule(rules, null)).toBeNull();
    expect(matchGatewayModelPolicyRule(null, 'gpt-4o')).toBeNull();
  });
});

describe('expandGatewayModelPolicyRule', () => {
  const [plain] = normalizeGatewayModelPolicyRules([
    {
      modelPattern: 'gpt-4o',
      primary: { provider: 'openai', targetId: 'target_openai' },
      fallbacks: [
        { provider: 'openrouter', targetId: 'target_openrouter' },
        { provider: 'openrouter', targetId: 'target_openrouter' },
      ],
      substitutions: [{ provider: 'anthropic', gatewayModelId: 'claude-3-5-sonnet-latest' }],
    },
  ]);

  it('expands the primary target, same-model fallbacks, and model substitutions in order', () => {
    expect(expandGatewayModelPolicyRule(plain!)).toEqual([
      { provider: 'openai', targetId: 'target_openai' },
      { provider: 'openrouter', targetId: 'target_openrouter' },
      { provider: 'anthropic', gatewayModelId: 'claude-3-5-sonnet-latest' },
    ]);
  });

  it('carries a primary gateway model id to the primary and its fallbacks', () => {
    const [rule] = normalizeGatewayModelPolicyRules([
      {
        modelPattern: 'support-model',
        primary: { provider: 'deepseek', gatewayModelId: 'gpt-5-mini' },
        fallbacks: [{ provider: 'cf-aig', targetId: 'cf' }],
      },
    ]);

    expect(expandGatewayModelPolicyRule(rule!, 'support-model')).toEqual([
      { provider: 'deepseek', gatewayModelId: 'gpt-5-mini' },
      { provider: 'cf-aig', targetId: 'cf', gatewayModelId: 'gpt-5-mini' },
    ]);
  });

  it('drops a target that repeats the primary target and model', () => {
    const [rule] = normalizeGatewayModelPolicyRules([
      {
        modelPattern: 'gpt-4o',
        primary: { provider: 'openai', targetId: 'a' },
        fallbacks: [{ provider: 'OPENAI', targetId: 'a' }],
      },
    ]);

    expect(expandGatewayModelPolicyRule(rule!)).toEqual([{ provider: 'openai', targetId: 'a' }]);
  });

  it('keeps substitutions of a different model on the same target', () => {
    const [rule] = normalizeGatewayModelPolicyRules([
      {
        modelPattern: 'support-model',
        primary: { provider: 'openai', targetId: 'a', gatewayModelId: 'gpt-5-mini' },
        substitutions: [
          { provider: 'openai', targetId: 'a', gatewayModelId: 'gpt-5' },
          { provider: 'openai', targetId: 'a', gatewayModelId: 'gpt-5' },
        ],
      },
    ]);

    expect(expandGatewayModelPolicyRule(rule!, 'support-model')).toEqual([
      { provider: 'openai', targetId: 'a', gatewayModelId: 'gpt-5-mini' },
      { provider: 'openai', targetId: 'a', gatewayModelId: 'gpt-5' },
    ]);
  });
});
