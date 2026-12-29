import { describe, expect, it } from 'vitest';
import { normalizeObservedUserRouteId } from './observed-user-route';

describe('observed user route ids', () => {
  it('uses bare user ids for route params', () => {
    expect(normalizeObservedUserRouteId('user:user_alice_001')).toBe('user_alice_001');
    expect(normalizeObservedUserRouteId('user_alice_001')).toBe('user_alice_001');
  });

  it('does not route non-observed-user keys', () => {
    expect(normalizeObservedUserRouteId('user_hash:hash_1')).toBeNull();
    expect(normalizeObservedUserRouteId('email:alice@example.com')).toBeNull();
    expect(normalizeObservedUserRouteId('anonymous')).toBeNull();
  });
});
