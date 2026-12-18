// Produces the self-contained runtime entry consumed by a local/path install
// (`dsh plugin add /path/to/provon/dsh`). `tsc -b` emits declarations and the
// per-module JS; this step inlines every `@provon/*` workspace import into
// dist/index.js so the plugin does not resolve workspace packages outside the
// Provon checkout. Third-party runtime dependencies stay external and are
// installed from the package's `dependencies` by the dsh profile.
//
// The release publisher runs the same bundling from src into its staged tarball;
// keeping this step here makes the checkout build behave like the published one.
import { build } from 'esbuild';

const externalizeThirdParty = {
  name: 'externalize-third-party',
  setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith('@provon/') ? undefined : { external: true },
    );
  },
};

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
  plugins: [externalizeThirdParty],
});

console.log('dsh: bundled dist/index.js ( @provon/* inlined )');
