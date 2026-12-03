import { describe, expect, it } from 'vitest';
import { assertContentSafetyParams } from './settings.js';
import { CONTENT_SAFETY_CATEGORIES, CONTENT_SAFETY_PLUGIN_ID } from './types.js';

describe('content safety contract', () => {
  it('keeps a closed category enum and stable plugin id', () => {
    expect(CONTENT_SAFETY_PLUGIN_ID).toBe('provon.guard.content-safety');
    expect(CONTENT_SAFETY_CATEGORIES).toEqual([
      'hate',
      'harassment',
      'sexual',
      'violence',
      'self_harm',
      'weapons',
      'illegal_drugs',
    ]);
  });

  it('validates checker settings at write time', () => {
    expect(() => assertContentSafetyParams(undefined)).not.toThrow();
    expect(() => assertContentSafetyParams({ model: 42 })).toThrow(/model must be a string/);
    expect(() => assertContentSafetyParams({ onCheckerError: 'maybe' })).toThrow(/onCheckerError/);
    expect(() => assertContentSafetyParams({ checkerTimeoutMs: 0 })).toThrow(/checkerTimeoutMs/);
    expect(() => assertContentSafetyParams({ caching: 'yes' })).toThrow(/caching/);
    expect(() =>
      assertContentSafetyParams({
        model: 'gpt-test',
        onCheckerError: 'open',
        checkerTimeoutMs: 5000,
        caching: false,
      }),
    ).not.toThrow();
  });
});
