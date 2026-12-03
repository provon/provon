import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workbenchMaterializePlugin } from './vite-plugin';

describe('Workbench route preparation', () => {
  it('updates development routes before SvelteKit captures the build manifest', async () => {
    const root = mkdtempSync(join(tmpdir(), 'provon-route-preparation-'));
    try {
      const dashboard = join(root, 'dashboard');
      const route = join(dashboard, 'routes/(dev)/fixtures/charts');
      mkdirSync(route, { recursive: true });
      writeFileSync(join(route, 'page.svelte'), '<p>Sample charts</p>');
      const plugin = workbenchMaterializePlugin({
        hostName: 'node',
        registry: { node: { capabilities: {}, productModules: ['dashboard'] } },
        moduleRoots: { dashboard },
      });
      const hook = plugin.config;
      if (!hook || typeof hook === 'function') throw new Error('Expected ordered config hook');
      expect(plugin.enforce).toBe('pre');
      expect(hook.order).toBe('pre');
      const generated = join(root, '.generated/routes/node/(dev)/fixtures/charts/+page.svelte');
      await hook.handler.call({} as never, { root }, { command: 'serve', mode: 'development' });
      expect(existsSync(generated)).toBe(true);
      await hook.handler.call({} as never, { root }, { command: 'build', mode: 'production' });
      expect(existsSync(generated)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
