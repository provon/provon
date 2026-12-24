import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = resolve(desktopRoot, 'build/preload');

rmSync(outdir, { recursive: true, force: true });

await build({
  absWorkingDir: desktopRoot,
  entryPoints: {
    'workbench-preload': 'preload/workbench-preload.ts',
    'agents-preload': 'preload/agents-preload.ts',
    'remote-settings-preload': 'preload/remote-settings-preload.ts',
    'update-preload': 'preload/update-preload.ts',
  },
  outdir,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
});
