import { describe, expect, it } from 'vitest';
import { effectiveCheckerModel } from './model-call.js';

describe('effectiveCheckerModel', () => {
  it('routes unset models through Auto Router', () => {
    expect(effectiveCheckerModel(null)).toBe('auto');
    expect(effectiveCheckerModel(undefined)).toBe('auto');
    expect(effectiveCheckerModel('  ')).toBe('auto');
  });

  it('keeps an explicit model route', () => {
    expect(effectiveCheckerModel(' openai/gpt-5.1-mini ')).toBe('openai/gpt-5.1-mini');
    expect(effectiveCheckerModel('auto')).toBe('auto');
  });
});
