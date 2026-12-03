import { describe, expect, it } from 'vitest';
import { getSetCookieHeaders } from '../http/cookies.js';
import { projectAuthResponseToWorkbench } from './workbench-redirects.js';

const env = {
  PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
};

describe('projectAuthResponseToWorkbench', () => {
  it('projects AuthJS error redirects onto the Workbench sign-in page', async () => {
    const response = Response.redirect(
      'https://api.example.test/auth/error?error=OAuthCallbackError',
      302,
    );

    const projected = await projectAuthResponseToWorkbench(
      response,
      new Request('https://api.example.test/auth/callback/google'),
      env,
    );

    expect(projected.status).toBe(302);
    expect(projected.headers.get('location')).toBe(
      'https://app.example.test/login?error=OAuthCallbackError',
    );
  });

  it('projects backend auth pages onto their top-level Workbench routes', async () => {
    const response = Response.redirect('https://api.example.test/auth/sign-up', 302);

    const projected = await projectAuthResponseToWorkbench(
      response,
      new Request('https://api.example.test/auth/callback/credentials'),
      env,
    );

    expect(projected.status).toBe(302);
    expect(projected.headers.get('location')).toBe('https://app.example.test/signup');
  });

  it('projects token-bearing backend auth pages while preserving the token segment', async () => {
    const response = Response.redirect(
      'https://api.example.test/auth/reset-password/secret-token',
      302,
    );

    const projected = await projectAuthResponseToWorkbench(
      response,
      new Request('https://api.example.test/auth/callback/credentials'),
      env,
    );

    expect(projected.status).toBe(302);
    expect(projected.headers.get('location')).toBe(
      'https://app.example.test/reset-password/secret-token',
    );
  });

  it('projects JSON redirect responses without losing cookies', async () => {
    const response = Response.json(
      {
        url: 'https://api.example.test/auth/sign-in?error=MissingCSRF',
      },
      {
        headers: {
          'set-cookie': 'authjs.csrf-token=token; Path=/; HttpOnly',
        },
      },
    );

    const projected = await projectAuthResponseToWorkbench(
      response,
      authRedirectRequest('https://api.example.test/auth/signin/github'),
      env,
    );

    await expect(projected.json()).resolves.toEqual({
      url: 'https://app.example.test/login?error=MissingCSRF',
    });
    expect(projected.headers.get('set-cookie')).toContain('authjs.csrf-token=token');
  });

  it('does not rewrite provider or application redirects', async () => {
    for (const url of [
      'https://github.com/login/oauth/authorize',
      'https://api.example.test/projects/project_1/home',
    ]) {
      const response = Response.json({ url });
      const projected = await projectAuthResponseToWorkbench(
        response,
        authRedirectRequest('https://api.example.test/auth/signin/github'),
        env,
      );
      await expect(projected.json()).resolves.toEqual({ url });
    }
  });

  it('preserves the fresh scoped session cookie without appending a host-only clear header', async () => {
    const response = Response.json(
      { url: 'https://app.example.test/' },
      {
        headers: {
          'set-cookie':
            '__Secure-authjs.session-token=new-token; Domain=.example.test; Path=/; HttpOnly; Secure; SameSite=Lax',
        },
      },
    );

    const projected = await projectAuthResponseToWorkbench(
      response,
      authRedirectRequest('https://api.example.test/auth/callback/credentials'),
      env,
    );

    const cookies = getSetCookieHeaders(projected.headers);
    expect(cookies).toEqual([
      '__Secure-authjs.session-token=new-token; Domain=.example.test; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });
});

function authRedirectRequest(url: string): Request {
  return new Request(url, {
    headers: {
      'x-auth-return-redirect': '1',
    },
  });
}
