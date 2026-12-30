import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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

// Ship the matching DeepSeek Harness plugin beside the CLI so
// `provon plugin install dsh` installs this release's build, not npm latest.
const dshRoot = dirname(createRequire(manifest).resolve('@provon/dsh/package.json'));
const dshOut = new URL('dsh-plugin/', out);
await rm(dshOut, { recursive: true, force: true });
await mkdir(dshOut, { recursive: true });
for (const file of ['package.json', 'cordis.patch.yml']) {
  await cp(join(dshRoot, file), fileURLToPath(new URL(file, dshOut)));
}
await cp(join(dshRoot, 'dist'), fileURLToPath(new URL('dist', dshOut)), { recursive: true });
