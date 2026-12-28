import { describe, expect, it } from 'vitest';
import { resolveReviewModelUpdate } from './rule-configuration-payload';

describe('resolveReviewModelUpdate', () => {
  it('stores Auto Router and blank values as null', () => {
    expect(resolveReviewModelUpdate({ reviewModel: 'auto' })).toBeNull();
    expect(resolveReviewModelUpdate({ reviewModel: ' AUTO ' })).toBeNull();
    expect(resolveReviewModelUpdate({ reviewModel: '   ' })).toBeNull();
  });

  it('returns the trimmed concrete model route', () => {
    expect(resolveReviewModelUpdate({ reviewModel: '  anthropic/claude-sonnet-4-5  ' })).toBe(
      'anthropic/claude-sonnet-4-5',
    );
  });
});
