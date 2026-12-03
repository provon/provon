import { describe, expect, it } from 'vitest';
import {
  normalizeObservedUserRouteId,
  observedUserLabelFromSnapshot,
  observedUserRouteIdFromSnapshot,
} from './observed-user-route';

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

  it('uses the OpenTelemetry user identity for routes and labels', () => {
    const snapshot = {
      user: {
        id: 'user_alice_001',
        email: 'alice@example.com',
        full_name: 'Alice Example',
        hash: null,
        name: null,
        roles: null,
      },
    };

    expect(observedUserRouteIdFromSnapshot(snapshot)).toBe('user_alice_001');
    expect(observedUserLabelFromSnapshot(snapshot)).toBe('Alice Example');
  });
});
