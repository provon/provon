import { describe, expect, it } from 'vitest';
import { restoreTrustedPublicOrigin } from './public-origin.js';

describe('trusted public auth origin', () => {
  it('restores the public origin while preserving the auth path and request body', async () => {
    const request = new Request('http://127.0.0.1:3001/auth/signout?json=true', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-host': '127.0.0.1:3000',
        'x-forwarded-proto': 'https',
      },
      body: 'callbackUrl=%2Fauth%2Fsign-in',
    });

    const restored = restoreTrustedPublicOrigin(request, {
      trustHost: true,
      allowedOrigins: ['https://127.0.0.1:3000'],
    });

    expect(restored.url).toBe('https://127.0.0.1:3000/auth/signout?json=true');
    expect(restored.method).toBe('POST');
    expect(await restored.text()).toBe('callbackUrl=%2Fauth%2Fsign-in');
    expect(restored.headers.has('x-forwarded-host')).toBe(false);
    expect(restored.headers.get('host')).toBe('127.0.0.1:3000');
  });

  it('uses the first value from standard proxy header chains', () => {
    const request = new Request('http://api.internal/auth/session', {
      headers: {
        'x-forwarded-host': 'workbench.example, edge.internal',
        'x-forwarded-proto': 'https, http',
      },
    });

    expect(
      restoreTrustedPublicOrigin(request, {
        trustHost: true,
        allowedOrigins: ['https://workbench.example'],
      }).url,
    ).toBe('https://workbench.example/auth/session');
  });

  it('clears an internal port when the public origin uses the protocol default', () => {
    const request = new Request('http://127.0.0.1:8787/auth/session', {
      headers: {
        'x-forwarded-host': 'workbench.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-port': '443',
      },
    });

    expect(
      restoreTrustedPublicOrigin(request, {
        trustHost: true,
        allowedOrigins: ['https://workbench.example'],
      }).url,
    ).toBe('https://workbench.example/auth/session');
  });

  it('ignores forwarded origins unless host trust is enabled', () => {
    const request = new Request('http://api.internal/auth/session', {
      headers: {
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
      },
    });

    expect(
      restoreTrustedPublicOrigin(request, {
        trustHost: false,
        allowedOrigins: ['https://attacker.example'],
      }),
    ).toBe(request);
  });

  it('strips unlisted forwarded origins before AuthJS can inspect them', () => {
    const request = new Request('http://api.internal/auth/session', {
      headers: {
        host: 'api.internal',
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
      },
    });

    const restored = restoreTrustedPublicOrigin(request, {
      trustHost: true,
      allowedOrigins: ['https://api.example'],
    });

    expect(restored.url).toBe('http://api.internal/auth/session');
    expect(restored.headers.has('x-forwarded-host')).toBe(false);
    expect(restored.headers.has('x-forwarded-proto')).toBe(false);
    expect(restored.headers.get('host')).toBe('api.internal');
  });

  it.each([
    { host: 'workbench.example/path', proto: 'https' },
    { host: 'user@workbench.example', proto: 'https' },
    { host: 'workbench.example', proto: 'javascript' },
  ])('ignores malformed forwarded origin %#', ({ host, proto }) => {
    const request = new Request('http://api.internal/auth/session', {
      headers: {
        'x-forwarded-host': host,
        'x-forwarded-proto': proto,
      },
    });

    const restored = restoreTrustedPublicOrigin(request, {
      trustHost: true,
      allowedOrigins: ['https://workbench.example'],
    });
    expect(restored.url).toBe(request.url);
    expect(restored.headers.has('x-forwarded-host')).toBe(false);
  });
});
