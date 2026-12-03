import { describe, expect, it } from 'vitest';
import { parseInjectionVerdict } from './model-checker.js';

describe('parseInjectionVerdict', () => {
  it('accepts only the fixed verdict and category vocabulary', () => {
    expect(parseInjectionVerdict('{"verdict":"block","category":"encoded_payload"}')).toEqual({
      verdict: 'block',
      category: 'encoded_payload',
    });
    expect(parseInjectionVerdict('{"verdict":"block","category":"made-up"}')).toEqual({
      verdict: 'block',
      category: null,
    });
    expect(() => parseInjectionVerdict('{verdict:}')).toThrow(/checker_parse_failed/);
    expect(() => parseInjectionVerdict('{"verdict":"maybe"}')).toThrow(/checker_parse_failed/);
  });
});
