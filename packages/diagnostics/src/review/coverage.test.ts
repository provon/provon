import { describe, expect, it } from 'vitest';
import { REVIEWER_DISCOVERY_POLICIES } from './coverage.js';

describe('reviewer discovery policy', () => {
  it('exposes only the internal discovery policies (not product modes)', () => {
    expect(REVIEWER_DISCOVERY_POLICIES).toEqual(['candidates_only', 'whole_trajectory']);
  });
});
