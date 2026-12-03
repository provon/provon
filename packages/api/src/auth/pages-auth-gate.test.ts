import { describe, expect, it, vi } from 'vitest';
import { createPagesAuthGate } from './pages-auth-gate';

function gateEnv(response: Response | ((request: Request) => Response) = new Response('asset')) {
  const fetchAsset = vi.fn(async (request: Request) =>
    typeof response === 'function' ? response(request) : response,
  );
  return { env: { ASSETS: { fetch: fetchAsset } }, fetchAsset };
}

describe('Pages auth gate', () => {
  it('serves public paths without a session cookie', async () => {
    const { env, fetchAsset } = gateEnv();

    const response = await createPagesAuthGate().fetch(
      new Request('https://app.provon.test/login'),
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchAsset).toHaveBeenCalledOnce();
  });

  it('redirects anonymous visitors away from protected paths', async () => {
    const { env, fetchAsset } = gateEnv();

    const response = await createPagesAuthGate().fetch(
      new Request('https://app.provon.test/projects/example/dashboard?tab=overview'),
      env,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'https://app.provon.test/login?callbackUrl=%2Fprojects%2Fexample%2Fdashboard%3Ftab%3Doverview',
    );
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('serves the SPA shell for deep links with a session cookie', async () => {
    const { env, fetchAsset } = gateEnv((request) =>
      new URL(request.url).pathname === '/index.html'
        ? new Response('<html>shell</html>', { headers: { 'content-type': 'text/html' } })
        : new Response('missing', { status: 404 }),
    );

    const response = await createPagesAuthGate().fetch(
      new Request('https://app.provon.test/projects/example/dashboard', {
        headers: { cookie: '__Secure-authjs.session-token=abc' },
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>shell</html>');
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it('recognizes the configured session cookie families', async () => {
    for (const cookie of [
      'authjs.session-token=abc',
      '__Secure-authjs.session-token=abc',
      '__Secure-provon-demo.session-token=abc',
    ]) {
      const { env, fetchAsset } = gateEnv();
      const response = await createPagesAuthGate().fetch(
        new Request('https://app.provon.test/settings', { headers: { cookie } }),
        env,
      );
      expect(response.status).toBe(200);
      expect(fetchAsset).toHaveBeenCalledOnce();
    }
  });
});
