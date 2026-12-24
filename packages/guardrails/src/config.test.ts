import { describe, expect, it } from 'vitest';
import {
  normalizeGuardrailConfig,
  normalizeGuardrailRules,
  toolCallDenylistHasDangerousShellRule,
} from './config.js';

function normalizeRule(config: Record<string, unknown>, id: string) {
  return normalizeGuardrailRules([{ id, enabled: true, config }]);
}

describe('toolCallDenylistHasDangerousShellRule', () => {
  it('matches runtime wildcard tool patterns and treats malformed configs as inactive', () => {
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rules: [{ id: 'base', toolPattern: '*', op: 'shell_dangerous' }] },
        'Bash',
      ),
    ).toBe(true);
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rules: [{ id: 'glob', toolPattern: ' Bash* ', op: 'shell_dangerous' }] },
        'bash',
      ),
    ).toBe(true);
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rules: [{ id: 'suffix', toolPattern: '*sh', op: 'shell_dangerous' }] },
        'Bash',
      ),
    ).toBe(true);
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rules: [{ id: 'other-tool', toolPattern: 'shell', op: 'shell_dangerous' }] },
        'Bash',
      ),
    ).toBe(false);
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rules: [{ id: 'other-op', toolPattern: '*', op: 'exists' }] },
        'Bash',
      ),
    ).toBe(false);
    expect(
      toolCallDenylistHasDangerousShellRule(
        { rulesJson: '[{"id":"r1","toolPattern":"Bash","op":"shell_dangerous"}]' },
        'Bash',
      ),
    ).toBe(true);
    expect(toolCallDenylistHasDangerousShellRule({ rulesJson: 'not json' }, 'Bash')).toBe(false);
    expect(toolCallDenylistHasDangerousShellRule(undefined, 'Bash')).toBe(false);
  });
});

describe('normalizeGuardrailConfig', () => {
  it('emits an empty config by default and drops legacy mode keys', () => {
    expect(normalizeGuardrailConfig({})).toEqual({});
    expect(normalizeGuardrailConfig({ mode: 'enforce' })).toEqual({});
    expect(normalizeGuardrailConfig({ mode: 'audit' })).toEqual({});
    expect(normalizeGuardrailConfig({ mode: 'off' })).toEqual({});
  });

  it('keeps the retained settings and never forwards unknown keys', () => {
    expect(
      normalizeGuardrailConfig({
        mode: 'audit',
        parallelChecks: true,
        onEvaluationFailure: 'deny',
        unknown: 'x',
      }),
    ).toEqual({ parallelChecks: true, onEvaluationFailure: 'deny' });
  });
});

describe('normalizeGuardrailRules shape', () => {
  it('normalizes entries, drops empty ids and deduplicates by id', () => {
    expect(
      normalizeGuardrailRules([
        {
          id: 'provon.guard.estimated-input-tokens',
          enabled: true,
          priority: 200,
          config: { action: 'block', limit: 64000 },
        },
        { id: '', enabled: true },
        {
          id: 'provon.guard.estimated-input-tokens',
          enabled: false,
          config: { action: 'audit' },
        },
      ]),
    ).toEqual([
      {
        id: 'provon.guard.estimated-input-tokens',
        enabled: false,
        config: { action: 'audit' },
      },
    ]);
  });

  it('skips validation for disabled rules', () => {
    expect(() =>
      normalizeGuardrailRules([
        { id: 'provon.guard.pii', enabled: false, config: { action: 'log_only' } },
      ]),
    ).not.toThrow();
  });

  it('keeps in-range integer priority and omits out-of-range or non-integer priority', () => {
    const rules = normalizeGuardrailRules([
      { id: 'provon.usage-limits', priority: 200 },
      { id: 'provon.usage-limits.negative', priority: -5 },
      { id: 'provon.usage-limits.high', priority: 5_000_000 },
      { id: 'provon.usage-limits.fraction', priority: 12.5 },
      { id: 'provon.usage-limits.max', priority: 1_000_000 },
    ]);
    expect(rules.map((rule) => [rule.id, rule.priority])).toEqual([
      ['provon.usage-limits', 200],
      ['provon.usage-limits.negative', undefined],
      ['provon.usage-limits.high', undefined],
      ['provon.usage-limits.fraction', undefined],
      ['provon.usage-limits.max', 1_000_000],
    ]);
  });
});

