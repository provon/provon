import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredSignInPrefill, parseSignInPrefill } from './sign-in-prefill';

afterEach(() => vi.unstubAllGlobals());

describe('sign-in prefill configuration', () => {
  it.each([undefined, '', '  '])(
    'does not invent prefill values when unconfigured: %j',
    (value) => {
      expect(parseSignInPrefill(value)).toBeNull();
    },
  );
  it('normalizes public credential strings without interpreting them as HTML', () => {
    expect(
      parseSignInPrefill(JSON.stringify({ email: ' demo@provon.dev ', password: ' provon123 ' })),
    ).toEqual({ email: 'demo@provon.dev', password: 'provon123' });
  });
  it.each([
    'bad',
    'null',
    '[]',
    '{}',
    '{"email":"demo@provon.dev"}',
    '{"email":"","password":"provon123"}',
    '{"email":"demo@provon.dev","password":""}',
    '{"email":"demo@provon.dev","password":123}',
  ])('rejects malformed prefill: %s', (value) => {
    expect(() => parseSignInPrefill(value)).toThrow(/PROVON_SIGN_IN_PREFILL/);
  });
  it('reads injected public defaults without identifying a deployment', () => {
    expect(configuredSignInPrefill()).toBeNull();
    const prefill = { email: 'demo@provon.dev', password: 'provon123' };
    vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
    expect(configuredSignInPrefill()).toEqual(prefill);
  });
});
