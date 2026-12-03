import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = join(packageRoot, 'dist', 'workbench-build');

rmSync(outputRoot, { recursive: true, force: true });
mkdirSync(outputRoot, { recursive: true });

const entries = {
  'host-config': 'workbench-build/host-config.ts',
  materialize: 'workbench-build/materialize.ts',
  'prepare-host': 'workbench-build/prepare-host.ts',
  'vite-plugin': 'workbench-build/vite-plugin.ts',
};

await esbuild.build({
  absWorkingDir: packageRoot,
  entryPoints: entries,
  outdir: 'dist/workbench-build',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
  external: [
    '@provon/api',
    '@provon/auth',
    '@provon/diagnostics',
    '@provon/gateway',
    '@provon/model-pricing',
    '@provon/mcp',
    '@provon/observability',
    '@provon/playground',
    '@provon/telemetry-schema',
    '@sveltejs/kit',
    '@sveltejs/kit/vite',
    '@sveltejs/vite-plugin-svelte',
    '@lucide/svelte',
    'bits-ui',
    'layerchart',
    'mode-watcher',
    'paneforge',
    'runed',
    'shadcn-svelte',
    'svelte-dnd-action',
    'svelte-sonner',
    'vite',
    'svelte',
  ],
});
