import { describe, expect, it } from 'vitest';
import {
  deriveUseDefaultReviewModel,
  resolveReviewModelUpdate,
} from './rule-configuration-payload';

describe('resolveReviewModelUpdate', () => {
  it('returns null when the deployment default is selected', () => {
    expect(
      resolveReviewModelUpdate({
        useDefaultModel: true,
        reviewModel: 'openai/gpt-4o',
      }),
    ).toBeNull();
  });

  it('returns the trimmed concrete model when no default is selected', () => {
    expect(
      resolveReviewModelUpdate({
        useDefaultModel: false,
        reviewModel: '  anthropic/claude-sonnet-4-5  ',
      }),
    ).toBe('anthropic/claude-sonnet-4-5');
  });

  it('falls back to null (deployment default) when the concrete model input is empty', () => {
    expect(
      resolveReviewModelUpdate({
        useDefaultModel: false,
        reviewModel: '   ',
      }),
    ).toBeNull();
  });
});

describe('deriveUseDefaultReviewModel', () => {
  it('marks a rule with reviewModel === null as using the deployment default', () => {
    expect(deriveUseDefaultReviewModel({ reviewModel: null })).toBe(true);
  });

  it('does not mark a rule with a concrete model as using the deployment default', () => {
    expect(deriveUseDefaultReviewModel({ reviewModel: 'openai/gpt-4o' })).toBe(false);
  });
});
