import { describe, expect, it } from 'vitest';
import type { ReviewOutput } from '../review/review-response.js';
import { createReviewCache } from './review-cache.js';

function output(ref: string): ReviewOutput {
  return {
    verdicts: [],
    discoveries: [],
    reviewerRefs: [ref],
    error: null,
    metadata: { ref },
  };
}

describe('review cache', () => {
  it('returns defensive copies', () => {
    const cache = createReviewCache();
    const original = output('review-1');
    cache.set('key', original);
    original.reviewerRefs.push('mutated-after-set');

    const first = cache.get('key')!;
    first.reviewerRefs.push('mutated-after-get');

    expect(cache.get('key')?.reviewerRefs).toEqual(['review-1']);
  });

  it('evicts the least recently used entry', () => {
    const cache = createReviewCache(2);
    cache.set('a', output('a'));
    cache.set('b', output('b'));
    expect(cache.get('a')).not.toBeNull();
    cache.set('c', output('c'));

    expect(cache.get('b')).toBeNull();
    expect(cache.get('a')).not.toBeNull();
    expect(cache.get('c')).not.toBeNull();
  });
});
