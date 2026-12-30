// Produces the self-contained runtime entry consumed by registry, local/path
// (`dsh plugin add /path/to/provon/dsh`), and desktop-bundled installs. `tsc -b`
// emits declarations and the per-module JS; this step inlines workspace and
// third-party runtime imports into dist/index.js so a linked profile directory
// never depends on node_modules beside the plugin package.
//
// The release publisher runs the same bundling from src into its staged tarball;
// keeping this step here makes the checkout build behave like the published one.
import { build } from 'esbuild';

await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
});

console.log('dsh: bundled dist/index.js ( self-contained runtime )');
