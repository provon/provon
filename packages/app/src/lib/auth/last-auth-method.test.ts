import { describe, expect, it } from 'vitest';
import { normalizeLastAuthMethod } from './last-auth-method';

describe('normalizeLastAuthMethod', () => {
  it('accepts known provider ids and method markers', () => {
    expect(normalizeLastAuthMethod('github')).toBe('github');
    expect(normalizeLastAuthMethod('google')).toBe('google');
    expect(normalizeLastAuthMethod('email')).toBe('email');
    expect(normalizeLastAuthMethod('sso')).toBe('sso');
    expect(normalizeLastAuthMethod('enterprise-oidc')).toBe('enterprise-oidc');
  });

  it('rejects empty, malformed, or oversized values', () => {
    expect(normalizeLastAuthMethod(null)).toBeNull();
    expect(normalizeLastAuthMethod(undefined)).toBeNull();
    expect(normalizeLastAuthMethod('')).toBeNull();
    expect(normalizeLastAuthMethod('has space')).toBeNull();
    expect(normalizeLastAuthMethod('UPPER')).toBeNull();
    expect(normalizeLastAuthMethod('inject;drop')).toBeNull();
    expect(normalizeLastAuthMethod('x'.repeat(33))).toBeNull();
  });
});
