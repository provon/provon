import { describe, expect, it } from 'vitest';
import {
  MAX_GATEWAY_REDIRECTS,
  headersWithoutCrossOriginCredentials,
  isGatewayRedirectStatus,
  redirectChangesMethodToGet,
} from './redirect-policy.js';

describe('redirect-policy status classification', () => {
  it.each([301, 302, 303, 307, 308])('treats %s as a followable redirect', (status) => {
    expect(isGatewayRedirectStatus(status)).toBe(true);
  });

  it.each([200, 204, 304, 305, 400, 500])('does not treat %s as a redirect', (status) => {
    expect(isGatewayRedirectStatus(status)).toBe(false);
  });

  it('caps the hop count to prevent redirect loops', () => {
    expect(MAX_GATEWAY_REDIRECTS).toBe(5);
  });
});

describe('redirectChangesMethodToGet', () => {
  it.each([
    [303, 'POST', true],
    [303, 'GET', true],
    [303, 'HEAD', false],
    [301, 'POST', true],
    [301, 'GET', false],
    [302, 'POST', true],
    [302, 'GET', false],
    [307, 'POST', false],
    [308, 'POST', false],
    [307, 'GET', false],
  ])('status %s with %s switches to GET: %s', (status, method, expected) => {
    expect(redirectChangesMethodToGet(status, method)).toBe(expected);
  });
});

describe('headersWithoutCrossOriginCredentials', () => {
  it('removes hop credentials while preserving transport headers', () => {
    const source = new Headers({
      authorization: 'Bearer secret-token',
      'proxy-authorization': 'Proxy secret',
      cookie: 'session=abc',
      'x-api-key': 'sk-secret',
      'content-type': 'application/json',
      'content-length': '12',
      accept: 'text/event-stream',
    });

    const stripped = headersWithoutCrossOriginCredentials(source);

    expect(stripped.get('authorization')).toBeNull();
    expect(stripped.get('proxy-authorization')).toBeNull();
    expect(stripped.get('cookie')).toBeNull();
    expect(stripped.get('x-api-key')).toBeNull();
    expect(stripped.get('content-type')).toBe('application/json');
    expect(stripped.get('content-length')).toBe('12');
    expect(stripped.get('accept')).toBe('text/event-stream');
  });

  it('does not mutate the source headers', () => {
    const source = new Headers({ authorization: 'Bearer keep-me' });
    headersWithoutCrossOriginCredentials(source);
    expect(source.get('authorization')).toBe('Bearer keep-me');
  });
});
