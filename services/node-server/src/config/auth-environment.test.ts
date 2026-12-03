import { describe, expect, it } from 'vitest';
import { createNodeServerAuthEnvironment, isLoopbackBindingHost } from './auth-environment.js';

describe('node runtime Auth host trust policy', () => {
  it.each(['127.0.0.1', '127.42.0.1', 'localhost', '::1', '[::1]'])(
    'trusts loopback binding host %s by default',
    (host) => {
      expect(createNodeServerAuthEnvironment({}, { host }).PROVON_AUTH_TRUST_HOST).toBe('true');
      expect(isLoopbackBindingHost(host)).toBe(true);
    },
  );

  it.each(['0.0.0.0', '192.168.1.10', '10.0.0.2', 'example.com'])(
    'does not trust non-loopback binding host %s by default',
    (host) => {
      expect(createNodeServerAuthEnvironment({}, { host }).PROVON_AUTH_TRUST_HOST).toBeUndefined();
      expect(isLoopbackBindingHost(host)).toBe(false);
    },
  );

  it('does not override explicit AuthJS trust host configuration', () => {
    expect(
      createNodeServerAuthEnvironment(
        { PROVON_AUTH_TRUST_HOST: 'false', AUTH_TRUST_HOST: undefined },
        { host: '127.0.0.1' },
      ).PROVON_AUTH_TRUST_HOST,
    ).toBe('false');

    expect(
      createNodeServerAuthEnvironment({ AUTH_TRUST_HOST: '0' }, { host: '127.0.0.1' }),
    ).toEqual({
      AUTH_TRUST_HOST: '0',
    });
  });
});
