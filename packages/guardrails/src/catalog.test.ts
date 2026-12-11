import { describe, expect, it } from 'vitest';
import type { GuardrailRule } from './types.js';
import {
  GUARDRAIL_CATALOG,
  assertGuardrailPluginAction,
  guardrailDescriptor,
  supportsGuardrailDirection,
  sensitiveGuardrailDescriptors,
} from './catalog.js';

const plugin = (
  id: string,
  config: Record<string, unknown> = {},
  enabled = true,
): GuardrailRule => ({ id, enabled, config });

describe('guardrail catalog', () => {
  it('keeps algorithm scheduling out of lightweight descriptors', () => {
    expect(GUARDRAIL_CATALOG.every((descriptor) => !('execution' in descriptor))).toBe(true);
  });

  it('keeps ids unique across the catalog', () => {
    const ids = GUARDRAIL_CATALOG.map((descriptor) => descriptor.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('derives the sensitive family as pii and secret-leak only', () => {
    expect(sensitiveGuardrailDescriptors().map((descriptor) => descriptor.id)).toEqual([
      'provon.guard.pii',
      'provon.guard.secret-leak',
    ]);
  });

  it('declares output inspection on every output-capable rule', () => {
    const outputRules = GUARDRAIL_CATALOG.filter((descriptor) =>
      descriptor.directions.includes('output'),
    ).map((descriptor) => descriptor.id);
    expect(outputRules).toEqual([
      'provon.guard.pii',
      'provon.guard.secret-leak',
      'provon.guard.tool-call-denylist',
      'provon.guard.action-authorization',
      'provon.guard.word-list',
      'provon.guard.system-prompt-leak',
      'provon.guard.semantic',
      'provon.guard.content-safety',
      'provon.guard.structured-output',
      'provon.guard.tool-arguments',
    ]);
  });
});

describe('supportsGuardrailDirection', () => {
  it('rejects unknown, disabled or direction-mismatched plugins', () => {
    expect(supportsGuardrailDirection(plugin('provon.unknown'), 'input')).toBe(false);
    expect(
      supportsGuardrailDirection(plugin('provon.guard.tool-call-denylist', {}, false), 'input'),
    ).toBe(false);
    expect(supportsGuardrailDirection(plugin('provon.guard.same-tool-call'), 'output')).toBe(false);
    expect(supportsGuardrailDirection(plugin('provon.guard.semantic'), 'output')).toBe(true);
  });

  it('honors per-plugin direction config overrides', () => {
    expect(
      supportsGuardrailDirection(plugin('provon.guard.pii', { directions: ['input'] }), 'output'),
    ).toBe(false);
    expect(
      supportsGuardrailDirection(plugin('provon.guard.pii', { directions: ['input'] }), 'input'),
    ).toBe(true);
  });

  it('supports enabled deterministic rules in their declared direction', () => {
    expect(supportsGuardrailDirection(plugin('provon.guard.tool-call-denylist'), 'input')).toBe(
      true,
    );
    expect(supportsGuardrailDirection(plugin('provon.guard.pii'), 'output')).toBe(true);
  });
});

describe('assertGuardrailPluginAction', () => {
  it('ignores non-guardrail plugin ids and absent actions', () => {
    expect(() =>
      assertGuardrailPluginAction('provon.usage-limits', { action: 'anything' }),
    ).not.toThrow();
    expect(() => assertGuardrailPluginAction('provon.guard.pii', undefined)).not.toThrow();
  });

  it('rejects unrecognized actions instead of downgrading them', () => {
    expect(() => assertGuardrailPluginAction('provon.guard.pii', { action: 'log_only' })).toThrow(
      /action must be one of/,
    );
  });

  it('rejects actions outside the descriptor capability set', () => {
    expect(() =>
      assertGuardrailPluginAction('provon.guard.same-tool-call', { action: 'transform' }),
    ).toThrow(/does not support action 'transform'/);
    expect(() =>
      assertGuardrailPluginAction('provon.guard.semantic', { action: 'transform' }),
    ).toThrow(/does not support action 'transform'/);
  });

  it('accepts every declared action on its owning descriptor', () => {
    for (const action of ['audit', 'block', 'transform'] as const) {
      expect(() => assertGuardrailPluginAction('provon.guard.pii', { action })).not.toThrow();
    }
    expect(() =>
      assertGuardrailPluginAction('provon.guard.max-completion-tokens', { action: 'transform' }),
    ).not.toThrow();
  });

  it('declares the action sets of the new text and checker rules', () => {
    const wordList = guardrailDescriptor('provon.guard.word-list');
    expect(wordList?.actions).toEqual(['audit', 'block', 'transform']);
    expect(wordList?.directions).toEqual(['input', 'output']);

    const leakage = guardrailDescriptor('provon.guard.system-prompt-leak');
    expect(leakage?.actions).toEqual(['audit', 'block']);
    expect(leakage?.directions).toEqual(['output']);
    expect(() =>
      assertGuardrailPluginAction('provon.guard.system-prompt-leak', { action: 'transform' }),
    ).toThrow(/does not support action 'transform'/);

    const contentSafety = guardrailDescriptor('provon.guard.content-safety');
    expect(contentSafety?.actions).toEqual(['audit', 'block']);
  });
});
