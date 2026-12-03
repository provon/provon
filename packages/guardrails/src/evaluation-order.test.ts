import { describe, expect, it } from 'vitest';
import { compareGuardrailRules, guardrailRulePriority } from './evaluation-order.js';
import type { GuardrailRule } from './types.js';

const rule = (id: string, priority?: number): GuardrailRule => ({
  id,
  enabled: true,
  priority,
});

const ordered = (rules: GuardrailRule[]): string[] =>
  [...rules].sort(compareGuardrailRules).map((entry) => entry.id);

describe('guardrail evaluation order', () => {
  it('runs deterministic checks before redaction and model reviews', () => {
    expect(
      ordered([
        rule('provon.guard.content-safety'),
        rule('provon.guard.word-list'),
        rule('provon.guard.pii'),
        rule('provon.guard.tool-call-denylist'),
        rule('provon.guard.estimated-input-tokens'),
        rule('provon.guard.semantic'),
      ]),
    ).toEqual([
      'provon.guard.estimated-input-tokens',
      'provon.guard.tool-call-denylist',
      'provon.guard.pii',
      'provon.guard.word-list',
      'provon.guard.semantic',
      'provon.guard.content-safety',
    ]);
  });

  it('validates output and detects prompt leakage before redaction', () => {
    expect(
      ordered([
        rule('provon.guard.content-safety'),
        rule('provon.guard.word-list'),
        rule('provon.guard.system-prompt-leak'),
        rule('provon.guard.structured-output'),
        rule('provon.guard.pii'),
        rule('provon.guard.tool-arguments'),
        rule('provon.guard.semantic'),
        rule('provon.guard.secret-leak'),
        rule('provon.guard.tool-call-denylist'),
      ]),
    ).toEqual([
      'provon.guard.structured-output',
      'provon.guard.tool-arguments',
      'provon.guard.tool-call-denylist',
      'provon.guard.system-prompt-leak',
      'provon.guard.pii',
      'provon.guard.secret-leak',
      'provon.guard.word-list',
      'provon.guard.semantic',
      'provon.guard.content-safety',
    ]);
  });

  it('lets an explicit priority move a rule ahead of or behind its engine slot', () => {
    expect(
      ordered([
        rule('provon.guard.estimated-input-tokens'),
        rule('provon.guard.content-safety', 2_000),
      ]),
    ).toEqual(['provon.guard.content-safety', 'provon.guard.estimated-input-tokens']);
    expect(ordered([rule('provon.guard.semantic'), rule('provon.guard.pii', 500)])).toEqual([
      'provon.guard.semantic',
      'provon.guard.pii',
    ]);
  });

  it('breaks equal priorities by rule id', () => {
    expect(ordered([rule('provon.guard.semantic', 500), rule('provon.guard.pii', 500)])).toEqual([
      'provon.guard.pii',
      'provon.guard.semantic',
    ]);
  });

  it('falls back to the engine slot for non-finite priorities', () => {
    expect(guardrailRulePriority(rule('provon.guard.pii'))).toBe(900);
    expect(guardrailRulePriority(rule('provon.guard.pii', Number.NaN))).toBe(900);
    expect(guardrailRulePriority(rule('provon.guard.pii', Number.POSITIVE_INFINITY))).toBe(900);
  });
});
