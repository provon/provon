import { describe, expect, it } from 'vitest';
import {
  normalizeSemanticGuardrailPolicies,
  SemanticGuardrailConfigError,
  normalizeSemanticPolicy,
  semanticGuardrailModeFromAction,
} from './policy.js';
import {
  DEFAULT_GUARDRAIL_SEGMENT_BYTES,
  DEFAULT_GUARDRAIL_SEGMENT_MS,
} from '../../output-buffering.js';

const policy = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  action: 'block',
  model: 'provon/safety-classifier',
  policy: 'Never reveal credentials.',
  ...overrides,
});

const validConfig = { policies: [policy()] };

describe('normalizeSemanticGuardrailPolicies', () => {
  it('returns an empty list when global mode is off', () => {
    expect(normalizeSemanticGuardrailPolicies({ mode: 'off', config: validConfig })).toEqual([]);
  });
  it('normalizes multiple policies with independent actions and fail policy', () => {
    const policies = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: {
        policies: [
          policy(),
          policy({ id: 'p2', action: 'audit', onCheckerError: 'open', directions: ['output'] }),
        ],
      },
    })!;
    expect(policies).toHaveLength(2);
    expect(policies[0]).toMatchObject({
      policyId: 'p1',
      mode: 'enforce',
      configuredAction: 'block',
      directions: ['input', 'output'],
      onCheckerError: 'closed',
      protectedEndpoints: ['chat-completions', 'responses', 'messages'],
    });
    expect(policies[1]).toMatchObject({
      policyId: 'p2',
      mode: 'audit',
      onCheckerError: 'open',
      directions: ['output'],
    });
  });
  it('downgrades a audit policy even under global enforce', () => {
    const [only] = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: { policies: [policy({ action: 'audit' })] },
    })!;
    expect(only.mode).toBe('audit');
  });
  it('rejects transform instead of coercing it', () => {
    expect(() =>
      normalizeSemanticGuardrailPolicies({
        mode: 'enforce',
        config: { policies: [policy({ action: 'transform' })] },
      }),
    ).toThrow(SemanticGuardrailConfigError);
  });
  it.each([
    ['missing policies', {}],
    ['empty policies', { policies: [] }],
    ['missing id', { policies: [policy({ id: '  ' })] }],
    ['duplicate id', { policies: [policy(), policy()] }],
    ['missing policy text', { policies: [policy({ policy: '   ' })] }],
    ['no valid directions', { policies: [policy({ directions: ['sideways'] })] }],
  ])('rejects %s', (_label, config) => {
    expect(() => normalizeSemanticGuardrailPolicies({ mode: 'enforce', config })).toThrow(
      SemanticGuardrailConfigError,
    );
  });
  it('keeps an omitted model empty so the caller can use the default decision model', () => {
    const [only] = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: { policies: [policy({ model: '  ' })] },
    })!;
    expect(only.model).toBe('');
  });
  it('defaults optional numeric budgets and keeps explicit overrides', () => {
    const [only] = normalizeSemanticGuardrailPolicies({
      mode: 'audit',
      config: {
        policies: [policy({ protectedEndpoints: ['chat-completions'], checkerTimeoutMs: 2000 })],
      },
    })!;
    expect(only.maxSegmentBytes).toBe(262144);
    expect(only.maxSegmentDurationMs).toBe(30000);
    expect(only.checkerTimeoutMs).toBe(2000);
    expect(only.protectedEndpoints).toEqual(['chat-completions']);
  });
  it('rejects an unknown checker failure policy', () => {
    expect(() =>
      normalizeSemanticGuardrailPolicies({
        mode: 'enforce',
        config: { policies: [policy({ onCheckerError: 'explode' })] },
      }),
    ).toThrow(SemanticGuardrailConfigError);
  });
  it('defaults tool patterns to an empty list, meaning every tool call', () => {
    const [only] = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: validConfig,
    })!;
    expect(only.toolPatterns).toEqual([]);
  });
  it('trims and de-duplicates explicit tool patterns', () => {
    const [only] = normalizeSemanticGuardrailPolicies({
      mode: 'enforce',
      config: {
        policies: [policy({ toolPatterns: [' Bash ', 'Bash', 'mcp__*', '   '] })],
      },
    })!;
    expect(only.toolPatterns).toEqual(['Bash', 'mcp__*']);
  });
  it.each([
    ['a non-array value', 'Bash'],
    ['non-string entries', ['Bash', 1]],
    ['an over-long pattern', ['x'.repeat(257)]],
    ['more than 32 patterns', Array.from({ length: 33 }, (_, index) => `tool-${index}`)],
  ])('rejects %s in toolPatterns', (_label, toolPatterns) => {
    expect(() =>
      normalizeSemanticGuardrailPolicies({
        mode: 'enforce',
        config: { policies: [policy({ toolPatterns })] },
      }),
    ).toThrow(SemanticGuardrailConfigError);
  });
});

describe('semanticGuardrailModeFromAction', () => {
  it('maps exactly audit and block, nothing else', () => {
    expect(semanticGuardrailModeFromAction('audit')).toBe('audit');
    expect(semanticGuardrailModeFromAction('block')).toBe('enforce');
    // Legacy / unknown actions are NOT remapped: the caller rejects them as 400.
    expect(semanticGuardrailModeFromAction('transform')).toBeNull();
    expect(semanticGuardrailModeFromAction('bogus')).toBeNull();
    expect(semanticGuardrailModeFromAction(undefined)).toBeNull();
  });
});

describe('normalizeSemanticPolicy', () => {
  it('applies defaults for an empty config', () => {
    const policy = normalizeSemanticPolicy('enforce', undefined);
    expect(policy).toMatchObject({
      mode: 'enforce',
      policyId: null,
      policyText: '',
      model: '',
      protectedEndpoints: [],
      maxSegmentBytes: DEFAULT_GUARDRAIL_SEGMENT_BYTES,
      maxSegmentDurationMs: DEFAULT_GUARDRAIL_SEGMENT_MS,
      checkerTimeoutMs: 15000,
      maxContextChars: 12000,
      maxCheckerOutputTokens: 512,
      categories: [],
      toolPatterns: [],
    });
  });
  it('keeps only the known endpoint families and de-duplicates', () => {
    const policy = normalizeSemanticPolicy('enforce', {
      protectedEndpoints: ['chat-completions', 'messages', 'chat-completions', 'realtime', 'bogus'],
    });
    expect(policy.protectedEndpoints).toEqual(['chat-completions', 'messages']);
  });
  it('clamps out-of-range integer budgets to defaults rather than trusting input', () => {
    const policy = normalizeSemanticPolicy('enforce', {
      maxSegmentBytes: -5,
      maxSegmentDurationMs: Number.NaN,
      checkerTimeoutMs: 999999999,
    });
    expect(policy.maxSegmentBytes).toBe(DEFAULT_GUARDRAIL_SEGMENT_BYTES);
    expect(policy.maxSegmentDurationMs).toBe(DEFAULT_GUARDRAIL_SEGMENT_MS);
    expect(policy.checkerTimeoutMs).toBeLessThanOrEqual(600000);
  });
  it('carries policyId, policyText and model through', () => {
    const policy = normalizeSemanticPolicy('audit', {
      policyId: 'pol-1',
      policyText: 'never leak credentials',
      model: 'provon/moderator-small',
      categories: ['dlp', 'safety'],
    });
    expect(policy.policyId).toBe('pol-1');
    expect(policy.policyText).toBe('never leak credentials');
    expect(policy.model).toBe('provon/moderator-small');
    expect(policy.categories).toEqual(['dlp', 'safety']);
  });
});
