import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkbenchHostConfig, createWorkbenchViteConfig } from './host-config.ts';

describe('Workbench Vite host config', () => {
  it.each(['node', 'worker'])(
    'deduplicates browser singleton stores for the %s Host',
    (hostName) => {
      const config = createWorkbenchViteConfig({
        hostRoot: `/tmp/provon-${hostName}-workbench`,
        hostName,
      });
      expect(config.resolve?.dedupe).toEqual(['svelte-sonner', 'mode-watcher']);
    },
  );
  it.each(['node', 'worker'])('injects the %s Host-owned server hook when present', (hostName) => {
    const hostRoot = mkdtempSync(join(tmpdir(), `provon-hooks-${hostName}-`));
    const hooksServer = join(hostRoot, 'hooks.server.ts');
    writeFileSync(hooksServer, 'export const handle = ({ resolve }) => resolve();\n');
    const config = createWorkbenchHostConfig({
      adapter: { name: 'test-adapter', adapt: async () => undefined } as never,
      hooksServer,
      hostRoot,
      hostName,
    });

    expect(config.kit?.files?.hooks?.server).toBe(hooksServer);
    expect(config.kit?.files?.hooks?.server).not.toContain('packages/app/src/hooks');
  });

  it('leaves the app template untouched without configured head HTML', () => {
    const config = createWorkbenchHostConfig({
      adapter: { name: 'test-adapter', adapt: async () => undefined } as never,
      headHtml: '   ',
      hostRoot: mkdtempSync(join(tmpdir(), 'provon-template-none-')),
      hostName: 'worker',
    });

    expect(config.kit?.files?.appTemplate).toMatch(/\/src\/app\.html$/);
  });

  it('renders configured head HTML immediately after head', () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'provon-template-head-'));
    const headHtml = '<script>window.example = true;</script>';
    const config = createWorkbenchHostConfig({
      adapter: { name: 'test-adapter', adapt: async () => undefined } as never,
      headHtml,
      hostRoot,
      hostName: 'worker',
    });

    const appTemplate = config.kit?.files?.appTemplate;
    if (!appTemplate) throw new Error('Expected a host app template');
    expect(appTemplate).toBe(join(hostRoot, '.generated', 'app.html'));
    const rendered = readFileSync(appTemplate, 'utf-8');
    expect(rendered).toContain(`<head>\n\t\t${headHtml}`);
    expect(rendered).toContain('%sveltekit.head%');
    expect(rendered).toContain('%sveltekit.body%');
  });

  it('omits server hooks for hosts without one', () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'provon-hooks-none-'));
    const config = createWorkbenchHostConfig({
      adapter: { name: 'test-adapter', adapt: async () => undefined } as never,
      hostRoot,
      hostName: 'worker',
    });

    expect(config.kit?.files?.hooks?.server).toBeUndefined();
  });

  it('keeps Node browser API requests same-origin and proxies API-owned paths', async () => {
    const config = createWorkbenchViteConfig({
      apiOrigin: 'http://127.0.0.1:3002',
      hostRoot: '/tmp/provon-node-workbench',
      proxyApiRequests: true,
      hostName: 'node',
    });
    expect(config.define?.__PROVON_API_ORIGIN__).toBe('""');

    const proxy = config.server?.proxy?.['/'];
    if (!proxy || typeof proxy === 'string') throw new Error('Expected a Node API proxy');
    expect(proxy.target).toBe('http://127.0.0.1:3002');

    const bypass = async (url: string) =>
      proxy.bypass?.({ url } as never, undefined, proxy) as
        | string
        | undefined
        | Promise<string | undefined>;

    await expect(bypass('/_workspace/session')).resolves.toBeUndefined();
    await expect(bypass('/v1/auth/providers')).resolves.toBeUndefined();
    await expect(bypass('/v1/projects?limit=10')).resolves.toBeUndefined();
    await expect(bypass('/gateway/v1/chat/completions')).resolves.toBeUndefined();
    await expect(bypass('/healthz')).resolves.toBeUndefined();
    await expect(bypass('/projects/project_1')).resolves.toBe('/projects/project_1');
    await expect(bypass('/v10/projects')).resolves.toBe('/v10/projects');
  });

  it('does not install a Node proxy without an API origin', () => {
    const config = createWorkbenchViteConfig({
      hostRoot: '/tmp/provon-node-workbench',
      hostName: 'node',
    });
    expect(config.define?.__PROVON_API_ORIGIN__).toBe('""');
    expect(config.server?.proxy).toBeUndefined();
  });

  it.each(['node', 'worker'])(
    'injects neutral presentation values into the %s build',
    (hostName) => {
      const notice = { title: 'Notice', lines: ['Public text'] };
      const prefill = { email: 'demo@provon.dev', password: 'provon123' };
      const config = createWorkbenchViteConfig({
        hostRoot: `/tmp/provon-${hostName}-workbench`,
        hostName,
        dashboardDefaultTimeRange: 'all',
        signInNotice: JSON.stringify(notice),
        signInPrefill: JSON.stringify(prefill),
      });
      expect(config.define?.__PROVON_DASHBOARD_DEFAULT_TIME_RANGE__).toBe('"all"');
      expect(config.define?.__PROVON_SIGN_IN_NOTICE__).toBe(JSON.stringify(notice));
      expect(config.define?.__PROVON_SIGN_IN_PREFILL__).toBe(JSON.stringify(prefill));
    },
  );

  it('uses ordinary defaults and rejects invalid presentation values at build time', () => {
    const options = { hostRoot: '/tmp/provon-node-workbench', hostName: 'node' };
    const config = createWorkbenchViteConfig(options);
    expect(config.define?.__PROVON_DASHBOARD_DEFAULT_TIME_RANGE__).toBe('"24h"');
    expect(config.define?.__PROVON_SIGN_IN_NOTICE__).toBe('null');
    expect(config.define?.__PROVON_SIGN_IN_PREFILL__).toBe('null');
    expect(() =>
      createWorkbenchViteConfig({ ...options, dashboardDefaultTimeRange: 'invalid' }),
    ).toThrow(/PROVON_DASHBOARD_DEFAULT_TIME_RANGE/);
    expect(() => createWorkbenchViteConfig({ ...options, signInNotice: 'invalid' })).toThrow(
      /PROVON_SIGN_IN_NOTICE/,
    );
    expect(() => createWorkbenchViteConfig({ ...options, signInPrefill: 'invalid' })).toThrow(
      /PROVON_SIGN_IN_PREFILL/,
    );
  });

  it('uses the Cloudflare Host-provided browser API origin without a Vite proxy', () => {
    const config = createWorkbenchViteConfig({
      browserApiOrigin: 'https://api.provon.dev',
      hostRoot: '/tmp/provon-worker-workbench',
      hostName: 'worker',
    });
    expect(config.define?.__PROVON_API_ORIGIN__).toBe('"https://api.provon.dev"');
    expect(config.server?.proxy).toBeUndefined();
  });
});
