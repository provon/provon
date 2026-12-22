import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Bundle the published CLI entry and its JS dependencies, not its workspace
// tree. The app ships neither a second Workbench nor a Node server.
const manifest = new URL('../package.json', import.meta.resolve('@provon/cli'));
const { bin, version, type, name, license } = JSON.parse(await readFile(manifest, 'utf8'));
const out = new URL('../.generated/cli/', import.meta.url);
await mkdir(out, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL(bin.provon, manifest))],
  outfile: fileURLToPath(new URL('dist/bin.js', out)),
  platform: 'node',
  format: 'esm',
  target: 'node22',
  bundle: true,
  banner: {
    js: 'import { createRequire as createNodeRequire } from "node:module"; const require = createNodeRequire(import.meta.url);',
  },
});
await writeFile(new URL('package.json', out), JSON.stringify({ name, version, type, license }));
