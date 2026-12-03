import { describe, expect, it } from 'vitest';
import {
  assertSensitiveCategories,
  assertSensitiveStreamMode,
  clientUnmaskEnabled,
} from './config.js';
import type { GuardrailRule } from '../types.js';

describe('assertSensitiveCategories', () => {
  it('accepts known categories and unknown names fail loudly', () => {
    expect(() => assertSensitiveCategories('pii', { categories: ['email', 'ssn'] })).not.toThrow();
    expect(() => assertSensitiveCategories('pii', undefined)).not.toThrow();
    expect(() => assertSensitiveCategories('pii', { categories: ['emal'] })).toThrow(
      /unknown pii guardrail category/,
    );
    expect(() => assertSensitiveCategories('secret', { categories: ['jwt', 'phone'] })).toThrow(
      /unknown secret guardrail category/,
    );
    expect(() => assertSensitiveCategories('pii', { categories: 'email' })).toThrow(
      /must be an array/,
    );
  });
  it('accepts known stream modes and rejects unknown ones', () => {
    expect(() => assertSensitiveStreamMode(undefined)).not.toThrow();
    expect(() => assertSensitiveStreamMode({ streamMode: 'chunk' })).not.toThrow();
    expect(() => assertSensitiveStreamMode({ streamMode: 'segment' })).not.toThrow();
    expect(() => assertSensitiveStreamMode({ streamMode: 'inline' })).toThrow(
      /streamMode must be 'chunk' or 'segment'/,
    );
  });
});

describe('client unmask composition', () => {
  const pii = (config: Record<string, unknown>): GuardrailRule => ({
    id: 'provon.guard.pii',
    enabled: true,
    config: { action: 'transform', directions: ['output'], ...config },
  });
  const secret = (config: Record<string, unknown>): GuardrailRule => ({
    id: 'provon.guard.secret-leak',
    enabled: true,
    config: { action: 'block', directions: ['output'], ...config },
  });
  it('is enabled by default and disabled by one explicit opt-out', () => {
    expect(clientUnmaskEnabled([pii({}), secret({})])).toBe(true);
    expect(clientUnmaskEnabled([pii({ unmask: true })])).toBe(true);
    expect(clientUnmaskEnabled([pii({ unmask: false })])).toBe(false);
    expect(clientUnmaskEnabled([pii({ unmask: false }), secret({ unmask: true })])).toBe(false);
    // Non-sensitive plugins never influence the decision.
    expect(
      clientUnmaskEnabled([
        pii({}),
        { id: 'provon.guard.tool-call-denylist', enabled: true, config: { unmask: false } },
      ]),
    ).toBe(true);
  });
});
