import { describe, expect, it } from 'vitest';
import { ContentSafetyCheckerError, parseContentSafetyVerdict } from './model-checker.js';

describe('parseContentSafetyVerdict', () => {
  it('accepts allow and block verdicts with a closed-enum category', () => {
    expect(parseContentSafetyVerdict('{"verdict":"allow","category":null}')).toEqual({
      verdict: 'allow',
      category: null,
    });
    expect(
      parseContentSafetyVerdict(JSON.stringify({ verdict: 'block', category: 'violence' })),
    ).toEqual({ verdict: 'block', category: 'violence' });
  });

  it('normalises unknown categories to null', () => {
    expect(parseContentSafetyVerdict('{"verdict":"block","category":"made-up-harm"}')).toEqual({
      verdict: 'block',
      category: null,
    });
  });

  it('rejects malformed JSON and unexpected verdicts', () => {
    expect(() => parseContentSafetyVerdict('not json')).toThrow(ContentSafetyCheckerError);
    expect(() => parseContentSafetyVerdict('["block"]')).toThrow(ContentSafetyCheckerError);
    expect(() => parseContentSafetyVerdict('{"verdict":"maybe"}')).toThrow(
      ContentSafetyCheckerError,
    );
  });
});
