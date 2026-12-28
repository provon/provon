import { describe, expect, it } from 'vitest';
import { pinnedReviewModel, reviewModelRoute } from './model-route.js';

describe('review model route', () => {
  it('routes an unpinned or auto review model through Auto Router', () => {
    for (const value of [null, undefined, '', '   ', 'auto', ' AUTO ']) {
      expect(reviewModelRoute(value)).toBe('auto');
      expect(pinnedReviewModel(value)).toBeNull();
    }
  });

  it('trims a concrete pinned review model', () => {
    expect(reviewModelRoute('  frontier-judge  ')).toBe('frontier-judge');
    expect(pinnedReviewModel('  frontier-judge  ')).toBe('frontier-judge');
  });
});