describe('guardrail action validation', () => {
  it('rejects an unrecognized action instead of defaulting it to audit', () => {
    expect(() => normalizeRule({ action: 'log_only' }, 'provon.guard.pii')).toThrow(
      /action must be one of/,
    );
  });

  it('rejects transform on a rule with no rewrite path', () => {
    expect(() =>
      normalizeRule({ action: 'transform', maxRepeats: 2 }, 'provon.guard.same-tool-call'),
    ).toThrow(/does not support action 'transform'/);
  });

  it('rejects transform on the injection and semantic guards', () => {
    expect(() => normalizeRule({ action: 'transform' }, 'provon.guard.injection')).toThrow(
      /does not support action 'transform'/,
    );
    expect(() => normalizeRule({ action: 'transform' }, 'provon.guard.semantic')).toThrow(
      /does not support action 'transform'/,
    );
  });

  it('accepts the full action vocabulary on the sensitive-content rules', () => {
    for (const id of ['provon.guard.pii', 'provon.guard.secret-leak']) {
      for (const action of ['audit', 'block', 'transform']) {
        expect(() => normalizeRule({ action }, id)).not.toThrow();
      }
    }
  });

  it('accepts an absent action and ignores non-guardrail plugins', () => {
    expect(() =>
      normalizeRule({ limit: 64_000 }, 'provon.guard.estimated-input-tokens'),
    ).not.toThrow();
    expect(() =>
      normalizeGuardrailRules([
        { id: 'provon.usage-limits', enabled: true, config: { action: 'anything' } },
      ]),
    ).not.toThrow();
  });
});

describe('guardrail category validation', () => {
  it('rejects unknown sensitive-content categories instead of silently disabling the guard', () => {
    expect(() =>
      normalizeRule({ action: 'block', categories: ['email', 'emal'] }, 'provon.guard.pii'),
    ).toThrow(/unknown pii guardrail category/);

    expect(() => normalizeRule({ categories: ['jwt', 'ssn'] }, 'provon.guard.secret-leak')).toThrow(
      /unknown secret guardrail category/,
    );
  });

  it('accepts known categories', () => {
    expect(() =>
      normalizeRule(
        { action: 'audit', categories: ['email', 'credit_card', 'ssn', 'ipv4'] },
        'provon.guard.pii',
      ),
    ).not.toThrow();
  });

  it('rejects unknown stream modes', () => {
    expect(() =>
      normalizeRule({ action: 'block', streamMode: 'inline' }, 'provon.guard.pii'),
    ).toThrow(/streamMode must be 'chunk' or 'segment'/);
  });

  it('rejects unknown redaction modes', () => {
    expect(() =>
      normalizeRule({ action: 'transform', redactionMode: 'stable' }, 'provon.guard.pii'),
    ).toThrow(/redactionMode must be one of placeholder, masking, pseudonymization/);
  });

  it('accepts placeholder, masking and pseudonymization redaction modes', () => {
    expect(() =>
      normalizeGuardrailRules([
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'transform', redactionMode: 'masking' },
        },
        {
          id: 'provon.guard.secret-leak',
          enabled: true,
          config: { action: 'block', redactionMode: 'pseudonymization' },
        },
      ]),
    ).not.toThrow();
  });

  it('rejects non-boolean unmask settings and accepts explicit booleans', () => {
    expect(() => normalizeRule({ action: 'transform', unmask: 'yes' }, 'provon.guard.pii')).toThrow(
      /unmask must be a boolean/,
    );

    expect(() =>
      normalizeRule({ action: 'block', unmask: false }, 'provon.guard.secret-leak'),
    ).not.toThrow();
  });
});
